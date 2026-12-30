# ADR-0002: Google Drive Service Account and Dedicated Sync Account

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The photo library lives in a dedicated folder tree in a personal Google Drive account (100k+ files across nested subfolders). We need programmatic access to index photos, read metadata (EXIF, dimensions, timestamps, folder hierarchy), and eventually organize, move, and create files.

Google Drive imposes specific limitations on **Service Accounts** when interacting with personal ("My Drive") folders:
- A service account has **0 GB** of personal Drive storage quota and cannot create or own new files in a personal Google Drive.
- Certain move, rename, or cross-folder operations require user-level ownership or editor permissions that a service account cannot exercise in personal Drive.

## Decision

We adopt a **two-tier Google Drive access model**:

1. **Phase 1 — Google Cloud Service Account (`indexer@photo-gc.iam.gserviceaccount.com`):**
   - Share the dedicated Google Drive root photo folder (and its subfolders) with the service account's email address.
   - All indexing, scanning, and thumbnail generation keep the strictly read-only `drive.readonly` scope.
   - **Optional Edit Mode (`v1.2.1`):** If explicitly granted **Editor** access on the Drive folder AND deliberately activated via the UI switch (`syncState/drive_edit.enabled === true`), separate Cloud Functions (`renameDriveFolder`, `updateDriveReadme`) may use the `drive` scope to **rename existing folders** and **update the contents of existing `README.md` files** (owned by the user). New file creation remains impossible under a service account in personal My Drive (0 GB quota).

2. **Phase 2+ — Dedicated Sync Account (`kreier.sync@gmail.com`):**
   - For actions that the service account cannot perform (such as creating files, certain moves, or ownership-bound organization tasks), later versions will authenticate as the dedicated Google account `kreier.sync@gmail.com` via OAuth2 (refresh token stored securely outside the repository).
   - The dedicated folder tree will grant `kreier.sync@gmail.com` the required editor/organizer permissions.

## Consequences

- **Clean separation of concerns:** Read/index pipelines can run unattended with a scoped service account without risking user account credentials.
- **Clear upgrade path:** Write/move capabilities can be rolled out incrementally in Phase 2+ using `kreier.sync@gmail.com` without re-architecting the indexer or Firestore schema.
- **Strict secret hygiene:** Service account JSON keys and OAuth2 tokens for `kreier.sync@gmail.com` must never be committed to Git and must be excluded via `.gitignore`.
