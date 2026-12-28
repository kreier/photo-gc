# ADR-0009: Burst Stacks, Curation Picks, and Selective Export to iCloud & Google Photos

- **Status:** Accepted *(extends [ADR-0005](0005-photo-file-version-firestore-model.md), [ADR-0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md), and [ADR-0008](0008-canonical-archive-quarantine-and-tombstone-ledger.md))*
- **Date:** 2026-12-27

## Context

Within the curated canonical archive ([ADR-0008](0008-canonical-archive-quarantine-and-tombstone-ledger.md) — Curated Google Drive synced with Synology DS216+II `/photo`), long-term archival completeness differs from day-to-day mobile viewing and sharing:
- **Canonical Archive (Curated Drive + DS216+II):** Keeps complete photographic series for historical value — for example, all 8 frames of a rapid burst ("boost") shot, archival scans, or camera RAW+JPEG pairs.
- **Downstream Cloud Libraries (iCloud Photos & Google Photos):** Should receive only a **curated export subset** controlled by picks, ratings, and tags (e.g., exporting only the **1 best shot** out of an 8-photo burst), keeping mobile timelines clutter-free and conserving iCloud / Google Account storage quotas.

In [ADR-0005](0005-photo-file-version-firestore-model.md), a logical `Photo` (`photoId`) groups physical `File`s of the **same single exposure** (exact SHA-256 duplicates, RAW+JPEG companions, alternate encodings). Merging an 8-frame burst into a single `photoId` would conflate 8 distinct exposures with different timestamps, ratings, and expressions.

External cloud photo platforms also impose strict boundaries:
- **Apple iCloud Photos** offers no public server-side REST API for personal library sync; programmatic import requires Apple PhotoKit on macOS (`macOS Bilder Bridge` pattern from `kreier/bilder`) or a watched folder.
- **Google Photos Library API** (post-2025 scope policy) restricts OAuth clients (`photoslibrary.appendonly`, `photoslibrary.edit.appcreateddata`) to uploading media and managing app-created albums/items, and does not support service accounts.

Finally, the `photo-gc.web.app` frontend must incorporate `kreier/bilder`-inspired visual gallery, lightbox rating/pick, burst filmstrip, and side-by-side review capabilities while remaining **zero-build native ES modules** under `public/js/`.

## Decision

1. **Four-Tier Identity Hierarchy (`Stack → Photo → File → FileVersion`):**
   - Preserve [ADR-0005](0005-photo-file-version-firestore-model.md) invariants: `Photo` (`photoId`) remains a single logical exposure, and `File` (`driveFileId`) remains a physical Drive file.
   - Add a private allowlist-only collection `stacks/{stackId}` above `Photo`:
     ```text
     Stack (Burst / Series) 1 ──< Photo (Exposure) 1 ──< File (RAW / JPEG) 1 ──< FileVersion
     ```
   - Each `stacks/{stackId}` document stores:
     - `stackId`, `type` (`"burst"` | `"visual_similarity"` | `"manual"`), `label`
     - `primaryPhotoId` (default hero/cover & export winner)
     - `memberPhotoIds[]` and `memberFileIds[]` (ordered chronologically)
     - `capturedStartAt`, `capturedEndAt`, `cameraModel`, `evidence` (time window, EXIF `BurstUUID`, or `dhash`/`phash` distance)
   - Automated burst detection and visual similarity clustering follow `kreier/bilder` (`ADR 0005`): detections create reviewable `proposals/{proposalId}` (with `dedupeKey` dismissal memory) or user-editable stacks; human curation always controls the final `primaryPhotoId` and picks.

2. **Non-Destructive Curation Attributes (Denormalized for Quota-Safe Queries):**
   - Store curation state in Firestore (never mutating original Drive/NAS files), mirrored directly on `files/{driveFileId}` (and `photos/{photoId}` when lazily materialized) so paginated `limit(50)` Firestore queries require zero N+1 joins:
     - `pickStatus`: `"pick"` | `"neutral"` | `"reject"`
     - `rating`: integer `0..5` (reversible 5-star rating, `0` = unrated)
     - `stackId`: `string | null` and `isStackPrimary`: `boolean`
     - `exportTargets`: `string[]` (optional per-target overrides such as `"icloud"`, `"gphotos"`) alongside `tags[]` and `categories[]`.

3. **Default Declarative Export Rule & Best-File Resolution:**
   - Target rules in `exportProfiles/{profileId}` (`icloud`, `google-photos`) evaluate canonical photos using the ratified default rule:
     1. **Source & Reject gate:** File/Photo belongs to a `canonical` root (`state == "present"`) and `pickStatus != "reject"`.
     2. **Burst / Stack collapse:** If `stackId != null`, include **only** frames where `pickStatus == "pick"` or (when no explicit picks are flagged in that stack) `isStackPrimary == true`. All 8 burst frames remain archived in `canonical` (Curated Drive + DS216+II), while only the best frame exports.
     3. **Quality / Label gate:** Photo matches `pickStatus == "pick"` **OR** `rating >= 3` **OR** `tags` / `exportTargets` intersects `["export", "icloud", "gphotos"]` (customizable per profile).
   - **Representation resolution for multi-file `Photo`s:** When a qualifying logical `Photo` has multiple physical `File`s (e.g., `.CR3`/`.NEF` + `.JPG`), the exporter selects one consumer-friendly delivery file (`approved edited derivative > high-res JPEG/HEIC > rendered JPEG from RAW`).

4. **Hub-and-Spoke Export Manifests, Delivery Workers & Zero-Build ES Module UI:**
   - **One-way master authority:** `Curated Drive ↔ DS216+II` is the master hub; iCloud Photos and Google Photos are downstream spokes.
   - Track sync deltas in private `exportItems/{profileId}_{photoId}` (`profileId`, `photoId`, `selectedDriveFileId`, `sha256`, `desiredState`, `syncStatus`, `externalAssetId`, `lastSyncedAt`).
   - **Phased delivery adapters:**
     1. **Export Manifest & Staged Export Folder (`_exports/{profileId}/`):** Generates deterministic JSON manifests and staged export trees immediately usable on macOS / DS216+II.
     2. **Google Photos OAuth2 Worker & macOS PhotoKit Bridge:** Out-of-band sync workers recording Google Photos `mediaItemId` (`photoslibrary.appendonly` / managed albums) and Apple PhotoKit `localIdentifier` (`Bilder Bridge`).
   - **Zero-build ES Module Frontend (`public/js/`):** Implement `kreier/bilder`-inspired visual curation UX (Visual `4:3` Grid + Table toggle, keyboard Lightbox with `1–5★` ratings, `P`/`X` pick/reject flags, burst stack filmstrip, side-by-side duplicate keep/quarantine swap, Light/Dark theme toggle, and portable Curation + Tombstone JSON export/import) using native browser ES modules with zero bundler build step.

## Consequences

- **Archive all 8 burst frames, export only the best 1:** Full series stay preserved on DS216+II and Curated Drive while iCloud Photos and Google Photos receive only curated winners.
- **Zero build-pipeline complexity:** Native ES modules under `public/js/` deploy directly to Firebase Hosting (`firebase deploy --only hosting`) with no Node build step required.
- **Quota-safe & disaster-recoverable:** Single-collection paginated queries keep Firestore reads minimal, and JSON curation/tombstone exports allow full recovery matched by `sha256`.
