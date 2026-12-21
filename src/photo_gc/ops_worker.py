"""Safe, reversible operations worker implementing kreier/bilder's safety pipeline.

Workflow:
    pending -> approved (human) -> executing -> verify SHA-256 -> completed | failed

Permanent deletion is explicitly refused by design.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from .oauth_drive import DriveMutator

ALLOWED_OP_TYPES = frozenset({"move", "rename", "quarantine", "revert"})


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _utc_date() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


@dataclass
class OpResult:
    op_id: str
    op_type: str
    status: str  # "dry_run" | "completed" | "failed" | "skipped"
    message: str
    op_update: dict[str, Any] = field(default_factory=dict)
    file_update: dict[str, Any] = field(default_factory=dict)
    event_doc: dict[str, Any] | None = None


def execute_operation(
    op_id: str,
    op: dict[str, Any],
    *,
    drive: DriveMutator,
    root_folder_id: str,
    dry_run: bool = True,
    now: str | None = None,
) -> OpResult:
    """Validate and optionally execute a single approved operation."""
    ts = now or _utc_now()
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
            "Permanent deletion is disabled by design."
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
    expected_sha = op.get("expectedSha256")
    if expected_sha and before_sha != expected_sha:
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

    before_parents = list(before.get("parents") or [])
    before_parent = before_parents[0] if before_parents else ""
    before_name = str(before.get("name", ""))

    # Determine target parent/name for this op.
    target_parent = ""
    target_name = ""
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
            target_parent = drive.ensure_folder(q_root, _utc_date())
            remove_ids = [p for p in before_parents if p != target_parent]
            drive.move_file(file_id, target_parent, remove_ids)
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
    if op_type == "quarantine":
        file_update["state"] = "quarantined"
    elif op_type == "revert" and op.get("restoreState"):
        file_update["state"] = str(op["restoreState"])
    elif op_type == "revert":
        file_update["state"] = "present"
    if op.get("targetRelPath"):
        file_update["relPath"] = str(op["targetRelPath"])
    elif op_type == "quarantine":
        file_update["relPath"] = f"_quarantine/{_utc_date()}/{after_name}"

    event_doc: dict[str, Any] = {
        "eventId": f"op_{op_id}",
        "scanRunId": f"ops_{_utc_date()}",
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
    )
