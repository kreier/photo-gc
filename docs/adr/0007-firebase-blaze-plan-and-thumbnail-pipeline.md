# ADR-0007: Firebase Blaze Plan, Cloud Storage, and Thumbnail Pipeline

- **Status:** Accepted *(supersedes [ADR-0001](0001-firebase-spark-plan-architecture.md))*
- **Date:** 2026-12-22

## Context

`photo-gc` was originally designed to stay strictly within the Firebase Spark (free) tier ([ADR-0001](0001-firebase-spark-plan-architecture.md)). Without Cloud Functions or Cloud Storage, browser previews were limited to zero-OAuth Google Drive `/file/d/{id}/preview` iframes ([ADR-0006](0006-drive-metadata-and-preview-access.md)), which work for single-file inspection but cannot power fast inline thumbnail grids or deeper server-side image processing.

The `photo-gc` Firebase project has now been upgraded to the **Blaze (pay-as-you-go)** plan. Blaze retains the free-tier allowances while enabling **Cloud Functions for Firebase (2nd gen)** and **Cloud Storage for Firebase**.

## Decision

1. **Retain Quota & Cost Discipline on Blaze:**
   - Continue pre-aggregating public statistics in `stats/library` (1 Firestore read per unauthenticated visit), paginating authenticated queries (`limit(50)` + `startAfter`), and lazily materializing `photos/{photoId}` ([ADR-0005](0005-photo-file-version-firestore-model.md)).
   - Configure Google Cloud Billing budget alerts (e.g., $1 / $5 / $10 thresholds) before deploying billable Functions or Storage workloads.

2. **Private Cloud Storage for Content-Addressed Thumbnails:**
   - Store generated thumbnails in Cloud Storage at `thumbs/{sha256}.webp` (compact WebP, ~320–400 px for grid views, optional larger preview size later).
   - Keying by `sha256` automatically deduplicates exact duplicate copies, matching `duplicateGroups/{sha256}` in [ADR-0005](0005-photo-file-version-firestore-model.md).
   - Enforce the same explicit email allowlist (`kreier.sync@gmail.com`, `matthias.kreier@gmail.com`) in `storage.rules` as in `firestore.rules`. Never make thumbnails publicly readable.

3. **Zero-OAuth Browser + Server-Side Service Account Processing:**
   - The frontend (`photo-gc.web.app`) continues requesting **basic Firebase Sign-In only** (no broad `drive.readonly` OAuth scope).
   - A 2nd-gen authenticated Cloud Function verifies the Firebase Auth ID token against the allowlist, uses the read-only service account (`indexer@photo-gc.iam.gserviceaccount.com`) on the server side to fetch image bytes from Drive, generates the WebP thumbnail, caches it in Cloud Storage, and updates `files/{driveFileId}` with thumbnail metadata (`thumbPath`, `thumbStatus`, `thumbWidth`, `thumbHeight`).
   - Keep Google Drive's `/file/d/{id}/preview` iframe and **Open in Google Drive** link as fallbacks for full-resolution originals and not-yet-processed files.

4. **Hybrid Backfill + On-Demand Processing:**
   - **Bulk historical backfills** (e.g., `raw/S24/` or the 100k+ archive) can run via the local CLI (`src/photo_gc/`) to download each file once, generate thumbnails, upload them to Cloud Storage, and extract deeper metadata (`dhash`/`phash`, full EXIF orientation, XMP/MakerNotes) without incurring thousands of Function cold starts.
   - **Incremental & newly viewed items** are handled lazily by Cloud Functions (or queued by scan events).
   - **Runtime choice:** `functions/` uses **Node.js 24 with `sharp`** (`libvips`) on Cloud Functions 2nd gen (`us-west1`, matching Cloud Storage) for fast cold starts, low memory overhead, and fast WebP thumbnail generation, while `src/photo_gc/` remains in Python for bulk CLI indexing/backfills and future deeper analysis (`dhash`/`phash`, HEIC/RAW, EXIF/XMP).

## Consequences

- **Inline thumbnail grids without OAuth friction:** Authenticated users get fast, private thumbnails in the browser without granting full-Drive OAuth permissions.
- **Deduplicated storage footprint:** Identical files share a single `thumbs/{sha256}.webp` object (~2–4 GB at 100k unique photos assuming 20–40 KB per WebP thumb).
- **Controlled billing surface:** Budget alerts and Spark-style Firestore habits keep ongoing costs minimal while enabling server-side processing.
- **New infrastructure to maintain:** Introduces `storage.rules`, a `functions/` codebase, and IAM permissions between Functions, Storage, Firestore, and the Drive service account.
