"""Burst stack proposals, best-file representation selection, and cloud export evaluation (ADR-0009).

Pure domain logic (zero Google Drive or Firebase SDK imports) mirroring kreier/bilder's
non-authoritative proposal and export curation patterns.
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone
from typing import Any

from .config import DEFAULT_RAW_EXTENSIONS

VALID_PICK_STATUSES = frozenset({"pick", "neutral", "reject"})

# Deterministic delivery preference when a logical Photo has multiple physical Files
# (e.g., camera RAW + JPEG companion). Lower score = higher priority for consumer cloud export.
_DELIVERY_EXT_PRIORITY: dict[str, int] = {
    "jpg": 1,
    "jpeg": 1,
    "heic": 2,
    "heif": 2,
    "webp": 3,
    "png": 4,
    "tif": 5,
    "tiff": 5,
    "mp4": 6,
    "mov": 7,
    "m4v": 7,
}

DEFAULT_EXPORT_INCLUDE_TAGS: tuple[str, ...] = (
    "export",
    "icloud",
    "gphotos",
    "google-photos",
    "highlights",
    "share",
)


def _parse_iso_dt(raw: str | None) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _effective_taken_at(rec: dict[str, Any]) -> str | None:
    manual = rec.get("manual")
    if isinstance(manual, dict) and manual.get("takenAt"):
        return str(manual["takenAt"])
    if rec.get("takenAt"):
        return str(rec["takenAt"])
    return None


def detect_burst_proposals(
    files: dict[str, dict[str, Any]],
    *,
    window_seconds: float = 3.0,
    min_size: int = 3,
    dismissed_dedupe_keys: set[str] | frozenset[str] = frozenset(),
    now: str | None = None,
) -> list[dict[str, Any]]:
    """Detect rapid same-camera burst sequences as non-authoritative proposals.

    Follows kreier/bilder ADR 0005 & photo-gc ADR-0009:
    - Operates on distinct logical `photoId`s (never splitting RAW+JPEG companions of one shot).
    - Requires matching non-empty `cameraModel` and gap <= `window_seconds`.
    - Skips proposals whose deterministic `dedupeKey` was previously dismissed.
    - Leaves existing user-assigned `stackId` photos untouched.
    """
    ts = now or datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    # Representative present file per unstacked logical Photo.
    by_photo: dict[str, dict[str, Any]] = {}
    for rec in files.values():
        if rec.get("state") != "present":
            continue
        if rec.get("stackId"):
            continue
        mime = str(rec.get("mimeType") or "")
        if mime.startswith("video/"):
            continue
        pid = str(rec.get("photoId") or rec.get("driveFileId") or "")
        if not pid:
            continue
        if pid not in by_photo:
            by_photo[pid] = rec
        else:
            # Prefer non-RAW companion for display metadata if both exist.
            cur_ext = str(by_photo[pid].get("ext") or "").lower()
            new_ext = str(rec.get("ext") or "").lower()
            if cur_ext in DEFAULT_RAW_EXTENSIONS and new_ext not in DEFAULT_RAW_EXTENSIONS:
                by_photo[pid] = rec

    timed: list[tuple[datetime, str, str, str, dict[str, Any]]] = []
    for pid, rec in by_photo.items():
        cam = str(rec.get("cameraModel") or "").strip()
        if not cam:
            continue
        taken_raw = _effective_taken_at(rec)
        dt = _parse_iso_dt(taken_raw)
        if dt is None or not taken_raw:
            continue
        timed.append((dt, pid, taken_raw, cam, rec))

    timed.sort(key=lambda t: (t[0], t[1]))

    groups: list[list[tuple[datetime, str, str, str, dict[str, Any]]]] = []
    current: list[tuple[datetime, str, str, str, dict[str, Any]]] = []

    for entry in timed:
        if not current:
            current = [entry]
            continue
        prev = current[-1]
        gap = (entry[0] - prev[0]).total_seconds()
        if entry[3] == prev[3] and 0 <= gap <= window_seconds:
            current.append(entry)
        else:
            if len(current) >= min_size:
                groups.append(current)
            current = [entry]
    if len(current) >= min_size:
        groups.append(current)

    proposals: list[dict[str, Any]] = []
    for burst in groups:
        photo_ids = [b[1] for b in burst]
        file_ids = [str(b[4].get("driveFileId") or b[1]) for b in burst]
        dedupe_raw = "burst::" + ",".join(sorted(photo_ids))
        dedupe_key = hashlib.sha256(dedupe_raw.encode("utf-8")).hexdigest()[:24]
        if dedupe_key in dismissed_dedupe_keys:
            continue

        # Default recommended primary: highest-rated or Pick frame, else middle/first frame.
        best_idx = 0
        best_score = (-1, -1, 0)
        for idx, (_, _, _, _, rec) in enumerate(burst):
            is_pick = 1 if rec.get("pickStatus") == "pick" else 0
            rating = int(rec.get("rating") or 0)
            size = int(rec.get("sizeBytes") or 0)
            score = (is_pick, rating, size)
            if score > best_score:
                best_score = score
                best_idx = idx

        primary_pid = photo_ids[best_idx]
        start_iso = burst[0][2]
        end_iso = burst[-1][2]
        cam = burst[0][3]

        proposals.append(
            {
                "proposalId": f"prop_burst_{dedupe_key}",
                "type": "burst_stack",
                "status": "pending",
                "dedupeKey": dedupe_key,
                "confidence": 0.9,
                "label": f"Burst — {start_iso[:19].replace('T', ' ')} ({len(burst)} shots)",
                "reason": (
                    f"{len(burst)} rapid exposures from {cam} within {window_seconds:g}s intervals; "
                    "keep all frames in canonical archive and pick 1 for cloud export."
                ),
                "recommendedPrimaryPhotoId": primary_pid,
                "memberPhotoIds": photo_ids,
                "memberFileIds": file_ids,
                "cameraModel": cam,
                "capturedStartAt": start_iso,
                "capturedEndAt": end_iso,
                "createdAt": ts,
            }
        )

    return proposals


def select_best_delivery_file(
    photo_files: list[dict[str, Any]],
    *,
    allow_raw_fallback: bool = False,
) -> dict[str, Any] | None:
    """Pick the best consumer-friendly file representation for a logical Photo (ADR-0009).

    Prefers non-RAW edited/high-res JPEG or HEIC over camera RAW sensor files when
    a logical Photo has multiple physical Files.
    """
    present = [f for f in photo_files if f.get("state") == "present"]
    if not present:
        return None

    non_raw = [
        f
        for f in present
        if str(f.get("ext") or "").lower() not in DEFAULT_RAW_EXTENSIONS
    ]
    candidates = non_raw if non_raw else (present if allow_raw_fallback else [])
    if not candidates:
        return None

    def _rank(rec: dict[str, Any]) -> tuple[int, int, int, str]:
        ext = str(rec.get("ext") or "").lower()
        ext_prio = _DELIVERY_EXT_PRIORITY.get(ext, 50)
        is_canonical = 0 if rec.get("rootRole") == "canonical" else 1
        pixels = int(rec.get("width") or 0) * int(rec.get("height") or 0)
        size = int(rec.get("sizeBytes") or 0)
        return (is_canonical, ext_prio, -(pixels or size), str(rec.get("driveFileId") or ""))

    candidates.sort(key=_rank)
    return candidates[0]


def evaluate_export_subset(
    files: dict[str, dict[str, Any]],
    stacks: dict[str, dict[str, Any]] | None = None,
    *,
    profile_id: str = "icloud",
    target: str = "icloud",
    require_canonical: bool = True,
    min_rating: int = 3,
    include_tags: tuple[str, ...] | list[str] = DEFAULT_EXPORT_INCLUDE_TAGS,
    allow_raw_fallback: bool = False,
    now: str | None = None,
) -> dict[str, Any]:
    """Evaluate which canonical logical Photos qualify for downstream export (ADR-0009).

    Ratified rule:
      1. Must have a `present` file in a `canonical` root (when `require_canonical=True`).
      2. `pickStatus != "reject"`.
      3. Burst / Stack collapse: if `stackId` is set, only frames with `pickStatus == "pick"`
         (or `isStackPrimary == True` / `stack.primaryPhotoId == photoId` when the stack has
         no explicit `pick` frames) are eligible; all other burst frames stay archived-only.
      4. Must satisfy (`pickStatus == "pick"` OR `rating >= min_rating` OR
         `exportTargets` contains `target` OR `tags`/`categories` intersect `include_tags`).
    """
    ts = now or datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    stacks_map = stacks or {}
    tag_set = {t.strip().lower() for t in include_tags if t.strip()}
    target_norm = target.strip().lower()

    # Group physical files by logical photoId.
    files_by_photo: dict[str, list[dict[str, Any]]] = {}
    for rec in files.values():
        if rec.get("state") != "present":
            continue
        if require_canonical and rec.get("rootRole", "staging") != "canonical":
            continue
        pid = str(rec.get("photoId") or rec.get("driveFileId") or "")
        if pid:
            files_by_photo.setdefault(pid, []).append(rec)

    # Pre-scan stacks to check whether any member of a stack has an explicit `pick`.
    stack_has_explicit_pick: dict[str, bool] = {}
    stack_members_seen: dict[str, list[str]] = {}
    for pid, pfiles in files_by_photo.items():
        stack_id = next((str(f["stackId"]) for f in pfiles if f.get("stackId")), "")
        if not stack_id:
            continue
        stack_members_seen.setdefault(stack_id, []).append(pid)
        if any(f.get("pickStatus") == "pick" for f in pfiles):
            stack_has_explicit_pick[stack_id] = True

    export_items: list[dict[str, Any]] = []
    suppressed_burst_frames = 0
    rejected_count = 0
    skipped_unpicked_count = 0
    skipped_raw_only_count = 0

    for pid in sorted(files_by_photo):
        pfiles = files_by_photo[pid]

        # Aggregate logical Photo curation state across its physical files.
        if any(f.get("pickStatus") == "reject" for f in pfiles):
            rejected_count += 1
            continue

        is_pick = any(f.get("pickStatus") == "pick" for f in pfiles)
        rating = max(int(f.get("rating") or 0) for f in pfiles)
        stack_id = next((str(f["stackId"]) for f in pfiles if f.get("stackId")), "")
        is_stack_primary = any(bool(f.get("isStackPrimary")) for f in pfiles)
        if stack_id and stack_id in stacks_map:
            if str(stacks_map[stack_id].get("primaryPhotoId") or "") == pid:
                is_stack_primary = True

        # Burst / Stack collapse gate!
        if stack_id:
            if stack_has_explicit_pick.get(stack_id):
                if not is_pick:
                    suppressed_burst_frames += 1
                    continue
            else:
                if not is_stack_primary:
                    # Fallback if no member was marked primary: keep earliest member Id
                    members = sorted(stack_members_seen.get(stack_id) or [pid])
                    if pid != members[0]:
                        suppressed_burst_frames += 1
                        continue
                    is_stack_primary = True

        all_tags: set[str] = set()
        all_targets: set[str] = set()
        for f in pfiles:
            for t in f.get("tags") or []:
                all_tags.add(str(t).strip().lower())
            for c in f.get("categories") or []:
                all_tags.add(str(c).strip().lower())
            for et in f.get("exportTargets") or []:
                all_targets.add(str(et).strip().lower())

        qualifies = (
            is_pick
            or (min_rating > 0 and rating >= min_rating)
            or (target_norm in all_targets)
            or (target_norm in all_tags)
            or bool(all_tags & tag_set)
        )
        if not qualifies:
            skipped_unpicked_count += 1
            continue

        delivery = select_best_delivery_file(pfiles, allow_raw_fallback=allow_raw_fallback)
        if delivery is None:
            skipped_raw_only_count += 1
            continue

        export_items.append(
            {
                "exportItemId": f"{profile_id}_{pid}",
                "profileId": profile_id,
                "target": target_norm,
                "photoId": pid,
                "selectedDriveFileId": delivery.get("driveFileId"),
                "relPath": delivery.get("relPath"),
                "name": delivery.get("name"),
                "ext": delivery.get("ext"),
                "mimeType": delivery.get("mimeType"),
                "sha256": delivery.get("sha256"),
                "sizeBytes": int(delivery.get("sizeBytes") or 0),
                "takenAt": _effective_taken_at(delivery),
                "rating": rating,
                "pickStatus": "pick" if is_pick else "neutral",
                "stackId": stack_id or None,
                "desiredState": "present",
                "evaluatedAt": ts,
            }
        )

    total_bytes = sum(it["sizeBytes"] for it in export_items)
    return {
        "profileId": profile_id,
        "target": target_norm,
        "evaluatedAt": ts,
        "criteria": {
            "requireCanonical": require_canonical,
            "minRating": min_rating,
            "includeTags": sorted(tag_set),
            "collapseStacks": True,
        },
        "summary": {
            "candidatePhotos": len(files_by_photo),
            "exportedPhotos": len(export_items),
            "exportedBytes": total_bytes,
            "suppressedBurstFrames": suppressed_burst_frames,
            "rejectedPhotos": rejected_count,
            "unpickedSkipped": skipped_unpicked_count,
            "rawOnlySkipped": skipped_raw_only_count,
        },
        "items": export_items,
    }
