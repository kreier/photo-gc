"""Deterministic reconciliation engine (pure logic, zero I/O).

Compares observed Google Drive items against an existing `CatalogState` and
produces a `ScanPlan` ready for dry-run reporting or Firestore batch commit.
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from .classifier import (
    classify_drive_item,
    detect_companion_proposals,
    extract_technical_metadata,
    is_excluded,
)
from .config import GOOGLE_FOLDER_MIME, SCANNER_VERSION, ScanRootConfig
from .models import (
    DriveItem,
    ScanEvent,
    ScanRun,
    assert_public_stats_safe,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _stable_id(*parts: str) -> str:
    return hashlib.sha256("::".join(parts).encode("utf-8")).hexdigest()[:20]


@dataclass
class CatalogState:
    """In-memory view of the current catalog state for a scan root."""

    files: dict[str, dict[str, Any]] = field(default_factory=dict)
    photos: dict[str, dict[str, Any]] = field(default_factory=dict)
    findings: dict[str, dict[str, Any]] = field(default_factory=dict)
    folders: dict[str, dict[str, Any]] = field(default_factory=dict)
    duplicate_groups: dict[str, dict[str, Any]] = field(default_factory=dict)
    tombstones: dict[str, dict[str, Any]] = field(default_factory=dict)
    sync_state: dict[str, Any] = field(default_factory=dict)
    public_stats: dict[str, Any] = field(default_factory=dict)


@dataclass
class ScanPlan:
    """Deterministic delta produced by planning a full or incremental scan."""

    scan_run: ScanRun
    scan_root_doc: dict[str, Any]
    file_upserts: dict[str, dict[str, Any]] = field(default_factory=dict)
    version_overflow_upserts: list[tuple[str, str, dict[str, Any]]] = field(
        default_factory=list
    )
    photo_upserts: dict[str, dict[str, Any]] = field(default_factory=dict)
    finding_upserts: dict[str, dict[str, Any]] = field(default_factory=dict)
    folder_upserts: dict[str, dict[str, Any]] = field(default_factory=dict)
    duplicate_group_upserts: dict[str, dict[str, Any]] = field(default_factory=dict)
    duplicate_group_deletes: list[str] = field(default_factory=list)
    events: list[ScanEvent] = field(default_factory=list)
    companion_proposals: list[dict[str, Any]] = field(default_factory=list)
    stats_library: dict[str, Any] = field(default_factory=dict)
    sync_state_update: dict[str, Any] | None = None

    @property
    def estimated_writes(self) -> int:
        """Total Firestore document writes (upserts + deletes) for this plan."""
        return (
            1  # scanRoot
            + 1  # scanRun
            + len(self.file_upserts)
            + len(self.version_overflow_upserts)
            + len(self.photo_upserts)
            + len(self.finding_upserts)
            + len(self.folder_upserts)
            + len(self.duplicate_group_upserts)
            + len(self.duplicate_group_deletes)
            + len(self.events)
            + (1 if self.stats_library else 0)
            + (1 if self.sync_state_update else 0)
        )


def _new_event(
    *,
    run_id: str,
    seq: int,
    event_type: str,
    entity_type: str,
    entity_id: str,
    occurred_at: str,
    rel_path: str = "",
    details: dict[str, Any] | None = None,
) -> ScanEvent:
    event_id = f"{run_id}_{seq:06d}"
    return ScanEvent(
        event_id=event_id,
        scan_run_id=run_id,
        seq=seq,
        event_type=event_type,
        entity_type=entity_type,
        entity_id=entity_id,
        occurred_at=occurred_at,
        rel_path=rel_path,
        details=details or {},
    )


def _build_version_snapshot(rec: dict[str, Any]) -> dict[str, Any]:
    return {
        "version": rec["currentVersion"],
        "sha256": rec["sha256"],
        "md5": rec.get("md5"),
        "headRevisionId": rec.get("headRevisionId"),
        "sizeBytes": rec["sizeBytes"],
        "modifiedTime": rec.get("modifiedTime"),
        "observedAt": rec["lastSeenAt"],
    }


def _compute_folder_summaries(
    *,
    root_folder_id: str,
    observed_folders: dict[str, DriveItem],
    files: dict[str, dict[str, Any]],
    existing_folders: dict[str, dict[str, Any]],
    now: str,
    scan_root_id: str = "",
    root_role: str = "staging",
) -> dict[str, dict[str, Any]]:
    """Compute direct and recursive file counts and byte totals per folder."""
    folder_map: dict[str, dict[str, Any]] = {}

    # Seed from existing known folders plus newly observed folders.
    for fid, old in existing_folders.items():
        old_root = old.get("scanRootId", "")
        if scan_root_id and old_root and old_root != scan_root_id:
            # Preserve folders owned by other scan roots untouched.
            folder_map[fid] = dict(old)
            continue
        folder_map[fid] = {
            "folderId": fid,
            "scanRootId": old_root or scan_root_id,
            "rootRole": old.get("rootRole") or root_role,
            "name": old.get("name", ""),
            "parentId": old.get("parentId", ""),
            "relPath": old.get("relPath", ""),
            "directFileCount": 0,
            "totalFileCount": 0,
            "totalBytes": 0,
            "lastSyncedAt": now,
        }

    for fid, item in observed_folders.items():
        folder_map[fid] = {
            "folderId": fid,
            "scanRootId": scan_root_id,
            "rootRole": root_role,
            "name": item.name,
            "parentId": item.parent_id,
            "relPath": item.rel_path,
            "directFileCount": 0,
            "totalFileCount": 0,
            "totalBytes": 0,
            "lastSyncedAt": now,
        }

    if root_folder_id not in folder_map:
        folder_map[root_folder_id] = {
            "folderId": root_folder_id,
            "scanRootId": scan_root_id,
            "rootRole": root_role,
            "name": "root",
            "parentId": "",
            "relPath": "",
            "directFileCount": 0,
            "totalFileCount": 0,
            "totalBytes": 0,
            "lastSyncedAt": now,
        }

    for rec in files.values():
        if rec.get("state") != "present":
            continue
        pid = str(rec.get("parentId", ""))
        size = int(rec.get("sizeBytes") or 0)
        if pid in folder_map:
            folder_map[pid]["directFileCount"] += 1
        # Walk up parents for recursive rollups (cycle-guarded).
        seen: set[str] = set()
        cursor = pid
        while cursor and cursor not in seen:
            seen.add(cursor)
            if cursor not in folder_map:
                break
            folder_map[cursor]["totalFileCount"] += 1
            folder_map[cursor]["totalBytes"] += size
            cursor = str(folder_map[cursor].get("parentId", ""))

    return folder_map


def _compute_duplicate_groups(
    files: dict[str, dict[str, Any]],
    photos: dict[str, dict[str, Any]],
    now: str,
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """Group present files by SHA-256 and detect hash conflicts.

    Never auto-merges `photoId`. Only flags `hasConflict` when identical bytes
    carry conflicting EXIF capture times or already belong to distinct explicit
    Photo records.
    """
    by_hash: dict[str, list[dict[str, Any]]] = {}
    for rec in files.values():
        if rec.get("state") != "present":
            continue
        sha = rec.get("sha256")
        if sha:
            by_hash.setdefault(sha, []).append(rec)

    groups: dict[str, dict[str, Any]] = {}
    conflicts: list[dict[str, Any]] = []

    for sha, recs in sorted(by_hash.items()):
        if len(recs) < 2:
            continue
        ordered = sorted(recs, key=lambda r: str(r["driveFileId"]))
        exif_times = {
            r.get("takenAt")
            for r in ordered
            if r.get("takenAtSource") == "exif" and r.get("takenAt")
        }
        explicit_photo_ids = {
            r.get("photoId")
            for r in ordered
            if r.get("photoId") in photos
        }
        has_conflict = len(exif_times) > 1 or len(explicit_photo_ids) > 1
        size = int(ordered[0].get("sizeBytes") or 0)
        extra_bytes = sum(int(r.get("sizeBytes") or 0) for r in ordered[1:])
        groups[sha] = {
            "sha256": sha,
            "fileIds": [r["driveFileId"] for r in ordered],
            "photoIds": sorted({str(r["photoId"]) for r in ordered}),
            "count": len(ordered),
            "sizeBytes": size,
            "extraBytes": extra_bytes,
            "hasConflict": has_conflict,
            "updatedAt": now,
        }
        if has_conflict:
            conflicts.append(
                {
                    "sha256": sha,
                    "fileIds": [r["driveFileId"] for r in ordered],
                    "reason": (
                        "conflicting_exif_taken_at"
                        if len(exif_times) > 1
                        else "distinct_explicit_photos"
                    ),
                }
            )

    return groups, conflicts


def _compute_public_stats(
    *,
    files: dict[str, dict[str, Any]],
    folders: dict[str, dict[str, Any]],
    findings: dict[str, dict[str, Any]],
    duplicate_groups: dict[str, dict[str, Any]],
    now: str,
    scan_mode: str = "full",
    existing_stats: dict[str, Any] | None = None,
    tombstones: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Compute strictly aggregate `stats/library` document (ADR-0003, ADR-0008)."""
    by_year: dict[str, int] = {}
    by_mime: dict[str, int] = {}
    by_ext: dict[str, int] = {}
    by_camera: dict[str, int] = {}
    by_category: dict[str, int] = {}

    missing_files = 0
    canonical_files = 0
    staging_files = 0
    quarantined_files = 0
    purged_files = 0
    present_records: list[dict[str, Any]] = []
    canonical_present: list[dict[str, Any]] = []

    for rec in files.values():
        state = rec.get("state")
        if state == "missing":
            missing_files += 1
            continue
        if state == "quarantined":
            quarantined_files += 1
            continue
        if state == "purged":
            purged_files += 1
            continue
        if state != "present":
            continue

        present_records.append(rec)
        role = str(rec.get("rootRole") or "staging")
        if role == "canonical":
            canonical_files += 1
            canonical_present.append(rec)
        elif role == "quarantine":
            quarantined_files += 1
        else:
            staging_files += 1

    # ADR-0008: When canonical files exist, primary library stats reflect canonical
    # origin-of-truth files only (preventing double-counting between RAW and Curated).
    primary_records = canonical_present if canonical_present else present_records

    photo_ids: set[str] = set()
    total_files = 0
    total_bytes = 0
    has_gps_count = 0

    for rec in primary_records:
        total_files += 1
        photo_ids.add(str(rec.get("photoId") or rec["driveFileId"]))
        total_bytes += int(rec.get("sizeBytes") or 0)

        if rec.get("hasGps"):
            has_gps_count += 1

        year = rec.get("year")
        year_key = str(year) if year else "unknown"
        by_year[year_key] = by_year.get(year_key, 0) + 1

        mime = str(rec.get("mimeType") or "unknown")
        by_mime[mime] = by_mime.get(mime, 0) + 1

        ext = str(rec.get("ext") or "none")
        by_ext[ext] = by_ext.get(ext, 0) + 1

        cam_model = rec.get("cameraModel")
        if cam_model:
            cam_make = rec.get("cameraMake")
            label = f"{cam_make} {cam_model}".strip() if cam_make else str(cam_model)
            # Avoid duplicate make prefix (e.g., "Samsung" + "Samsung SM-S928B").
            if cam_make and str(cam_model).lower().startswith(str(cam_make).lower()):
                label = str(cam_model)
            by_camera[label] = by_camera.get(label, 0) + 1

        for cat in rec.get("categories") or []:
            by_category[str(cat)] = by_category.get(str(cat), 0) + 1

    active_findings = sum(
        1 for f in findings.values() if f.get("state") == "current"
    )
    dup_extra_bytes = sum(int(g.get("extraBytes") or 0) for g in duplicate_groups.values())

    prev = existing_stats or {}
    tombstone_count = (
        len(tombstones)
        if tombstones is not None
        else int(prev.get("tombstoneCount") or 0)
    )
    doc = {
        "totalPhotos": len(photo_ids),
        "totalFiles": total_files,
        "missingFiles": missing_files,
        "canonicalFiles": canonical_files,
        "stagingFiles": staging_files,
        "quarantinedFiles": quarantined_files,
        "purgedFiles": purged_files,
        "tombstoneCount": tombstone_count,
        "totalBytes": total_bytes,
        "totalFolders": len(folders),
        "duplicateGroupCount": len(duplicate_groups),
        "duplicateExtraBytes": dup_extra_bytes,
        "findingsCount": active_findings,
        "hasGpsCount": has_gps_count,
        "byYear": dict(sorted(by_year.items())),
        "byMimeType": dict(sorted(by_mime.items())),
        "byExtension": dict(sorted(by_ext.items())),
        "byCamera": dict(sorted(by_camera.items())),
        "byCategory": dict(sorted(by_category.items())),
        "lastSyncedAt": now,
        "lastScanMode": scan_mode,
        "lastCountsScanAt": prev.get("lastCountsScanAt"),
        "lastFullScanAt": now if scan_mode == "full" else prev.get("lastFullScanAt"),
        "scannerVersion": SCANNER_VERSION,
    }
    assert_public_stats_safe(doc)
    return doc


def _upsert_file_item(
    *,
    item: DriveItem,
    ext: str,
    config: ScanRootConfig,
    state: CatalogState,
    merged_files: dict[str, dict[str, Any]],
    merged_findings: dict[str, dict[str, Any]],
    plan: ScanPlan,
    run_id: str,
    now: str,
    seq_counter: list[int],
    summary: dict[str, int],
    emit_discovery_events: bool = True,
) -> None:
    def emit(event_type: str, entity_type: str, entity_id: str, rel_path: str, details: dict[str, Any]) -> None:
        seq_counter[0] += 1
        plan.events.append(
            _new_event(
                run_id=run_id,
                seq=seq_counter[0],
                event_type=event_type,
                entity_type=entity_type,
                entity_id=entity_id,
                occurred_at=now,
                rel_path=rel_path,
                details=details,
            )
        )

    meta = extract_technical_metadata(item, ext)
    existing = merged_files.get(item.id)
    size_bytes = int(item.size_bytes or 0)
    sha_key = item.sha256.lower() if item.sha256 else ""
    tomb = state.tombstones.get(sha_key) or (state.tombstones.get(item.sha256) if item.sha256 else None)
    tomb_match: dict[str, Any] | None = None
    if tomb:
        origins = tomb.get("origins") or []
        first_origin = origins[0] if origins and isinstance(origins[0], dict) else {}
        tomb_match = {
            "sha256": item.sha256,
            "deletedAt": tomb.get("deletedAt"),
            "reasonCode": tomb.get("reasonCode"),
            "reasonNote": tomb.get("reasonNote"),
            "originalRelPath": first_origin.get("relPath") or tomb.get("originalRelPath"),
        }

    # Check if this item was previously an unclassified Finding -> promote it.
    finding_id = _stable_id(config.root_id, "finding", item.id)
    prev_finding = merged_findings.get(finding_id)
    if prev_finding and prev_finding.get("state") == "current":
        updated_finding = dict(prev_finding)
        updated_finding["state"] = "classified"
        updated_finding["classifiedFileId"] = item.id
        updated_finding["updatedAt"] = now
        merged_findings[finding_id] = updated_finding
        plan.finding_upserts[finding_id] = updated_finding
        summary["findingsClassified"] = summary.get("findingsClassified", 0) + 1
        emit(
            "finding_classified",
            "finding",
            finding_id,
            item.rel_path,
            {"classifiedFileId": item.id, "previousClassification": prev_finding.get("classification")},
        )

    if existing is None:
        new_rec: dict[str, Any] = {
            "driveFileId": item.id,
            "photoId": item.id,  # Lazy 1:1 logical Photo ID until explicitly grouped
            "scanRootId": config.root_id,
            "rootRole": config.role,
            "parentId": item.parent_id,
            "relPath": item.rel_path,
            "name": item.name,
            "mimeType": item.mime_type,
            "ext": ext,
            "sizeBytes": size_bytes,
            "state": "present",
            "sha256": item.sha256,
            "md5": item.md5,
            "headRevisionId": item.head_revision_id,
            "createdTime": item.created_time,
            "modifiedTime": item.modified_time,
            "currentVersion": 1,
            "versionCount": 1,
            "versions": [],
            "categories": [],
            "tags": [],
            "pickStatus": "neutral",
            "rating": 0,
            "stackId": None,
            "isStackPrimary": False,
            "exportTargets": [],
            "previouslyDeleted": bool(tomb),
            "tombstoneMatch": tomb_match,
            "manual": {},
            "firstSeenAt": now,
            "lastSeenAt": now,
            "lastScanRunId": run_id,
            **meta,
        }
        merged_files[item.id] = new_rec
        plan.file_upserts[item.id] = new_rec
        summary["discovered"] += 1
        if emit_discovery_events:
            emit(
                "file_discovered",
                "file",
                item.id,
                item.rel_path,
                {"sha256": item.sha256, "sizeBytes": size_bytes},
            )
        if tomb:
            summary["previouslyDeleted"] = summary.get("previouslyDeleted", 0) + 1
            emit(
                "previously_deleted_reappearance",
                "file",
                item.id,
                item.rel_path,
                {
                    "sha256": item.sha256,
                    "deletedAt": tomb.get("deletedAt"),
                    "reasonCode": tomb.get("reasonCode"),
                },
            )
        return

    # Existing physical File (matched by stable Drive file ID).
    rec = dict(existing)
    prev_state = rec.get("state")
    prev_path = rec.get("relPath", "")
    prev_name = rec.get("name", "")
    prev_parent = rec.get("parentId", "")
    prev_sha = rec.get("sha256")
    prev_rev = rec.get("headRevisionId")
    changed = False

    if rec.get("rootRole") != config.role:
        rec["rootRole"] = config.role
        changed = True

    if bool(rec.get("previouslyDeleted")) != bool(tomb):
        rec["previouslyDeleted"] = bool(tomb)
        rec["tombstoneMatch"] = tomb_match
        changed = True
        if tomb:
            summary["previouslyDeleted"] = summary.get("previouslyDeleted", 0) + 1
            emit(
                "previously_deleted_reappearance",
                "file",
                item.id,
                item.rel_path,
                {
                    "sha256": item.sha256,
                    "deletedAt": tomb.get("deletedAt"),
                    "reasonCode": tomb.get("reasonCode"),
                },
            )

    if prev_state in {"missing", "trashed"}:
        rec["state"] = "present"
        changed = True
        summary["restored"] += 1
        emit("file_restored", "file", item.id, item.rel_path, {"previousState": prev_state})

    if prev_path != item.rel_path or prev_name != item.name or prev_parent != item.parent_id:
        rec["relPath"] = item.rel_path
        rec["name"] = item.name
        rec["parentId"] = item.parent_id
        changed = True
        summary["moved"] += 1
        emit(
            "file_moved",
            "file",
            item.id,
            item.rel_path,
            {"fromPath": prev_path, "toPath": item.rel_path, "fromName": prev_name, "toName": item.name},
        )

    if prev_sha != item.sha256:
        # Preserve previous byte state as historical FileVersion!
        prev_snapshot = _build_version_snapshot(rec)
        versions = list(rec.get("versions") or [])
        if len(versions) >= config.max_inline_versions:
            overflow_id = f"v{prev_snapshot['version']:04d}"
            plan.version_overflow_upserts.append((item.id, overflow_id, prev_snapshot))
        else:
            versions.append(prev_snapshot)

        rec["versions"] = versions
        rec["currentVersion"] = int(rec.get("currentVersion", 1)) + 1
        rec["versionCount"] = int(rec.get("versionCount", 1)) + 1
        rec["sha256"] = item.sha256
        rec["md5"] = item.md5
        rec["headRevisionId"] = item.head_revision_id
        rec["sizeBytes"] = size_bytes
        rec["modifiedTime"] = item.modified_time
        rec["mimeType"] = item.mime_type
        rec.update(meta)
        changed = True
        summary["modified"] += 1
        emit(
            "file_modified",
            "file",
            item.id,
            item.rel_path,
            {
                "previousSha256": prev_sha,
                "newSha256": item.sha256,
                "newVersion": rec["currentVersion"],
            },
        )
    elif prev_rev != item.head_revision_id or rec.get("modifiedTime") != item.modified_time:
        # Metadata/revision timestamp changed without byte hash change.
        rec["headRevisionId"] = item.head_revision_id
        rec["modifiedTime"] = item.modified_time
        rec["sizeBytes"] = size_bytes
        rec.update(meta)
        changed = True
        summary["modified"] += 1

    if changed:
        rec["lastSeenAt"] = now
        rec["lastScanRunId"] = run_id
        merged_files[item.id] = rec
        plan.file_upserts[item.id] = rec
    else:
        summary["unchanged"] += 1


def plan_full_scan(
    *,
    config: ScanRootConfig,
    observed_items: list[DriveItem],
    existing_state: CatalogState,
    scan_status: str = "completed",
    errors: list[dict[str, Any]] | None = None,
    new_page_token: str | None = None,
    emit_discovery_events: bool = True,
    now: str | None = None,
    run_id: str | None = None,
) -> ScanPlan:
    """Plan a deterministic full scan for a single Google Drive root.

    Missing-file detection runs ONLY when `scan_status == "completed"` and `errors` is empty.
    """
    ts = now or _utc_now()
    rid = run_id or f"run_{ts.replace(':', '').replace('-', '')}_{uuid.uuid4().hex[:6]}"
    err_list = list(errors or [])
    effective_status = scan_status

    summary: dict[str, int] = {
        "discovered": 0,
        "unchanged": 0,
        "moved": 0,
        "modified": 0,
        "missing": 0,
        "restored": 0,
        "findings": 0,
        "findingsClassified": 0,
        "excluded": 0,
        "hashConflicts": 0,
        "companionProposals": 0,
        "errors": len(err_list),
    }

    plan = ScanPlan(
        scan_run=ScanRun(
            run_id=rid,
            root_id=config.root_id,
            mode="full",
            status=effective_status,
            scanner_version=SCANNER_VERSION,
            config_snapshot=config.reproducibility_snapshot(),
            config_hash=config.config_hash,
            started_at=ts,
            completed_at=ts,
            summary=summary,
            errors=err_list,
        ),
        scan_root_doc=config.to_firestore_doc(),
    )

    seq = [0]

    def emit_error_or_unavailable(event_type: str, entity_id: str, details: dict[str, Any]) -> None:
        seq[0] += 1
        plan.events.append(
            _new_event(
                run_id=rid,
                seq=seq[0],
                event_type=event_type,
                entity_type="scan_root",
                entity_id=entity_id,
                occurred_at=ts,
                details=details,
            )
        )

    # Copy existing state dicts so planning never mutates caller state.
    merged_files = {k: dict(v) for k, v in existing_state.files.items()}
    merged_findings = {k: dict(v) for k, v in existing_state.findings.items()}
    observed_folders: dict[str, DriveItem] = {}
    seen_file_ids: set[str] = set()
    seen_finding_ids: set[str] = set()

    if effective_status in {"failed", "cancelled"} and not observed_items:
        emit_error_or_unavailable(
            "root_unavailable" if effective_status == "failed" else "scan_cancelled",
            config.root_id,
            {"status": effective_status, "errors": err_list},
        )
        return plan

    # Deterministic discovery ordering: lexicographic rel_path, then Drive file ID.
    ordered_items = sorted(observed_items, key=lambda i: (i.rel_path.lower(), i.rel_path, i.id))

    for item in ordered_items:
        if item.trashed:
            continue

        result = classify_drive_item(item, config)

        if result.kind == "excluded":
            summary["excluded"] += 1
            continue

        if result.kind == "folder":
            observed_folders[item.id] = item
            continue

        if result.kind == "finding":
            if not config.retain_findings:
                summary["excluded"] += 1
                continue
            finding_id = _stable_id(config.root_id, "finding", item.id)
            seen_finding_ids.add(finding_id)
            prev_f = merged_findings.get(finding_id)
            if prev_f is None or prev_f.get("state") != "current" or prev_f.get("relPath") != item.rel_path:
                f_doc = {
                    "findingId": finding_id,
                    "scanRootId": config.root_id,
                    "driveFileId": item.id,
                    "parentId": item.parent_id,
                    "relPath": item.rel_path,
                    "name": item.name,
                    "mimeType": item.mime_type,
                    "ext": result.ext,
                    "sizeBytes": int(item.size_bytes or 0),
                    "classification": result.reason,
                    "state": "current",
                    "classifiedFileId": prev_f.get("classifiedFileId") if prev_f else None,
                    "discoveredAt": prev_f.get("discoveredAt", ts) if prev_f else ts,
                    "updatedAt": ts,
                    "lastScanRunId": rid,
                }
                merged_findings[finding_id] = f_doc
                plan.finding_upserts[finding_id] = f_doc
                summary["findings"] += 1
                seq[0] += 1
                plan.events.append(
                    _new_event(
                        run_id=rid,
                        seq=seq[0],
                        event_type="finding_created" if prev_f is None else "finding_updated",
                        entity_type="finding",
                        entity_id=finding_id,
                        occurred_at=ts,
                        rel_path=item.rel_path,
                        details={"classification": result.reason, "mimeType": item.mime_type},
                    )
                )
            continue

        # result.kind == "file"
        seen_file_ids.add(item.id)
        _upsert_file_item(
            item=item,
            ext=result.ext,
            config=config,
            state=existing_state,
            merged_files=merged_files,
            merged_findings=merged_findings,
            plan=plan,
            run_id=rid,
            now=ts,
            seq_counter=seq,
            summary=summary,
            emit_discovery_events=emit_discovery_events,
        )

    # Safe missing detection: ONLY on complete, error-free full scans!
    allow_missing_detection = effective_status == "completed" and len(err_list) == 0
    if allow_missing_detection:
        for fid in sorted(merged_files):
            rec = merged_files[fid]
            if rec.get("scanRootId") != config.root_id:
                continue
            if rec.get("state") == "present" and fid not in seen_file_ids:
                updated = dict(rec)
                updated["state"] = "missing"
                updated["missingSince"] = ts
                updated["lastScanRunId"] = rid
                merged_files[fid] = updated
                plan.file_upserts[fid] = updated
                summary["missing"] += 1
                seq[0] += 1
                plan.events.append(
                    _new_event(
                        run_id=rid,
                        seq=seq[0],
                        event_type="file_missing",
                        entity_type="file",
                        entity_id=fid,
                        occurred_at=ts,
                        rel_path=updated.get("relPath", ""),
                        details={"photoId": updated.get("photoId")},
                    )
                )
                # If an explicit lazy Photo exists and now has no present Files, mark missing.
                pid = str(updated.get("photoId") or "")
                if pid in existing_state.photos:
                    still_present = any(
                        r.get("state") == "present" and str(r.get("photoId")) == pid
                        for r in merged_files.values()
                    )
                    if not still_present:
                        photo_doc = dict(existing_state.photos[pid])
                        photo_doc["status"] = "missing"
                        photo_doc["updatedAt"] = ts
                        plan.photo_upserts[pid] = photo_doc

        for finding_id in sorted(merged_findings):
            f_rec = merged_findings[finding_id]
            if f_rec.get("scanRootId") != config.root_id:
                continue
            if f_rec.get("state") == "current" and finding_id not in seen_finding_ids:
                updated_f = dict(f_rec)
                updated_f["state"] = "missing"
                updated_f["updatedAt"] = ts
                merged_findings[finding_id] = updated_f
                plan.finding_upserts[finding_id] = updated_f

    # Rollups & duplicate detection.
    folders = _compute_folder_summaries(
        root_folder_id=config.drive_folder_id,
        observed_folders=observed_folders,
        files=merged_files,
        existing_folders=existing_state.folders,
        now=ts,
        scan_root_id=config.root_id,
        root_role=config.role,
    )
    plan.folder_upserts = folders

    dup_groups, conflicts = _compute_duplicate_groups(merged_files, existing_state.photos, ts)
    plan.duplicate_group_upserts = dup_groups
    plan.duplicate_group_deletes = sorted(
        sha for sha in existing_state.duplicate_groups if sha not in dup_groups
    )

    for conflict in conflicts:
        summary["hashConflicts"] += 1
        seq[0] += 1
        plan.events.append(
            _new_event(
                run_id=rid,
                seq=seq[0],
                event_type="hash_conflict",
                entity_type="file",
                entity_id=conflict["sha256"],
                occurred_at=ts,
                details=conflict,
            )
        )

    proposals = detect_companion_proposals(merged_files)
    plan.companion_proposals = proposals
    summary["companionProposals"] = len(proposals)

    plan.stats_library = _compute_public_stats(
        files=merged_files,
        folders=folders,
        findings=merged_findings,
        duplicate_groups=dup_groups,
        now=ts,
        scan_mode="full",
        existing_stats=existing_state.public_stats,
        tombstones=existing_state.tombstones,
    )

    if allow_missing_detection:
        plan.sync_state_update = {
            "rootId": config.root_id,
            "startPageToken": new_page_token or existing_state.sync_state.get("startPageToken"),
            "lastCompletedScanRunId": rid,
            "lastFullScanAt": ts,
            "updatedAt": ts,
        }

    return plan


def plan_incremental_scan(
    *,
    config: ScanRootConfig,
    changed_items: list[DriveItem],
    removed_ids: list[str],
    existing_state: CatalogState,
    new_page_token: str | None = None,
    now: str | None = None,
    run_id: str | None = None,
) -> ScanPlan:
    """Plan an incremental sync from Google Drive `changes.list`.

    Only touches changed/new/removed items and recomputes aggregates.
    """
    ts = now or _utc_now()
    rid = run_id or f"inc_{ts.replace(':', '').replace('-', '')}_{uuid.uuid4().hex[:6]}"

    summary: dict[str, int] = {
        "discovered": 0,
        "unchanged": 0,
        "moved": 0,
        "modified": 0,
        "missing": 0,
        "restored": 0,
        "findings": 0,
        "findingsClassified": 0,
        "excluded": 0,
        "hashConflicts": 0,
        "companionProposals": 0,
        "errors": 0,
    }

    plan = ScanPlan(
        scan_run=ScanRun(
            run_id=rid,
            root_id=config.root_id,
            mode="incremental",
            status="completed",
            scanner_version=SCANNER_VERSION,
            config_snapshot=config.reproducibility_snapshot(),
            config_hash=config.config_hash,
            started_at=ts,
            completed_at=ts,
            summary=summary,
        ),
        scan_root_doc=config.to_firestore_doc(),
    )

    merged_files = {k: dict(v) for k, v in existing_state.files.items()}
    merged_findings = {k: dict(v) for k, v in existing_state.findings.items()}
    observed_folders: dict[str, DriveItem] = {}
    seq = [0]

    for item in sorted(changed_items, key=lambda i: (i.rel_path.lower(), i.id)):
        if item.trashed:
            if item.id in merged_files and merged_files[item.id].get("state") == "present":
                updated = dict(merged_files[item.id])
                updated["state"] = "missing"
                updated["missingSince"] = ts
                updated["lastScanRunId"] = rid
                merged_files[item.id] = updated
                plan.file_upserts[item.id] = updated
                summary["missing"] += 1
                seq[0] += 1
                plan.events.append(
                    _new_event(
                        run_id=rid,
                        seq=seq[0],
                        event_type="file_missing",
                        entity_type="file",
                        entity_id=item.id,
                        occurred_at=ts,
                        rel_path=updated.get("relPath", ""),
                        details={"reason": "trashed"},
                    )
                )
            continue

        result = classify_drive_item(item, config)
        if result.kind == "folder":
            observed_folders[item.id] = item
        elif result.kind == "file":
            _upsert_file_item(
                item=item,
                ext=result.ext,
                config=config,
                state=existing_state,
                merged_files=merged_files,
                merged_findings=merged_findings,
                plan=plan,
                run_id=rid,
                now=ts,
                seq_counter=seq,
                summary=summary,
            )

    for removed_id in sorted(set(removed_ids)):
        if removed_id in merged_files and merged_files[removed_id].get("state") == "present":
            updated = dict(merged_files[removed_id])
            updated["state"] = "missing"
            updated["missingSince"] = ts
            updated["lastScanRunId"] = rid
            merged_files[removed_id] = updated
            plan.file_upserts[removed_id] = updated
            summary["missing"] += 1
            seq[0] += 1
            plan.events.append(
                _new_event(
                    run_id=rid,
                    seq=seq[0],
                    event_type="file_missing",
                    entity_type="file",
                    entity_id=removed_id,
                    occurred_at=ts,
                    rel_path=updated.get("relPath", ""),
                    details={"reason": "removed"},
                )
            )

    folders = _compute_folder_summaries(
        root_folder_id=config.drive_folder_id,
        observed_folders=observed_folders,
        files=merged_files,
        existing_folders=existing_state.folders,
        now=ts,
        scan_root_id=config.root_id,
        root_role=config.role,
    )
    plan.folder_upserts = folders

    dup_groups, conflicts = _compute_duplicate_groups(merged_files, existing_state.photos, ts)
    plan.duplicate_group_upserts = dup_groups
    plan.duplicate_group_deletes = sorted(
        sha for sha in existing_state.duplicate_groups if sha not in dup_groups
    )
    for conflict in conflicts:
        summary["hashConflicts"] += 1
        seq[0] += 1
        plan.events.append(
            _new_event(
                run_id=rid,
                seq=seq[0],
                event_type="hash_conflict",
                entity_type="file",
                entity_id=conflict["sha256"],
                occurred_at=ts,
                details=conflict,
            )
        )

    plan.companion_proposals = detect_companion_proposals(merged_files)
    summary["companionProposals"] = len(plan.companion_proposals)
    plan.stats_library = _compute_public_stats(
        files=merged_files,
        folders=folders,
        findings=merged_findings,
        duplicate_groups=dup_groups,
        now=ts,
        scan_mode="incremental",
        existing_stats=existing_state.public_stats,
        tombstones=existing_state.tombstones,
    )
    plan.sync_state_update = {
        "rootId": config.root_id,
        "startPageToken": new_page_token or existing_state.sync_state.get("startPageToken"),
        "lastCompletedScanRunId": rid,
        "lastIncrementalScanAt": ts,
        "updatedAt": ts,
    }
    return plan


def plan_counts_scan(
    *,
    config: ScanRootConfig,
    observed_items: list[DriveItem],
    existing_stats: dict[str, Any] | None = None,
    scan_status: str = "completed",
    errors: list[dict[str, Any]] | None = None,
    now: str | None = None,
    run_id: str | None = None,
) -> ScanPlan:
    """Plan a lightweight counts-only scan (zero per-file writes).

    Updates `folders/` rollups, `scanRuns/`, and aggregate counts inside
    `stats/library` while preserving previously extracted metadata distributions
    (`byYear`, `byCamera`, `byMimeType`, `byExtension`, `byCategory`, etc.).
    """
    ts = now or _utc_now()
    rid = run_id or f"cnt_{ts.replace(':', '').replace('-', '')}_{uuid.uuid4().hex[:6]}"
    err_list = list(errors or [])

    folder_map: dict[str, dict[str, Any]] = {
        config.drive_folder_id: {
            "folderId": config.drive_folder_id,
            "scanRootId": config.root_id,
            "rootRole": config.role,
            "name": "root",
            "parentId": "",
            "relPath": "",
            "directFileCount": 0,
            "totalFileCount": 0,
            "totalBytes": 0,
            "lastSyncedAt": ts,
        }
    }

    non_folder_items: list[DriveItem] = []
    excluded = 0

    ordered_items = sorted(observed_items, key=lambda i: (i.rel_path.lower(), i.rel_path, i.id))
    for item in ordered_items:
        if item.trashed:
            continue
        if is_excluded(item.rel_path, item.name, config.exclude_patterns):
            excluded += 1
            continue
        if item.mime_type == GOOGLE_FOLDER_MIME:
            folder_map[item.id] = {
                "folderId": item.id,
                "scanRootId": config.root_id,
                "rootRole": config.role,
                "name": item.name,
                "parentId": item.parent_id,
                "relPath": item.rel_path,
                "directFileCount": 0,
                "totalFileCount": 0,
                "totalBytes": 0,
                "lastSyncedAt": ts,
            }
        else:
            non_folder_items.append(item)

    total_files = 0
    total_bytes = 0
    for item in non_folder_items:
        size = int(item.size_bytes or 0)
        total_files += 1
        total_bytes += size
        pid = str(item.parent_id or "")
        if pid in folder_map:
            folder_map[pid]["directFileCount"] += 1
        seen: set[str] = set()
        cursor = pid
        while cursor and cursor not in seen:
            seen.add(cursor)
            if cursor not in folder_map:
                break
            folder_map[cursor]["totalFileCount"] += 1
            folder_map[cursor]["totalBytes"] += size
            cursor = str(folder_map[cursor].get("parentId", ""))

    summary: dict[str, int] = {
        "totalFiles": total_files,
        "totalFolders": len(folder_map),
        "totalBytes": total_bytes,
        "excluded": excluded,
        "errors": len(err_list),
    }

    plan = ScanPlan(
        scan_run=ScanRun(
            run_id=rid,
            root_id=config.root_id,
            mode="counts",
            status=scan_status,
            scanner_version=SCANNER_VERSION,
            config_snapshot=config.reproducibility_snapshot(),
            config_hash=config.config_hash,
            started_at=ts,
            completed_at=ts,
            summary=summary,
            errors=err_list,
        ),
        scan_root_doc=config.to_firestore_doc(),
    )

    # On total failure with no observed items, leave stats/folders untouched.
    if scan_status == "failed" and not observed_items:
        return plan

    plan.folder_upserts = folder_map

    prev = existing_stats or {}
    preserve_photo_count = prev.get("totalFiles") == total_files and prev.get("totalPhotos") is not None
    stats_doc = {
        "totalPhotos": int(prev["totalPhotos"]) if preserve_photo_count else total_files,
        "totalFiles": total_files,
        "missingFiles": int(prev.get("missingFiles") or 0),
        "totalBytes": total_bytes,
        "totalFolders": len(folder_map),
        "duplicateGroupCount": int(prev.get("duplicateGroupCount") or 0),
        "duplicateExtraBytes": int(prev.get("duplicateExtraBytes") or 0),
        "findingsCount": int(prev.get("findingsCount") or 0),
        "hasGpsCount": int(prev.get("hasGpsCount") or 0),
        "byYear": dict(prev.get("byYear") or {}),
        "byMimeType": dict(prev.get("byMimeType") or {}),
        "byExtension": dict(prev.get("byExtension") or {}),
        "byCamera": dict(prev.get("byCamera") or {}),
        "byCategory": dict(prev.get("byCategory") or {}),
        "lastSyncedAt": ts,
        "lastScanMode": "counts",
        "lastCountsScanAt": ts,
        "lastFullScanAt": prev.get("lastFullScanAt"),
        "scannerVersion": SCANNER_VERSION,
    }
    assert_public_stats_safe(stats_doc)
    plan.stats_library = stats_doc
    return plan
