# photo-gc

**Manage a 100k+ photo collection in Google Drive with [photo-gc.web.app](https://photo-gc.web.app) on Firebase (Blaze plan) and Google Cloud.**

## What is `photo-gc`?

`photo-gc` is a lightweight web application and indexing pipeline designed to organize, inspect, and manage a large personal photo archive stored in a dedicated Google Drive folder tree.

### Key Capabilities

- **Public Library Statistics (`photo-gc.web.app`)**: Unauthenticated visitors can view pre-aggregated statistics about the photo library (total photo count, storage footprint, breakdown by year and file type, and last sync timestamp) without exposing private photos or filenames.
- **Authenticated Photo Management**: Signing in unlocks the full management workspace to browse folders, search and filter photos, assign categories and tags, and queue or execute file moves.
- **Firebase Blaze Plan with Spark-Style Quota Discipline**: Upgraded to Blaze ([ADR-0007](adr/0007-firebase-blaze-plan-and-thumbnail-pipeline.md)) to enable private Cloud Storage thumbnails (`thumbs/{sha256}.webp`) and 2nd-gen Cloud Functions for on-demand processing while keeping `stats/library` to 1 read per public visit.
- **Two-Tier Google Drive Access**:
  - **Phase 1 (Service Account)**: Dedicated Google Cloud Service Account granted access to the root photo folder and subfolders for indexing and metadata sync.
  - **Phase 2+ (`kreier.sync@gmail.com`)**: Dedicated Google account via OAuth2 for file creation, cross-folder moves, and write operations not supported by service accounts on personal Drive.

## Architecture & Decisions

All key architectural choices are documented as Architecture Decision Records (ADRs):

- [ADR Index](adr/README.md)
- [ADR-0001: Firebase Spark Plan Architecture](adr/0001-firebase-spark-plan-architecture.md) *(superseded by ADR-0007)*
- [ADR-0002: Google Drive Service Account and Dedicated Sync Account](adr/0002-google-drive-service-account-and-sync-account.md)
- [ADR-0003: Public Library Statistics and Authenticated Workspace](adr/0003-public-stats-and-authenticated-workspace.md)
- [ADR-0004: Quota-Aware Firestore Data Model for 100k+ Photos](adr/0004-firestore-data-model-for-100k-photos.md) *(superseded by ADR-0005)*
- [ADR-0005: Lazy Photo-File-Version Firestore Data Model](adr/0005-photo-file-version-firestore-model.md)
- [ADR-0006: Google Drive Metadata Indexing, Exact GPS Storage, and Browser Previews](adr/0006-drive-metadata-and-preview-access.md)
- [ADR-0007: Firebase Blaze Plan, Cloud Storage, and Thumbnail Pipeline](adr/0007-firebase-blaze-plan-and-thumbnail-pipeline.md)
- [ADR-0008: Multi-Zone Canonical Archive, DS216+II Sync, Quarantine, and Deletion Tombstone Ledger](adr/0008-canonical-archive-quarantine-and-tombstone-ledger.md)
- [ADR-0009: Burst Stacks, Curation Picks, and Selective Export to iCloud & Google Photos](adr/0009-burst-stacks-curation-and-cloud-photo-export.md)

## Roadmap

1. **Foundation & Docs** *(Done)*: Repository structure, ADRs, Firebase configuration, and GitHub Pages documentation.
2. **Drive Indexer (Service Account)** *(Done)*: Deterministic scanner (`src/photo_gc/`) using Drive API v3 server-computed checksums & EXIF metadata, writing `stats/library`, `syncState/`, `scanRoots/`, `scanRuns/`, `scanEvents/`, `folders/`, `files/`, lazy `photos/`, `findings/`, and `duplicateGroups/`. Includes `--no-initial-discovery-events` for bulk 100k+ imports and fast `--mode counts` scans.
3. **Public Stats, Previews & Management UI (`photo-gc.web.app`)** *(Done — v0.7.0)*: Mobile-friendly PWA on Firebase Hosting. Public visitors see aggregate stats (`stats/library`, 1 read). Signing in swaps directly to a 6-tab management workspace (**Library / Folders / Review / Places / Stats / System**) with WebP thumbnails, Drive iframe fallback, manual metadata overrides, interactive Leaflet + MarkerCluster map, and scan-request buttons.
4. **Safe Write & Move Operations (`kreier.sync@gmail.com`)** *(Done — awaiting OAuth bootstrap)*: `photo-gc auth-oauth` + `photo-gc apply-ops` worker enforcing `pending → approved → execute → verify SHA-256` with reversible `_quarantine/` moves and explicit refusal of permanent deletion.
5. **Blaze Thumbnail Pipeline & Private Cloud Storage** *(Done — [ADR-0007](adr/0007-firebase-blaze-plan-and-thumbnail-pipeline.md))*: Content-addressed `thumbs/{sha256}.webp` thumbnails in private Cloud Storage, allowlisted `storage.rules`, Node.js 24 `sharp` Cloud Function (`us-west1`) with HEIC support, and bulk backfill script (`functions/backfill_thumbs.js`).
6. **Two-Stage Native Cloud Function Scanning** *(Done — v0.8.0+)*: **Update Counts** (`refreshFolderCounts`, live progress bar) and **Scan Metadata** (`runMetadataScan`, live `onSnapshot` progress bar with years, cameras, GPS, SHA-256 duplicates, tombstones, and findings) run directly on Firebase Blaze Cloud Functions (2nd gen, Node.js 24, `us-west1`). The Python CLI (`src/photo_gc/`) remains available for 100k+ bulk offline imports.
7. **`kreier/photo-diff` Index API (`GET /api/v1/index`)** *(Done — v1.1.2)*: Bearer-authenticated (`PHOTO_GC_API_TOKEN` secret) endpoint rewritten via Firebase Hosting at `https://photo-gc.web.app/api/v1/index`, conforming to `spec/openapi.yaml` and `spec/index.schema.json` (`schema_version: "1.0"`). Supports `?summary=true` (1–2 cached reads), `?since=<ISO8601>`, and `?cursor=<tok>&limit=<n>` scoped to the `canonical` (`library`) root when registered.
