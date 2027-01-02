# ADR-0011: Local SQLite Catalog Snapshot, Append-Only Transfer/Change Log & Perceptual Similarity Hashing

- **Status:** Accepted *(extends [ADR-0005](0005-photo-file-version-firestore-model.md), [ADR-0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md), [ADR-0008](0008-canonical-archive-quarantine-and-tombstone-ledger.md), and [ADR-0010](0010-event-folders-readme-frontmatter-and-visibility-tiers.md))*
- **Date:** 2027-01-02

## Context

`photo-gc` now indexes **187,022 files** (**108,776 unique SHA-256**, **2,906 folders**, **40,481 geotagged**, **62,971 WebP thumbnails**). Running cross-library analyses (exact duplicates, same-day filename collisions, stripped-GPS upgrades, and downscaled social-media remnants from WhatsApp / Viber) by refreshing 3–4 separate Firestore summary documents (`stats/zones`, `stats/imports`, `stats/coherence`, `duplicateGroups/`) is slow and read-heavy.

At the same time, the user wants to inspect and analyze the catalog directly from a local Docker container / Synology NAS alongside Firebase without exceeding Firestore's 1 MiB document limit or risking multi-writer `.sqlite` corruption.

## Decision

1. **Single-Writer SQLite Snapshot (`library/data/catalog.sqlite`) + Append-Only Event Logs:**
   - Do **not** store the `.sqlite` binary inside Firestore.
   - Distribute a read-only snapshot at `library/data/catalog.sqlite` on Google Drive (synced to Synology DS216+II / Docker). The Drive file is user-owned (`canEdit: true` for `indexer@photo-gc.iam.gserviceaccount.com`), so the service account can overwrite it safely without consuming SA personal quota.
   - **Never allow two writers** to mutate the same `.sqlite` file directly. Web/Cloud Function mutations write lightweight append-only documents to Firestore (`transferLogs/{transferId}`, `decisions`, `catalogEvents/{eventId}` — mirrored to `changes.jsonl` for local/Docker workflows).
   - **Clean snapshot export:** Builders use `PRAGMA journal_mode = WAL;` during local ingestion for speed, then switch to **`PRAGMA journal_mode = DELETE; PRAGMA optimize; VACUUM;`** before uploading `catalog.sqlite` to Google Drive / Cloud Sync so orphaned `-wal` / `-shm` sidecar files never corrupt sync.
   - Exclude `library/data/**`, `*.sqlite`, `*.sqlite3`, `*.sqlite-wal`, `*.sqlite-shm`, and `changes.jsonl` from photo indexing across both `functions/scanner.js` and `src/photo_gc/config.py`.

2. **Compact Binary-Hash Three-Entity + Audit Schema:**
   - Store `file_sha256` and `pixel_sha256` as raw **32-byte `BLOB`** (half the size of hex strings), use `INTEGER PRIMARY KEY` (`int32` varints), and map Google Drive's ID as a nullable uniquely indexed `gdrive_id TEXT`.
   - Core tables:
     - `meta` (`key`, `value`) — schema version, build timestamp, counts, last replayed event.
     - `folders` (`id`, `path`, `role`, `gdrive_id`)
     - `images` (`id`, `content_key`, `pixel_sha256`, `dhash`, `dhash_b0..b3`, `aspect_ratio`, `canonical_file_id`, `status`)
     - `files` (`id`, `image_id`, `folder_id`, `filename`, `ext`, `mime_type`, `size_bytes`, `width`, `height`, `taken_at`, `taken_at_source`, `camera`, `mtime`, `file_sha256`, `gdrive_id`, `has_gps`, `lat`, `lng`, `exif_count`, `exif_hash`, `role`, `status`, `first_seen`, `last_seen`)
     - `decisions` (`id`, `image_id`, `file_id`, `action`, `reason`, `decided_at`, `note`) — permanent audit trail surviving file purge.
     - `transfers` (`transfer_id`, `type`, `status`, `event_rel_path`, `event_folder_id`, `source`, `date_key`, `used_template`, `requested_count`, `moved_count`, `failed_count`, `started_at`, `updated_at`, `payload_json`)

3. **Canonical Copy Priority:**
   When multiple copies share the same exact hash or perceptual group:
   1. `has_gps = 1` beats `has_gps = 0` (validated on `2016-10-06`: 371/371 iCloud copies preserved GPS while DS216 copies stripped GPS).
   2. Higher `exif_count`.
   3. Larger pixel resolution (`width * height`) — protects originals over downscaled WhatsApp/Viber copies.
   4. Larger `size_bytes`.
   5. `role = 'library'` beats `role = 'raw'` only as a tie-breaker.

4. **Perceptual Similarity Hashing (`dhash` + 4×16-bit Band Indexes):**
   - Because JPEG re-encoding and WhatsApp/Viber downscaling change both `file_sha256` and `pixel_sha256`, compute a **64-bit horizontal difference hash (`dhash`)** directly from existing private WebP thumbnails (`thumbs/{sha256}.webp` in Cloud Storage — no full-res Drive downloads needed).
   - Store `dhash` (signed 64-bit `INTEGER`) alongside four indexed 16-bit band columns (`dhash_b0`, `dhash_b1`, `dhash_b2`, `dhash_b3`). By the pigeonhole principle, any two 64-bit hashes with Hamming distance ≤ 3 (and most pairs ≤ 6–8) share at least one identical 16-bit band, enabling sub-millisecond similarity queries across 108k+ unique images.
   - Classify candidate pairs using `dhash` distance + aspect ratio + `width×height` + `size_bytes` + `taken_at` + `has_gps` to flag `social_media_downscaled`, `reencoded_same_res`, and `near_duplicate` groups for quarantine/review.

5. **Persistent Transfer Logs (`transferLogs/{transferId}`):**
   - Every template import, partial import, and retry writes a private allowlist-only `transferLogs/{transferId}` record in Firestore with exact `movedFiles[]`, `failedFiles[]` (including Drive error message & folder permission diagnostics), and status (`completed` | `partial` | `failed`).
   - Failed imports (`movedCount == 0 && failedCount > 0`) must never be marked `executed` or hidden from the `Import` queue.

## Consequences

- **Estimated footprint:** ~187k files (~108.8k unique SHA-256) + indexes + `dhash` bands ≈ **35–55 MB** uncompressed (~15–22 MB compressed) — fast in RAM in Python, Docker, Node, or browser WASM (`sql.js`).
- **Fast WhatsApp/Viber & GPS-upgrade detection:** Existing 62,971 WebP thumbnails yield `dhash` values quickly with zero Drive egress.
- **Full transfer auditability & safe retry:** Users can inspect every moved/failed file, export JSON/CSV logs, and retry failed moves directly into existing event folders once permissions are fixed.
