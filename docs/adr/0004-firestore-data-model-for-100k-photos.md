# ADR-0004: Quota-Aware Firestore Data Model for 100k+ Photos

- **Status:** Superseded by [ADR-0005](0005-photo-file-version-firestore-model.md)
- **Date:** 2026-12-21

## Context

The target collection exceeds **100,000 photos**. On the Firebase Spark plan, Firestore allows:
- **1 GiB** total storage
- **50,000 reads/day**
- **20,000 writes/day**
- **20,000 deletes/day**

Naive per-document client aggregation (e.g., querying all 100k documents to compute totals) or full re-writes on every sync would immediately exhaust daily quotas.

## Decision

1. **Pre-Aggregated Summary Documents:**
   - `stats/library`: Single document holding global counts, total bytes, breakdown maps (`byYear`, `byMimeType`, `byCategory`), and sync metadata. Updated once at the end of each sync run.
   - `folders/{folderId}`: Stores folder metadata, parent reference, and per-folder photo counts so folder trees can be navigated without scanning `photos/`.

2. **Compact Photo Documents (`photos/{driveFileId}`):**
   - Keyed by Google Drive `fileId` for idempotent upserts.
   - Stores only essential fields (`name`, `parentId`, `mimeType`, `sizeBytes`, `takenAt`, `modifiedTime`, `categories`, `tags`, `width`, `height`) to stay well under the 1 GiB storage limit (~30–50 MB for 100k compact docs).

3. **Incremental Sync (`changes.list` / `modifiedTime`):**
   - After initial bulk import (chunked across days or batched within the 20k writes/day limit), subsequent syncs only process changed/new/deleted Drive files using Drive's `changes` API or `modifiedTime` watermark stored in `stats/syncState`.

4. **Paginated Queries:**
   - The authenticated UI always queries `photos` with `limit(50)` and cursor-based pagination (`startAfter`), using composite indexes defined in `firestore.indexes.json`.

## Consequences

- **Fits comfortably in Spark tier:** 100k compact documents fit within 1 GiB, and daily incremental syncs use a small fraction of the 20k writes/day budget.
- **Fast UI loads:** Public stats load in 1 read; folder browsing and paginated photo grids stay under a few hundred reads per session.
- **Eventual consistency for stats:** Aggregate numbers in `stats/library` update when the sync/aggregation step runs rather than on every individual photo edit unless explicitly incremented.
