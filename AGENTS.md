# AGENTS.md

Instructions and architectural guardrails for AI coding agents working in `photo-gc`.

## Project Overview

`photo-gc` is a Firebase web application (`https://photo-gc.web.app`) for managing a 100k+ photo and picture collection stored in a dedicated Google Drive folder tree.

## Core Architectural Constraints

1. **Firebase Spark Plan Only**
   - Hosting, Authentication, and Firestore must operate strictly within Firebase **Spark (free) tier** limits:
     - Firestore: 1 GiB storage, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day.
     - **Do not** introduce Firebase Cloud Functions (Node.js 20+ / 2nd gen require the Blaze plan).
   - Heavy Drive indexing and batch sync run outside Firebase Functions (e.g., local CLI scripts, GitHub Actions workflows, or a Google Cloud free-tier worker) and write pre-aggregated stats + indexed metadata to Firestore.

2. **Google Drive Access Model**
   - **Service Account (Phase 1+)**: A dedicated Google Cloud Service Account is granted access to the root photo folder and its subfolders in Google Drive. Use it for read-only indexing, metadata extraction, and supported operations.
   - **Dedicated Sync Account (`kreier.sync@gmail.com`, Phase 2+)**: Personal Google Drive folders impose ownership and 0 GB quota limits on service accounts. Operations that service accounts cannot perform (e.g., creating new files, certain cross-folder moves, or ownership-restricted writes) will use OAuth2 credentials for `kreier.sync@gmail.com`.

3. **Public vs. Authenticated Surface**
   - **Unauthenticated (`photo-gc.web.app`)**: Shows only pre-aggregated library statistics (total count, storage size, year/folder breakdown, last sync timestamp) from `stats/library` (1 Firestore read per visit).
   - **Authenticated (Firebase Auth + email allowlist)**: Unlocks photo library browsing, filtering, categorization, tagging, and queuing/executing organize & move operations.
   - Never expose individual file IDs, filenames, paths, or thumbnails to unauthenticated users in `firestore.rules`.

4. **Security & Secrets**
   - Never commit service account JSON keys, OAuth `credentials.json`, `token.json`, `.env` files, or private catalog exports (`*.db`, `*.sqlite`, `catalog*.json`).
   - Keep `firestore.rules` strict: public read is allowed **only** on `stats/library`. Private metadata (including exact GPS coordinates and `syncState`) must stay strictly behind the authorized email allowlist.

## Repository Layout

- `docs/adr/` — Architecture Decision Records (MADR-lite format). Read these before making structural changes, and add a new ADR when introducing significant architectural decisions.
- `docs/` — Project documentation published to GitHub Pages via `.github/workflows/pages.yml`.
- `src/photo_gc/` — Deterministic Python Google Drive indexer & quota-aware Firestore writer.
- `tests/` — Synthetic unit tests (zero Drive/Firebase credentials required).
- `.github/workflows/` — CI/CD workflows (GitHub Pages deployment, future lint/test/sync workflows).
- `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json` — Firebase Spark configuration.
- `public/` — Static frontend deployed to `photo-gc.web.app`.

## Working Conventions

- **Read ADRs first**: Check `docs/adr/` before designing new features or changing data models.
- **Optimize for Firestore quotas**: Always prefer pre-aggregated summary documents (`stats/library`, `folders/{id}`) and paginated queries over full collection scans.
- **Keep docs in sync**: When changing architecture, public behavior, or setup steps, update `README.md` and `docs/` alongside the code.
