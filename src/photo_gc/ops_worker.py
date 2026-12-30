"""Safe, approval-gated operations worker implementing ADR-0008 and kreier/bilder's safety pipeline.

Workflow:
    pending -> approved (human) -> executing -> verify SHA-256 -> completed | failed

Direct single-step permanent deletion (`delete` / `purge`) is refused by design.
Approved permanent removal follows the two-stage workflow (ADR-0008):
    present -> quarantine -> purge_quarantined (tombstones/{sha256} + _quarantine/_to_purge/YYYY-MM-DD)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from .config import GOOGLE_FOLDER_MIME
from .oauth_drive import DriveMutator

ALLOWED_OP_TYPES = frozenset(
    {
        "move",
        "rename",
        "promote",
        "quarantine",
        "revert",
        "purge_quarantined",
        "mark_deleted",
    }
)

VALID_DELETE_REASONS = frozenset(
    {
        "exact_duplicate",
        "near_duplicate",
        "burst_reject",
        "quality_reject",
        "unwanted",
        "corrupt",
    }
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _utc_date() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _resolve_thumb_path(sha256: str | None, catalog_file: dict[str, Any] | None) -> str | None:
    if catalog_file and catalog_file.get("thumbPath"):
        return str(catalog_file["thumbPath"])
    if sha256 and len(sha256) == 64:
        return f"thumbs/{sha256.lower()}.webp"
    return None


def swap_duplicate_operation(op: dict[str, Any], *, now: str | None = None) -> dict[str, Any]:
    """Swap which duplicate copy is kept vs. quarantined on a pending quarantine operation."""
    if str(op.get("type", "")).lower() != "quarantine":
        raise ValueError("Only 'quarantine' operations can swap kept/quarantined copies.")
    if str(op.get("status", "")).lower() != "pending":
        raise ValueError("Only 'pending' operations can swap kept/quarantined copies.")
    kept_id = str(op.get("keptDriveFileId") or "").strip()
    cand_id = str(op.get("driveFileId") or "").strip()
    if not kept_id or not cand_id:
        raise ValueError("Operation does not have a paired keptDriveFileId to swap with.")

    ts = now or _utc_now()
    swapped = dict(op)
    swapped.update(
        {
            "driveFileId": kept_id,
            "fromParentId": op.get("keptParentId") or "",
            "fromRelPath": op.get("keptRelPath") or "",
            "fromName": op.get("keptName") or "",
            "fromRootId": op.get("keptRootId") or "",
            "keptDriveFileId": cand_id,
            "keptParentId": op.get("fromParentId") or "",
            "keptRelPath": op.get("fromRelPath") or "",
            "keptName": op.get("fromName") or "",
            "keptRootId": op.get("fromRootId") or "",
            "updatedAt": ts,
        }
    )
    return swapped


def _build_tombstone_doc(
    *,
    sha256: str,
    file_id: str,
    op_id: str,
    op: dict[str, Any],
    catalog_file: dict[str, Any] | None,
    existing_tombstone: dict[str, Any] | None,
    reason_code: str,
    ts: str,
) -> dict[str, Any]:
    sha_norm = sha256.lower()
    cf = catalog_file or {}
    prev = existing_tombstone or {}

    origin_entry = {
        "driveFileId": file_id,
        "scanRootId": cf.get("scanRootId") or op.get("fromRootId") or "primary",
        "rootRole": cf.get("rootRole") or op.get("fromRootRole") or "staging",
        "relPath": op.get("originalRelPath") or op.get("fromRelPath") or cf.get("relPath") or "",
        "name": op.get("originalName") or op.get("fromName") or cf.get("name") or "",
        "takenAt": (cf.get("manual") or {}).get("takenAt") or cf.get("takenAt"),
        "firstSeenAt": cf.get("firstSeenAt"),
        "lastSeenAt": cf.get("lastSeenAt"),
    }

    origins = list(prev.get("origins") or [])
    if not any(
        isinstance(o, dict)
        and o.get("driveFileId") == file_id
        and o.get("relPath") == origin_entry["relPath"]
        for o in origins
    ):
        origins.append(origin_entry)

    deleted_ids = sorted(set([*(prev.get("deletedDriveFileIds") or []), file_id]))
    reason_note = str(op.get("reasonNote") or op.get("reason") or "").strip() or None

    return {
        "sha256": sha_norm,
        "dhash": cf.get("dhash") or prev.get("dhash"),
        "phash": cf.get("phash") or prev.get("phash"),
        # Decision #3 (ADR-0008): retain private Cloud Storage thumbnail pointer for visual audit.
        "thumbPath": _resolve_thumb_path(sha_norm, cf) or prev.get("thumbPath"),
        "sizeBytes": int(cf.get("sizeBytes") or op.get("sizeBytes") or prev.get("sizeBytes") or 0),
        "mimeType": cf.get("mimeType") or prev.get("mimeType"),
        "ext": cf.get("ext") or prev.get("ext"),
        "photoId": cf.get("photoId") or prev.get("photoId") or file_id,
        "deletedDriveFileIds": deleted_ids,
        "origins": origins,
        "deletedAt": ts,
        "deletedBy": str(op.get("approvedBy") or op.get("requestedBy") or "authorized_user"),
        "reasonCode": reason_code,
        "reasonNote": reason_note,
        "operationId": op_id,
        "reappearanceCount": int(prev.get("reappearanceCount") or 0),
        "lastReappearedAt": prev.get("lastReappearedAt"),
    }


@dataclass
class OpResult:
    op_id: str
    op_type: str
    status: str  # "dry_run" | "completed" | "failed" | "skipped"
    message: str
    op_update: dict[str, Any] = field(default_factory=dict)
    file_update: dict[str, Any] = field(default_factory=dict)
    folder_update: dict[str, Any] = field(default_factory=dict)
    event_doc: dict[str, Any] | None = None
    quarantine_doc: tuple[str, dict[str, Any]] | None = None
    tombstone_doc: tuple[str, dict[str, Any]] | None = None


def execute_operation(
    op_id: str,
    op: dict[str, Any],
    *,
    drive: DriveMutator,
    root_folder_id: str,
    dry_run: bool = True,
    now: str | None = None,
    catalog_file: dict[str, Any] | None = None,
    existing_tombstone: dict[str, Any] | None = None,
) -> OpResult:
    """Validate and optionally execute a single approved operation."""
    ts = now or _utc_now()
    date_part = ts[:10] if len(ts) >= 10 and ts[4] == "-" else _utc_date()
    op_type = str(op.get("type", "")).lower()
    status = str(op.get("status", "")).lower()
    file_id = str(op.get("driveFileId", "")).strip()

    if status != "approved":
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="skipped",
            message=f"Status is '{status}', only 'approved' operations execute.",
        )

    if op_type not in ALLOWED_OP_TYPES:
        err = (
            "Permanent deletion is disabled by design unless quarantined first (use quarantine -> purge_quarantined)."
            if "delete" in op_type or "purge" in op_type
            else f"Unsupported operation type: '{op_type}'."
        )
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    if not file_id:
        err = "Missing driveFileId on operation."
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    # Catalogue-only tombstone for an already-missing file (`mark_deleted`, ADR-0008).
    if op_type == "mark_deleted":
        cf = catalog_file or {}
        cur_state = str(cf.get("state") or op.get("fromState") or "")
        if cur_state and cur_state not in {"missing", "quarantined"}:
            err = f"mark_deleted requires file state 'missing' (got '{cur_state}'); quarantine active files first."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
        reason_code = str(op.get("reasonCode") or "unwanted").strip().lower()
        if reason_code not in VALID_DELETE_REASONS:
            err = f"Invalid reasonCode '{reason_code}'. Must be one of {sorted(VALID_DELETE_REASONS)}."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
        sha = str(op.get("expectedSha256") or cf.get("sha256") or "").strip().lower()
        if not sha:
            err = "Cannot create deletion tombstone without sha256."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
        if dry_run:
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="dry_run",
                message=f"Would record deletion tombstone for missing file {file_id} (sha256={sha[:12]}..., reason={reason_code}).",
            )
        tomb_doc = _build_tombstone_doc(
            sha256=sha,
            file_id=file_id,
            op_id=op_id,
            op=op,
            catalog_file=cf,
            existing_tombstone=existing_tombstone,
            reason_code=reason_code,
            ts=ts,
        )
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="completed",
            message=f"Recorded deletion tombstone for {file_id} (sha256={sha[:12]}...).",
            op_update={
                "status": "completed",
                "verified": True,
                "verifiedSha256": sha,
                "executedAt": ts,
                "updatedAt": ts,
                "error": None,
            },
            file_update={
                "state": "purged",
                "purgedAt": ts,
                "deleteReason": reason_code,
                "tombstoneSha256": sha,
            },
            tombstone_doc=(sha, tomb_doc),
            event_doc={
                "eventId": f"op_{op_id}",
                "scanRunId": f"ops_{date_part}",
                "seq": 0,
                "eventType": "op_mark_deleted_completed",
                "entityType": "file",
                "entityId": file_id,
                "actor": "ops_worker",
                "relPath": str(op.get("fromRelPath") or cf.get("relPath") or ""),
                "occurredAt": ts,
                "details": {"opId": op_id, "sha256": sha, "reasonCode": reason_code},
            },
        )

    # Pre-check two-stage purge preconditions BEFORE touching Drive (ADR-0008).
    reason_code = ""
    if op_type == "purge_quarantined":
        reason_code = str(op.get("reasonCode") or "").strip().lower()
        if reason_code not in VALID_DELETE_REASONS:
            err = (
                f"purge_quarantined requires a valid reasonCode in {sorted(VALID_DELETE_REASONS)} "
                f"(got '{reason_code or 'empty'}')."
            )
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
        cur_state = str((catalog_file or {}).get("state") or op.get("fromState") or "").lower()
        if cur_state != "quarantined":
            err = (
                f"Refusing purge_quarantined: file {file_id} must be in state 'quarantined' first "
                f"(current state: '{cur_state or 'unknown'}')."
            )
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )

    # Pre-flight verification against live Drive metadata.
    try:
        before = drive.get_file_meta(file_id)
    except Exception as exc:
        err = f"Pre-flight Drive lookup failed: {exc}"
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    before_sha = before.get("sha256Checksum")
    is_folder = (
        str(op.get("targetType") or "").lower() == "folder"
        or before.get("mimeType") == GOOGLE_FOLDER_MIME
    )
    expected_sha = op.get("expectedSha256")
    if not is_folder and expected_sha and before_sha != expected_sha:
        err = (
            f"SHA-256 mismatch before {op_type}: "
            f"expected {expected_sha[:12]}..., got {str(before_sha)[:12]}..."
        )
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    if op_type == "purge_quarantined" and is_folder:
        err = "purge_quarantined only supports files, not folders."
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    if op_type == "purge_quarantined" and not before_sha:
        err = "Cannot purge file without an authoritative Drive sha256Checksum for tombstone recording."
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    before_parents = list(before.get("parents") or [])
    before_parent = before_parents[0] if before_parents else ""
    before_name = str(before.get("name", ""))

    # Determine target parent/name for this op.
    target_parent = ""
    target_name = ""
    target_root_folder_id = str(op.get("targetRootFolderId") or "").strip()
    target_rel_dir = str(op.get("targetRelDir") or "").strip().strip("/")

    if op_type == "move":
        target_parent = str(op.get("targetParentId", "")).strip()
        if not target_parent:
            err = "Missing targetParentId for move operation."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
    elif op_type == "promote":
        target_parent = str(op.get("targetParentId") or "").strip()
        target_name = str(op.get("targetName") or "").strip()
        if not target_parent and not target_root_folder_id:
            err = "Promote operation requires either targetParentId or targetRootFolderId."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
    elif op_type == "rename":
        target_name = str(op.get("targetName", "")).strip()
        if not target_name:
            err = "Missing targetName for rename operation."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )
    elif op_type == "revert":
        target_parent = str(op.get("targetParentId") or op.get("previousParentId") or "").strip()
        target_name = str(op.get("targetName") or op.get("previousName") or "").strip()
        if not target_parent and not target_name:
            err = "Revert operation has neither targetParentId nor targetName."
            return OpResult(
                op_id=op_id,
                op_type=op_type,
                status="failed",
                message=err,
                op_update={"status": "failed", "error": err, "updatedAt": ts},
            )

    if dry_run:
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="dry_run",
            message=(
                f"Would execute {op_type} on {file_id} "
                f"(from parent={before_parent}, name='{before_name}', "
                f"sha256={str(before_sha)[:12]}...)"
            ),
        )

    # Execute mutation on Drive.
    try:
        if op_type == "quarantine":
            q_root = drive.ensure_folder(root_folder_id, "_quarantine")
            target_parent = drive.ensure_folder(q_root, date_part)
            remove_ids = [p for p in before_parents if p != target_parent]
            drive.move_file(file_id, target_parent, remove_ids)
        elif op_type == "purge_quarantined":
            # Decision #2 (ADR-0008): move approved quarantined files into `_quarantine/_to_purge/YYYY-MM-DD`.
            q_root = drive.ensure_folder(root_folder_id, "_quarantine")
            purge_root = drive.ensure_folder(q_root, "_to_purge")
            target_parent = drive.ensure_folder(purge_root, date_part)
            remove_ids = [p for p in before_parents if p != target_parent]
            drive.move_file(file_id, target_parent, remove_ids)
        elif op_type == "promote":
            if not target_parent:
                cur_parent = target_root_folder_id
                if target_rel_dir:
                    for segment in [s for s in target_rel_dir.split("/") if s]:
                        cur_parent = drive.ensure_folder(cur_parent, segment)
                target_parent = cur_parent
            remove_ids = [p for p in before_parents if p != target_parent]
            drive.move_file(file_id, target_parent, remove_ids)
            if target_name and target_name != before_name:
                drive.rename_file(file_id, target_name)
        elif op_type == "move":
            remove_ids = [p for p in before_parents if p != target_parent]
            drive.move_file(file_id, target_parent, remove_ids)
        elif op_type == "rename":
            drive.rename_file(file_id, target_name)
        elif op_type == "revert":
            if target_parent and target_parent not in before_parents:
                drive.move_file(file_id, target_parent, before_parents)
            if target_name and target_name != before_name:
                drive.rename_file(file_id, target_name)

        # Post-flight SHA-256 and state verification.
        after = drive.get_file_meta(file_id)
        after_sha = after.get("sha256Checksum")
        if before_sha and after_sha != before_sha:
            raise RuntimeError(
                f"Post-flight SHA-256 mismatch: before={before_sha}, after={after_sha}"
            )
    except Exception as exc:
        err = f"Execution or verification failed: {exc}"
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="failed",
            message=err,
            op_update={"status": "failed", "error": err, "updatedAt": ts},
        )

    after_parents = list(after.get("parents") or [])
    after_parent = after_parents[0] if after_parents else before_parent
    after_name = str(after.get("name", before_name))

    op_update: dict[str, Any] = {
        "status": "completed",
        "verified": True,
        "verifiedSha256": after_sha,
        "previousParentId": before_parent,
        "previousName": before_name,
        "resultParentId": after_parent,
        "resultName": after_name,
        "executedAt": ts,
        "updatedAt": ts,
        "error": None,
    }

    file_update: dict[str, Any] = {
        "parentId": after_parent,
        "name": after_name,
        "lastSeenAt": ts,
    }

    quarantine_doc: tuple[str, dict[str, Any]] | None = None
    tombstone_doc: tuple[str, dict[str, Any]] | None = None

    if op_type == "quarantine":
        q_rel = f"_quarantine/{date_part}/{after_name}"
        file_update["state"] = "quarantined"
        file_update["relPath"] = q_rel
        file_update["quarantinedAt"] = ts
        file_update["quarantineOpId"] = op_id
        cf = catalog_file or {}
        q_item_id = str(op.get("quarantineItemId") or f"q_{op_id}")
        quarantine_doc = (
            q_item_id,
            {
                "quarantineItemId": q_item_id,
                "operationId": op_id,
                "driveFileId": file_id,
                "photoId": cf.get("photoId") or file_id,
                "sha256": after_sha,
                "thumbPath": _resolve_thumb_path(after_sha, cf),
                "sizeBytes": int(after.get("size") or cf.get("sizeBytes") or 0),
                "originalRootId": cf.get("scanRootId") or op.get("fromRootId") or "primary",
                "originalRootRole": cf.get("rootRole") or op.get("fromRootRole") or "staging",
                "originalParentId": before_parent,
                "originalRelPath": str(op.get("fromRelPath") or cf.get("relPath") or before_name),
                "originalName": before_name,
                "quarantineParentId": after_parent,
                "quarantineRelPath": q_rel,
                "keptDriveFileId": op.get("keptDriveFileId") or None,
                "keptRelPath": op.get("keptRelPath") or None,
                "state": "quarantined",
                "reason": str(op.get("reason") or ""),
                "quarantinedAt": ts,
                "updatedAt": ts,
            },
        )
    elif op_type == "purge_quarantined":
        purge_rel = f"_quarantine/_to_purge/{date_part}/{after_name}"
        sha_norm = str(after_sha).lower()
        tomb_payload = _build_tombstone_doc(
            sha256=sha_norm,
            file_id=file_id,
            op_id=op_id,
            op=op,
            catalog_file=catalog_file,
            existing_tombstone=existing_tombstone,
            reason_code=reason_code,
            ts=ts,
        )
        tombstone_doc = (sha_norm, tomb_payload)
        file_update.update(
            {
                "state": "purged",
                "relPath": purge_rel,
                "purgedAt": ts,
                "deleteReason": reason_code,
                "tombstoneSha256": sha_norm,
            }
        )
        if op.get("quarantineItemId"):
            q_id = str(op["quarantineItemId"])
            quarantine_doc = (
                q_id,
                {
                    "state": "purged",
                    "purgedAt": ts,
                    "purgeOperationId": op_id,
                    "toPurgeRelPath": purge_rel,
                    "reasonCode": reason_code,
                    "updatedAt": ts,
                },
            )
    elif op_type == "promote":
        target_root_id = str(op.get("targetRootId") or "curated")
        rel_path = (
            str(op["targetRelPath"])
            if op.get("targetRelPath")
            else (f"{target_rel_dir}/{after_name}" if target_rel_dir else after_name)
        )
        file_update.update(
            {
                "scanRootId": target_root_id,
                "rootRole": "canonical",
                "state": "present",
                "relPath": rel_path,
                "promotedAt": ts,
            }
        )
    elif op_type == "revert":
        file_update["state"] = str(op.get("restoreState") or "present")
        if op.get("targetRelPath"):
            file_update["relPath"] = str(op["targetRelPath"])
        if op.get("quarantineItemId"):
            q_id = str(op["quarantineItemId"])
            quarantine_doc = (
                q_id,
                {
                    "state": "restored",
                    "restoredAt": ts,
                    "restoreOperationId": op_id,
                    "updatedAt": ts,
                },
            )
    elif op.get("targetRelPath"):
        file_update["relPath"] = str(op["targetRelPath"])

    if is_folder and op_type == "rename":
        folder_update: dict[str, Any] = {
            "name": after_name,
            "parentId": after_parent,
            "lastSeenAt": ts,
        }
        if op.get("targetRelPath"):
            folder_update["relPath"] = str(op["targetRelPath"])
        return OpResult(
            op_id=op_id,
            op_type=op_type,
            status="completed",
            message=f"Verified folder rename on {file_id} -> '{after_name}'.",
            op_update=op_update,
            file_update={},
            folder_update=folder_update,
            event_doc={
                "eventId": f"op_{op_id}",
                "scanRunId": f"ops_{date_part}",
                "seq": 0,
                "eventType": "op_rename_completed",
                "entityType": "folder",
                "entityId": file_id,
                "actor": "ops_worker",
                "relPath": folder_update.get("relPath", str(op.get("fromRelPath", after_name))),
                "occurredAt": ts,
                "details": {
                    "opId": op_id,
                    "previousParentId": before_parent,
                    "resultParentId": after_parent,
                    "previousName": before_name,
                    "resultName": after_name,
                },
            },
        )

    event_doc: dict[str, Any] = {
        "eventId": f"op_{op_id}",
        "scanRunId": f"ops_{date_part}",
        "seq": 0,
        "eventType": f"op_{op_type}_completed",
        "entityType": "file",
        "entityId": file_id,
        "actor": "ops_worker",
        "relPath": file_update.get("relPath", str(op.get("fromRelPath", after_name))),
        "occurredAt": ts,
        "details": {
            "opId": op_id,
            "previousParentId": before_parent,
            "resultParentId": after_parent,
            "previousName": before_name,
            "resultName": after_name,
            "verifiedSha256": after_sha,
            **({"reasonCode": reason_code} if reason_code else {}),
        },
    }

    return OpResult(
        op_id=op_id,
        op_type=op_type,
        status="completed",
        message=f"Verified {op_type} on {file_id} (sha256 unchanged).",
        op_update=op_update,
        file_update=file_update,
        event_doc=event_doc,
        quarantine_doc=quarantine_doc,
        tombstone_doc=tombstone_doc,
    )
