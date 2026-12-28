"""Domain models aligned with ADR-0005 and ADR-0006."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# Strictly allowlisted keys permitted inside public `stats/library`.
PUBLIC_STATS_ALLOWED_KEYS = frozenset(
    {
        "totalPhotos",
        "totalFiles",
        "missingFiles",
        "canonicalFiles",
        "stagingFiles",
        "quarantinedFiles",
        "purgedFiles",
        "tombstoneCount",
        "stackCount",
        "exportableCount",
        "totalBytes",
        "totalFolders",
        "duplicateGroupCount",
        "duplicateExtraBytes",
        "findingsCount",
        "hasGpsCount",
        "byYear",
        "byMimeType",
        "byExtension",
        "byCamera",
        "byCategory",
        "lastSyncedAt",
        "lastScanMode",
        "lastCountsScanAt",
        "lastFullScanAt",
        "scannerVersion",
    }
)


@dataclass(frozen=True)
class DriveItem:
    """Normalized representation of a Google Drive API v3 file or folder resource."""

    id: str
    name: str
    mime_type: str
    parents: tuple[str, ...] = ()
    file_extension: str | None = None
    size_bytes: int | None = None
    sha256: str | None = None
    md5: str | None = None
    head_revision_id: str | None = None
    created_time: str | None = None
    modified_time: str | None = None
    trashed: bool = False
    image_media_metadata: dict[str, Any] = field(default_factory=dict)
    video_media_metadata: dict[str, Any] = field(default_factory=dict)
    rel_path: str = ""
    parent_id: str = ""

    @classmethod
    def from_api(
        cls,
        raw: dict[str, Any],
        *,
        rel_path: str = "",
        parent_id: str = "",
    ) -> "DriveItem":
        parents = tuple(raw.get("parents") or ())
        resolved_parent = parent_id or (parents[0] if parents else "")
        size_raw = raw.get("size")
        size_bytes = int(size_raw) if size_raw is not None else None
        return cls(
            id=str(raw["id"]),
            name=str(raw.get("name", "")),
            mime_type=str(raw.get("mimeType", "application/octet-stream")),
            parents=parents,
            file_extension=raw.get("fileExtension"),
            size_bytes=size_bytes,
            sha256=raw.get("sha256Checksum"),
            md5=raw.get("md5Checksum"),
            head_revision_id=raw.get("headRevisionId"),
            created_time=raw.get("createdTime"),
            modified_time=raw.get("modifiedTime"),
            trashed=bool(raw.get("trashed", False)),
            image_media_metadata=dict(raw.get("imageMediaMetadata") or {}),
            video_media_metadata=dict(raw.get("videoMediaMetadata") or {}),
            rel_path=rel_path or str(raw.get("name", "")),
            parent_id=resolved_parent,
        )


@dataclass
class ScanEvent:
    """Append-only event emitted only for meaningful state changes."""

    event_id: str
    scan_run_id: str
    seq: int
    event_type: str
    entity_type: str
    entity_id: str
    occurred_at: str
    actor: str = "scanner"
    rel_path: str = ""
    details: dict[str, Any] = field(default_factory=dict)

    def to_firestore_doc(self) -> dict[str, Any]:
        return {
            "eventId": self.event_id,
            "scanRunId": self.scan_run_id,
            "seq": self.seq,
            "eventType": self.event_type,
            "entityType": self.entity_type,
            "entityId": self.entity_id,
            "actor": self.actor,
            "relPath": self.rel_path,
            "occurredAt": self.occurred_at,
            "details": self.details,
        }


@dataclass
class ScanRun:
    """Immutable audit record of one scanner execution."""

    run_id: str
    root_id: str
    mode: str
    status: str
    scanner_version: str
    config_snapshot: dict[str, Any]
    config_hash: str
    started_at: str
    completed_at: str | None = None
    summary: dict[str, int] = field(default_factory=dict)
    errors: list[dict[str, Any]] = field(default_factory=list)

    def to_firestore_doc(self) -> dict[str, Any]:
        return {
            "runId": self.run_id,
            "rootId": self.root_id,
            "mode": self.mode,
            "status": self.status,
            "scannerVersion": self.scanner_version,
            "configSnapshot": self.config_snapshot,
            "configHash": self.config_hash,
            "startedAt": self.started_at,
            "completedAt": self.completed_at,
            "summary": self.summary,
            "errors": self.errors,
        }


def assert_public_stats_safe(doc: dict[str, Any]) -> None:
    """Guardrail guaranteeing no private fields leak into `stats/library`."""
    unexpected = set(doc.keys()) - PUBLIC_STATS_ALLOWED_KEYS
    if unexpected:
        raise ValueError(
            f"Refusing to write non-allowlisted keys to stats/library: {sorted(unexpected)}"
        )
