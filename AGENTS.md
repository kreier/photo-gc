# AGENTS.md

Instructions and architectural guardrails for AI coding agents working in `photo-gc`.

## Project Overview

`photo-gc` is a Firebase web application (`https://photo-gc.web.app`) for managing a 100k+ photo and picture collection stored in a dedicated Google Drive folder tree.

## Core Architectural Constraints

1. **Firebase Blaze Plan with Spark-Style Quota Discipline**
   - `photo-gc` runs on the Firebase **Blaze (pay-as-you-go)** plan (see `docs/adr/0007-firebase-blaze-plan-and-thumbnail-pipeline.md`), enabling Cloud Functions (2nd gen) and Cloud Storage for Firebase.
   - Keep Spark-tier quota discipline to minimize cost: pre-aggregate `stats/library` (1 read per public visit), paginate authenticated queries (`limit(50)` + `startAfter`), lazily materialize `photos/{photoId}`, and configure GCP billing budget alerts.
   - Bulk historical Drive indexing and thumbnail backfills run outside Cloud Functions (via `src/photo_gc/` CLI scripts or future Cloud Run jobs) to avoid unnecessary cold starts; Cloud Functions handle incremental / on-demand thumbnail generation and authenticated server-side Drive access.

2. **Google Drive Access & Multi-Zone Canonical Model ([ADR-0002](docs/adr/0002-google-drive-service-account-and-sync-account.md), [ADR-0008](docs/adr/0008-canonical-archive-quarantine-and-tombstone-ledger.md))**
   - **Service Account (Phase 1+)**: Granted read-only access to the Drive photo roots for indexing, metadata extraction, and WebP thumbnail generation.
   - **Dedicated Sync Account (`kreier.sync@gmail.com`, Phase 2+)**: Used via OAuth2 for Drive folder moves (`promote`, `quarantine`, `revert`, and two-stage `purge_quarantined` into `_quarantine/_to_purge/`).
   - **Three Zones (`scanRoots/{rootId}.role`)**: `canonical` (Curated `/photo` folder synced with Synology DS216+II — byte-immutable originals, single origin of truth), `staging` (`RAW` intake folder with frozen `raw/ds216`), and `quarantine` (`_quarantine/`, outside NAS sync).
   - **Tombstone Memory**: Direct single-step deletion is forbidden. Approved two-stage purges commit `tombstones/{sha256}` (retaining `thumbs/{sha256}.webp`, original paths, timestamp, and reason) before moving files to `_quarantine/_to_purge/`.

3. **Burst Stacks & Selective Cloud Export ([ADR-0009](docs/adr/0009-burst-stacks-curation-and-cloud-photo-export.md))**
   - Keep `Photo` (`photoId`) strictly for a single exposure (e.g. RAW+JPEG pair); group multi-shot camera bursts under `stacks/{stackId}` (`Stack → Photo → File → FileVersion`) so all 8 burst frames stay archived in `canonical` while only the picked winner exports to iCloud Photos / Google Photos.
   - Keep the frontend in `public/js/` as **zero-build native ES modules** (`curation.js`, `catalog.js`, `lightbox.js`, `app.js`).

4. **Public vs. Authenticated Surface**
   - **Unauthenticated (`photo-gc.web.app`)**: Shows only pre-aggregated library statistics (total count, storage size, year/folder breakdown, last sync timestamp) from `stats/library` (1 Firestore read per visit).
   - **Authenticated (Firebase Auth + email allowlist)**: Unlocks photo library browsing, filtering, categorization, tagging, and queuing/executing organize & move operations.
   - Never expose individual file IDs, filenames, paths, or thumbnails to unauthenticated users in `firestore.rules`.

5. **Security & Secrets**
   - Never commit service account JSON keys, OAuth `credentials.json`, `token.json`, `.env` files, or private catalog exports (`*.db`, `*.sqlite`, `catalog*.json`).
   - Keep `firestore.rules` (and future `storage.rules` for `thumbs/{sha256}.webp`) strict: public read is allowed **only** on `stats/library`. Private metadata (including exact GPS coordinates, thumbnails, and `syncState`) must stay strictly behind the authorized email allowlist.

## Repository Layout

- `docs/adr/` — Architecture Decision Records (MADR-lite format). Read these before making structural changes, and add a new ADR when introducing significant architectural decisions.
- `docs/` — Project documentation published to GitHub Pages via `.github/workflows/pages.yml`.
- `CHANGELOG.md` — Keep a Changelog version history aligned with GitHub releases.
- `src/photo_gc/` — Deterministic Python Google Drive indexer (`counts`, `full`, `incremental`), `process-scans`, and safe `apply-ops` worker.
- `functions/` — Node.js 24 Cloud Functions (2nd gen, `us-west1`) with `sharp` thumbnail pipeline and `backfill_thumbs.js`.
- `tests/` — Synthetic unit tests (zero Drive/Firebase credentials required).
- `.github/workflows/` — CI/CD workflows (GitHub Pages deployment, manual Drive scan workflow `scan.yml`).
- `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`, `storage.rules` — Firebase Blaze configuration (Hosting, Firestore, Storage, Functions).
- `public/` — Static frontend deployed to `photo-gc.web.app`.

## Working Conventions

- **Read ADRs first**: Check `docs/adr/` before designing new features or changing data models.
- **Optimize for Firestore quotas**: Always prefer pre-aggregated summary documents (`stats/library`, `folders/{id}`) and paginated queries over full collection scans.
- **Keep docs in sync**: When changing architecture, public behavior, or setup steps, update `README.md` and `docs/` alongside the code.
