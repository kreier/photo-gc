"""Deterministic classification and EXIF/GPS extraction for Drive items."""

from __future__ import annotations

import fnmatch
import re
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any

from .config import (
    DEFAULT_RAW_EXTENSIONS,
    GOOGLE_FOLDER_MIME,
    GOOGLE_NATIVE_MIME_PREFIX,
    GOOGLE_SHORTCUT_MIME,
    ScanRootConfig,
)
from .models import DriveItem

_EXIF_DT_RE = re.compile(
    r"^(?P<y>\d{4}):(?P<m>\d{2}):(?P<d>\d{2})[ T](?P<H>\d{2}):(?P<M>\d{2}):(?P<S>\d{2})"
)


@dataclass(frozen=True)
class ClassificationResult:
    """Outcome of classifying a single Drive item."""

    kind: str  # "folder" | "file" | "finding" | "excluded"
    reason: str
    ext: str = ""


def normalize_extension(name: str, api_extension: str | None = None) -> str:
    """Return lowercase extension without leading dot."""
    if api_extension:
        ext = api_extension.strip().lower().lstrip(".")
        if ext:
            return ext
    suffix = PurePosixPath(name).suffix
    return suffix.lower().lstrip(".") if suffix else ""


def is_excluded(rel_path: str, name: str, patterns: tuple[str, ...]) -> bool:
    """Check if a relative path or basename matches any exclude pattern."""
    normalized = rel_path.strip("/")
    for pattern in patterns:
        if fnmatch.fnmatch(name, pattern) or fnmatch.fnmatch(normalized, pattern):
            return True
        if pattern.endswith("/**"):
            prefix = pattern[:-3].strip("/")
            if normalized == prefix or normalized.startswith(prefix + "/"):
                return True
    return False


def classify_drive_item(item: DriveItem, config: ScanRootConfig) -> ClassificationResult:
    """Deterministically classify a Drive item as folder, file, finding, or excluded."""
    ext = normalize_extension(item.name, item.file_extension)

    if is_excluded(item.rel_path, item.name, config.exclude_patterns):
        return ClassificationResult(kind="excluded", reason="exclude_pattern", ext=ext)

    if item.mime_type == GOOGLE_FOLDER_MIME:
        return ClassificationResult(kind="folder", reason="google_folder", ext="")

    if item.mime_type == GOOGLE_SHORTCUT_MIME:
        return ClassificationResult(kind="finding", reason="shortcut", ext=ext)

    if item.mime_type.startswith(GOOGLE_NATIVE_MIME_PREFIX):
        return ClassificationResult(kind="finding", reason="google_native", ext=ext)

    is_supported_ext = ext in config.supported_extensions
    is_media_mime = item.mime_type.startswith(("image/", "video/"))

    if not is_supported_ext:
        if is_media_mime:
            return ClassificationResult(
                kind="finding", reason="unconfigured_media_extension", ext=ext
            )
        return ClassificationResult(
            kind="finding", reason="unsupported_format", ext=ext
        )

    if not item.sha256:
        return ClassificationResult(
            kind="finding", reason="missing_checksum", ext=ext
        )

    return ClassificationResult(kind="file", reason="supported_media", ext=ext)


def parse_exif_datetime(raw: str | None) -> str | None:
    """Convert EXIF 'YYYY:MM:DD HH:MM:SS' timestamp to ISO-8601 string."""
    if not raw:
        return None
    text = raw.strip()
    match = _EXIF_DT_RE.match(text)
    if match:
        g = match.groupdict()
        return f"{g['y']}-{g['m']}-{g['d']}T{g['H']}:{g['M']}:{g['S']}"
    # Already ISO-like? Accept standard YYYY-MM-DD prefix.
    if re.match(r"^\d{4}-\d{2}-\d{2}", text):
        return text
    return None


def extract_taken_at(item: DriveItem) -> tuple[str | None, str]:
    """Return (taken_at_iso, source) preserving explicit timestamp provenance."""
    exif_time = parse_exif_datetime(item.image_media_metadata.get("time"))
    if exif_time:
        return exif_time, "exif"
    if item.created_time:
        return item.created_time, "createdTime"
    if item.modified_time:
        return item.modified_time, "modifiedTime"
    return None, "unknown"


def extract_year(taken_at: str | None) -> int | None:
    if not taken_at or len(taken_at) < 4:
        return None
    prefix = taken_at[:4]
    if prefix.isdigit():
        year = int(prefix)
        if 1900 <= year <= 2200:
            return year
    return None


def extract_gps(item: DriveItem) -> dict[str, float] | None:
    """Extract exact private GPS coordinates from Drive imageMediaMetadata."""
    loc = item.image_media_metadata.get("location")
    if not isinstance(loc, dict):
        return None
    lat = loc.get("latitude")
    lng = loc.get("longitude")
    if lat is None or lng is None:
        return None
    gps: dict[str, float] = {"lat": float(lat), "lng": float(lng)}
    alt = loc.get("altitude")
    if alt is not None:
        gps["alt"] = float(alt)
    return gps


def extract_technical_metadata(item: DriveItem, ext: str) -> dict[str, Any]:
    """Build normalized extracted metadata dict from Drive API v3 fields."""
    img = item.image_media_metadata
    vid = item.video_media_metadata
    taken_at, taken_at_source = extract_taken_at(item)
    gps = extract_gps(item)

    width = img.get("width") if img.get("width") is not None else vid.get("width")
    height = img.get("height") if img.get("height") is not None else vid.get("height")

    camera_make = (img.get("cameraMake") or "").strip() or None
    camera_model = (img.get("cameraModel") or "").strip() or None

    data: dict[str, Any] = {
        "takenAt": taken_at,
        "takenAtSource": taken_at_source,
        "year": extract_year(taken_at),
        "width": int(width) if width is not None else None,
        "height": int(height) if height is not None else None,
        "rotation": int(img["rotation"]) if img.get("rotation") is not None else None,
        "durationMillis": (
            int(vid["durationMillis"]) if vid.get("durationMillis") is not None else None
        ),
        "cameraMake": camera_make,
        "cameraModel": camera_model,
        "hasGps": gps is not None,
        "ext": ext,
    }
    if gps is not None:
        data["gps"] = gps
    return data


def detect_companion_proposals(
    files: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Detect candidate RAW+JPEG / Still+Video companion pairs deterministically.

    Never auto-merges; returns reviewable proposals grouped by (parentId, stem).
    """
    raw_exts = set(DEFAULT_RAW_EXTENSIONS)
    buckets: dict[tuple[str, str], list[dict[str, Any]]] = {}

    for rec in files.values():
        if rec.get("state") != "present":
            continue
        name = rec.get("name", "")
        stem = PurePosixPath(name).stem.lower()
        if not stem:
            continue
        key = (str(rec.get("parentId", "")), stem)
        buckets.setdefault(key, []).append(rec)

    proposals: list[dict[str, Any]] = []
    for (parent_id, stem), group in sorted(buckets.items()):
        if len(group) < 2:
            continue
        exts = {str(r.get("ext", "")).lower() for r in group}
        has_raw = bool(exts & raw_exts)
        has_jpg = bool(exts & {"jpg", "jpeg", "heic", "heif"})
        has_vid = bool(exts & {"mp4", "mov"})
        if (has_raw and has_jpg) or (has_jpg and has_vid):
            kind = "raw_plus_jpeg" if (has_raw and has_jpg) else "motion_companion"
            ordered = sorted(group, key=lambda r: str(r["driveFileId"]))
            proposals.append(
                {
                    "kind": kind,
                    "parentId": parent_id,
                    "stem": stem,
                    "driveFileIds": [r["driveFileId"] for r in ordered],
                    "extensions": sorted(exts),
                }
            )
    return proposals
