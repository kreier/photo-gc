# ADR-0005: Lazy Photo-File-Version Firestore Data Model

- **Status:** Accepted *(supersedes [ADR-0004](0004-firestore-data-model-for-100k-photos.md))*
- **Date:** 2026-12-21

## Context

[ADR-0004](0004-firestore-data-model-for-100k-photos.md) proposed storing each Google Drive file directly as `photos/{driveFileId}`. Comparing this with the frozen Phase 2A architecture in `kreier/bilder` (`Photo 1 ──< File 1 ──< FileVersion`, plus `Finding`, `ScanRoot`, `ScanRun`, `ScanEvent`, and `PhotoDerivation`) revealed a structural gap:

- Conflating logical `Photo` and physical `File` makes it impossible to cleanly represent exact duplicate copies, RAW+JPEG companion pairs, alternate encodings, in-place byte versions, or multi-parent derived photos.
- On the other hand, naively creating four Firestore documents per photo (`photo` + `file` + `file_version` + `scan_event`) for 100,000 photos would require ~400,000 initial writes (20 days under the Spark 20k writes/day limit) and ~450–600 MiB of indexed storage.

## Decision

Adopt a **compact, lazy-materialized `Photo → File → FileVersion` model** in Firestore that preserves `bilder`'s conceptual invariants while staying within Spark plan quotas:

1. **Public aggregate document (only publicly readable path):**
   - `stats/library`: Global counts (`totalPhotos`, `totalFiles`, `totalBytes`, `totalFolders`, `duplicateGroupCount`, `duplicateExtraBytes`, `findingsCount`, `hasGpsCount`), breakdown maps (`byYear`, `byMimeType`, `byExtension`, `byCamera`, `byCategory`), `lastSyncedAt`, `scannerVersion`. Contains **zero** filenames, Drive IDs, paths, or GPS coordinates.

2. **Private operational & catalog collections (allowlisted users only):**
   - `syncState/{rootId}`: Drive `changes.list` `startPageToken`, last completed `scanRunId`, and sync watermarks. Kept in its own private collection so it can never accidentally inherit public read rules.
   - `scanRoots/{rootId}`: Stable opaque root identity, `driveFolderId`, presentation `label`, `enabled`, reproducibility `config`, `configVersion`, and canonical JSON SHA-256 `configHash`.
   - `scanRuns/{runId}`: Immutable execution record (`rootId`, `mode`, `status`, `scannerVersion`, `configSnapshot`, `configHash`, `startedAt`, `completedAt`, `summary`, `errors`).
   - `scanEvents/{eventId}`: Append-only audit log written **only for meaningful state changes** (`file_discovered`, `file_moved`, `file_modified`, `file_missing`, `file_restored`, `finding_created`, `hash_conflict`, `error`, `root_unavailable`). Unchanged files do not emit events.
   - `folders/{driveFolderId}`: Folder tree metadata (`name`, `parentId`, `relPath`, `directFileCount`, `totalFileCount`, `totalBytes`, `lastSyncedAt`).
   - `files/{driveFileId}`: Authoritative physical Drive file document, keyed by Google Drive `file.id` (which survives renames and moves). Stores:
     - `photoId` (opaque logical Photo ID; defaults to `driveFileId` until grouped)
     - `scanRootId`, `parentId`, `relPath`, `name`, `mimeType`, `ext`, `sizeBytes`, `state` (`present` | `missing` | `excluded` | `trashed`)
     - `sha256`, `md5`, `headRevisionId`, `modifiedTime`, `createdTime`, `takenAt`, `takenAtSource`, `year`
     - Extracted technical metadata (`width`, `height`, `rotation`, `durationMillis`, `cameraMake`, `cameraModel`, `hasGps`, exact private `gps: { lat, lng, alt? }`)
     - Optional thumbnail & perceptual-hash metadata populated by the Blaze thumbnail pipeline ([ADR-0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md)): `thumbPath` (`thumbs/{sha256}.webp`), `thumbStatus`, `thumbWidth`, `thumbHeight`, and optional `dhash`/`phash`
     - `categories`, `tags`, `manual` overrides (manual always takes precedence over extracted metadata)
     - `currentVersion`, `versionCount`, and inline `versions[]` (populated only when `versionCount > 1`; overflow to `files/{driveFileId}/versions/{v}` if needed)
   - `photos/{photoId}` *(lazily materialized)*: Created only when a logical Photo has multiple physical Files (duplicates, RAW+JPEG/companion groups), derivation edges, or explicit Photo-level manual metadata/decisions.
   - `findings/{findingId}`: Unclassified, unsupported, Google-native, or checksum-missing Drive items (`driveFileId`, `relPath`, `name`, `mimeType`, `classification`, `state`, `classifiedFileId`, `evidence`). Preserved as provenance even after classification.
   - `derivations/{derivationId}`: Directional multi-parent provenance edges (`sourcePhotoId`, `derivedPhotoId`, `type`, `evidence`, `actor`, `status`).
   - `duplicateGroups/{sha256}`: Materialized only when 2+ `present` files share a `sha256Checksum` (enables O(1) duplicate review without collection scans).
   - `categories/{categoryId}` & `operations/{opId}`: User taxonomy and safe organization queue (`discover → compare → recommend → approve → quarantine → verify`).

3. **Quota guardrails:**
   - Default initial writes are ~1 write per file plus delta docs (~3.3k writes / ~4–5 MiB for the 3,260 `raw/S24/` images; ~102k writes / ~110–150 MiB across ~6 chunked days at 100k scale).
   - Incremental scans use Drive `changes.list` watermarks.
   - Missing-file detection runs **only** when a full root scan finishes with `status == "completed"` and zero listing errors.
   - Authenticated UI always paginates with `limit(50)` and cursor pagination (`startAfter`).

## Consequences

- **Full conceptual parity with `bilder`:** Clean separation of logical `Photo`, physical `File`, `FileVersion`, `Finding`, `PhotoDerivation`, and scan audit history.
- **3–4x lower Spark write and storage usage:** Avoids duplicating 100k+ stub `photo`, `version`, and `unchanged` event documents on initial import.
- **Privacy enforced by collection layout:** `syncState` and exact `gps` live strictly outside `stats/library`.
- **UI must handle lazy `photos`:** The workspace resolves a file's logical photo via `photos/{photoId}` if present, otherwise treating the `files/{driveFileId}` record as the single-file logical photo view.
