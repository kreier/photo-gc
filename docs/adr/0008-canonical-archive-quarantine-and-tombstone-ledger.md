# ADR-0008: Multi-Zone Canonical Archive, DS216+II Sync, Quarantine, and Deletion Tombstone Ledger

- **Status:** Accepted *(extends [ADR-0002](0002-google-drive-service-account-and-sync-account.md), [ADR-0003](0003-public-stats-and-authenticated-workspace.md), and [ADR-0005](0005-photo-file-version-firestore-model.md); refines the `v0.3.0` permanent-deletion ban)*
- **Date:** 2026-12-27

## Context

`photo-gc` originally indexed a single `RAW` Google Drive folder tree (including legacy copies such as `raw/ds216` and uncurated device dumps) as its sole scan root (`primary`), and `src/photo_gc/ops_worker.py` (`v0.3.0`) refused permanent deletion under all circumstances.

The target architecture establishes **one curated origin of truth**:
1. A dedicated **Curated** Google Drive folder (`role: "canonical"`) with a refined folder structure, bootstrapped first in Google Drive and subsequently synced with the `/photo` share on the **Synology DiskStation DS216+II** (while `raw/` stays untouched as `role: "staging"` and `raw/ds216` remains a frozen historical snapshot that is no longer updated).
2. Not every file discovered in `RAW` belongs in the canonical library: exact and redundant duplicates are removed, uncertain rejects move to **Quarantine**, and confirmed rejects are staged for **permanent deletion**.
3. Even when a physical file is deleted forever from Google Drive and the NAS, **the Firestore catalog must never forget it**: where the file was, its content fingerprint (`sha256` and optional perceptual hash), its cached WebP thumbnail, when it was deleted, who approved it, and why — so if the same file ever reappears in a future SD-card import, phone dump, or backup restore, `photo-gc` immediately recognizes it instead of re-importing it.

In the sister project `kreier/bilder` (`ADR 0003`), a similar safety model was validated on 70k+ photos using `scan_root_role` (`canonical` vs. `external`), a 6-state preservation lifecycle, an approval-gated `quarantine_item` inventory, and a `deleted_content_fingerprint` tombstone ledger.

## Decision

1. **Three-Zone Google Drive Topology & `scanRoots/{rootId}.role`:**
   - Extend `scanRoots/{rootId}` ([ADR-0005](0005-photo-file-version-firestore-model.md)) with an explicit `role` field:
     - **`canonical`** — The new Curated Google Drive folder with a refined folder hierarchy, bootstrapped in Drive and synced with Synology DS216+II `/photo` (via Synology Cloud Sync). Acts as the single origin of truth for preserved media.
     - **`staging`** — The existing `RAW` Google Drive folder (`raw/*`), kept as-is (`raw/ds216` frozen) as an intake/historical triage zone prior to promotion, deduplication, or rejection.
     - **`quarantine`** — An isolated Google Drive folder (`_quarantine/`, outside the DS216+II Cloud Sync root) holding removed duplicates and rejected files, with a dedicated `_quarantine/_to_purge/` subfolder for approved final purges.
   - **Byte-immutability for NAS sync stability:** Following `kreier/bilder`, `photo-gc` treats `canonical` files as byte-immutable (tags, ratings, picks, date overrides, and notes live in Firestore rather than mutating EXIF/XMP inside image files), keeping `sha256` hashes stable and avoiding bidirectional Cloud Sync upload storms.
   - **Synology & export system-file exclusions:** Add `@eaDir/**`, `#recycle/**`, `SYNOPHOTO_*`, and `_exports/**` alongside `_quarantine/**` and `_photo-gc/**` in `DEFAULT_EXCLUDE_PATTERNS` across both Python (`src/photo_gc/config.py`) and Cloud Functions (`functions/scanner.js`).

2. **Preservation Lifecycle & Two-Stage `_to_purge` Workflow (Amending `ops_worker`):**
   - Extend `files/{driveFileId}.state` ([ADR-0005](0005-photo-file-version-firestore-model.md)) to:
     `present` | `quarantined` | `missing` | `excluded` | `trashed` | `purged`.
   - Classify logical Photos across six preservation states (aligned with `kreier/bilder` ADR 0003):
     - `preserved`: ≥1 `present` file in a `canonical` root.
     - `new` (`staging`): ≥1 `present` file in a `staging` root, 0 in `canonical`, and not matching a tombstone.
     - `quarantined`: 0 `present` canonical files, ≥1 active copy in `quarantineItems/{itemId}`.
     - `restorable`: missing from `canonical`, with a verified copy in `quarantine` or `staging`.
     - `deleted`: explicitly retired/purged with a recorded tombstone and 0 active canonical copies.
     - `missing`: unexpectedly absent with no quarantine/staging copy and no deletion tombstone.
   - **Safety workflow & Drive ownership compatibility (`move to _to_purge`):** Automatic or direct single-step permanent deletion from `canonical` or `staging` remains **prohibited**. Because personal Google Drive ("My Drive") restricts permanent `files.delete` calls on files owned by another Google account, `operations/{opId}` implements `promote` (`staging → canonical`), `quarantine` (`staging|canonical → _quarantine/YYYY-MM-DD`), `revert` (`quarantine → original parent`), `mark_deleted` (tombstone an already-missing file), and **`purge_quarantined`** (`_quarantine → tombstone + _quarantine/_to_purge/YYYY-MM-DD`):
     1. File must already be in `state == "quarantined"` and operation explicitly `status == "approved"` with a required `reasonCode` and pre-flight `sha256` check.
     2. The Firestore tombstone (`tombstones/{sha256}`) **commits before** `kreier.sync@gmail.com` ([ADR-0002](0002-google-drive-service-account-and-sync-account.md)) moves the file into `_quarantine/_to_purge/YYYY-MM-DD` via parent updates (`addParents` / `removeParents`, 0 extra Drive quota, `driveFileId` preserved).
     3. When the Drive owner empties `_quarantine/_to_purge/`, subsequent scans preserve `files/{driveFileId}.state == "purged"` (never regressing `purged` files to `missing`).

3. **Eternal Deletion Tombstone Ledger (`tombstones/{sha256}`) & Retained Thumbnails:**
   - Add a private allowlist-only Firestore collection `tombstones/{sha256}` (keyed by lowercase hex `sha256` for O(1) point reads and batched `getAll` lookups):
     - `sha256` (exact byte identity), optional `dhash` / `phash` (64-bit perceptual hashes), `thumbPath` (`thumbs/{sha256}.webp`), `sizeBytes`, `mimeType`, `ext`
     - `photoId` and `deletedDriveFileIds[]`
     - `origins[]`: historical locations (`{ driveFileId, scanRootId, rootRole, relPath, name, takenAt, firstSeenAt, lastSeenAt }`)
     - `deletedAt`, `deletedBy`, `reasonCode` (`exact_duplicate` | `near_duplicate` | `burst_reject` | `quality_reject` | `unwanted` | `corrupt`), `reasonNote`, and `operationId`
     - `reappearanceCount` and `lastReappearedAt`
   - **Retain tombstone thumbnails:** Content-addressed WebP thumbnails (`thumbs/{sha256}.webp` in private Cloud Storage) are intentionally **kept** when a file is purged so deletion records and future reappearance alerts remain visually inspectable by authorized users.
   - **Reappearance Guard:** When scanning `staging` or `canonical`, any discovered file whose `sha256` exists in `tombstones/{sha256}` is flagged `previouslyDeleted: true` with tombstone context (`deletedAt`, `reasonCode`, original `relPath`) and excluded from automatic `promote` recommendations until a human explicitly reviews it.

4. **Canonical-Scoped Public Statistics (`stats/library`):**
   - When a `canonical` root has indexed files, primary `stats/library` metrics (`totalPhotos`, `totalFiles`, `totalBytes`, `byYear`, `byCamera`, `byExtension`, `byMimeType`) aggregate **`canonical` `present` files**, preventing double-counting between `RAW` and `Curated` (falling back cleanly to `staging` counts before the first canonical promotion completes).
   - Safe numeric-only lifecycle counters (`canonicalFiles`, `stagingFiles`, `quarantinedFiles`, `purgedFiles`, `tombstoneCount`, `stackCount`, `exportableCount`) are added to `PUBLIC_STATS_ALLOWED_KEYS`, strictly preserving [ADR-0003](0003-public-stats-and-authenticated-workspace.md) (1 Firestore read per public visit; zero filenames, paths, hashes, or deletion notes exposed).

## Consequences

- **Single curated origin of truth:** `Curated` can be bootstrapped and refined cleanly in Google Drive now, while `raw/` (`raw/ds216` frozen) stays intact until deduplicated/promoted, and Synology DS216+II Cloud Sync attaches cleanly to `Curated` later.
- **Zero Drive permission friction:** Moving approved purges to `_quarantine/_to_purge/` works reliably with `kreier.sync@gmail.com` editor permissions on personal Drive while committing eternal Firestore tombstones immediately.
- **Visual auditability without re-import risk:** Kept ~25 KB WebP thumbnails + ~1 KB Firestore tombstones let authorized users verify *what*, *where*, *when*, and *why* a file was deleted whenever an old copy resurfaces.
