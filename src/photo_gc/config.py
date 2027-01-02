"""Reproducibility configuration for Google Drive scan roots.

Follows the configuration contract from kreier/bilder:
- Only reproducibility-affecting settings participate in `config_hash`.
- Presentation fields (`label`, `enabled`) are excluded from `config_hash`.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

SCANNER_VERSION = "1.1.0"

VALID_ROOT_ROLES: tuple[str, ...] = (
    "canonical",
    "staging",
    "quarantine",
)

DEFAULT_IMAGE_EXTENSIONS: tuple[str, ...] = (
    "jpg",
    "jpeg",
    "heic",
    "heif",
    "png",
    "webp",
    "gif",
    "tif",
    "tiff",
    "bmp",
    "dng",
    "raw",
    "cr2",
    "cr3",
    "nef",
    "arw",
    "orf",
    "rw2",
)

DEFAULT_VIDEO_EXTENSIONS: tuple[str, ...] = (
    "mp4",
    "mov",
    "m4v",
    "avi",
    "mkv",
    "3gp",
    "webm",
)

DEFAULT_SUPPORTED_EXTENSIONS: tuple[str, ...] = tuple(
    sorted(set(DEFAULT_IMAGE_EXTENSIONS + DEFAULT_VIDEO_EXTENSIONS))
)

DEFAULT_RAW_EXTENSIONS: tuple[str, ...] = (
    "dng",
    "raw",
    "cr2",
    "cr3",
    "nef",
    "arw",
    "orf",
    "rw2",
)

DEFAULT_EXCLUDE_PATTERNS: tuple[str, ...] = (
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
    "@eaDir/**",
    "#recycle/**",
    "SYNOPHOTO_*",
    "_photo-gc/**",
    "_quarantine/**",
    "_exports/**",
    "_template/**",
    "_templates/**",
    "library/_template/**",
    "library/_templates/**",
    "library/data/**",
    "*.sqlite",
    "*.sqlite3",
    "*.sqlite-wal",
    "*.sqlite-shm",
    "changes.jsonl",
)

GOOGLE_NATIVE_MIME_PREFIX = "application/vnd.google-apps."
GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder"
GOOGLE_SHORTCUT_MIME = "application/vnd.google-apps.shortcut"


def _normalize_extensions(exts: tuple[str, ...] | list[str]) -> tuple[str, ...]:
    cleaned = {e.strip().lower().lstrip(".") for e in exts if e.strip()}
    return tuple(sorted(cleaned))


def _normalize_patterns(patterns: tuple[str, ...] | list[str]) -> tuple[str, ...]:
    return tuple(sorted({p.strip() for p in patterns if p.strip()}))


@dataclass(frozen=True)
class ScanRootConfig:
    """Configuration for a single Google Drive scan root."""

    root_id: str
    drive_folder_id: str
    label: str = "Google Drive Photo Library"
    role: str = "staging"
    enabled: bool = True
    recursive: bool = True
    follow_shortcuts: bool = False
    supported_extensions: tuple[str, ...] = DEFAULT_SUPPORTED_EXTENSIONS
    exclude_patterns: tuple[str, ...] = DEFAULT_EXCLUDE_PATTERNS
    retain_findings: bool = True
    max_inline_versions: int = 10
    config_version: int = 1
    extra: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.root_id.strip():
            raise ValueError("root_id must not be empty")
        if not self.drive_folder_id.strip():
            raise ValueError("drive_folder_id must not be empty")
        cleaned_role = self.role.strip().lower()
        if cleaned_role not in VALID_ROOT_ROLES:
            raise ValueError(
                f"role must be one of {VALID_ROOT_ROLES}, got '{self.role}'"
            )
        object.__setattr__(self, "role", cleaned_role)
        object.__setattr__(
            self,
            "supported_extensions",
            _normalize_extensions(self.supported_extensions),
        )
        object.__setattr__(
            self,
            "exclude_patterns",
            _normalize_patterns(self.exclude_patterns),
        )

    def reproducibility_snapshot(self) -> dict[str, Any]:
        """Canonical dict of settings that affect scan outcomes.

        Excludes `label` and `enabled` so renaming or toggling a root
        does not alter its reproducibility identity.
        """
        return {
            "driveFolderId": self.drive_folder_id,
            "excludePatterns": list(self.exclude_patterns),
            "followShortcuts": self.follow_shortcuts,
            "recursive": self.recursive,
            "retainFindings": self.retain_findings,
            "supportedExtensions": list(self.supported_extensions),
        }

    def canonical_json(self) -> str:
        """Deterministic canonical JSON serialization of reproducibility config."""
        return json.dumps(
            self.reproducibility_snapshot(),
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=True,
        )

    @property
    def config_hash(self) -> str:
        """SHA-256 hash of the canonical reproducibility snapshot."""
        return hashlib.sha256(self.canonical_json().encode("utf-8")).hexdigest()

    def to_firestore_doc(self) -> dict[str, Any]:
        return {
            "rootId": self.root_id,
            "driveFolderId": self.drive_folder_id,
            "label": self.label,
            "role": self.role,
            "enabled": self.enabled,
            "config": self.reproducibility_snapshot(),
            "configVersion": self.config_version,
            "configHash": self.config_hash,
        }
