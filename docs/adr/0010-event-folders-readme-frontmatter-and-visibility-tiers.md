# ADR-0010: Event Folder Naming, README.md Frontmatter, catalog.json & Visibility Tiers

- **Status:** Accepted (Phase 1 curation UI implemented; Phase 2 Drive writes & public/shared serving pending)
- **Date:** 2026-12-30

## Context

`library/` stores historical events organized by year (`library/YYYY/...`) using legacy folder names such as `MMDD_EventSlug`, `MMDD_Event_Slug-with_Details`, `MMDD_Place_MMDD`, `MMDD_Place_DD`, month-only `MM_event`, and year-wide `1232_`/`1233_`/`1234_` sorting prefixes. None of the event folders currently carry descriptive metadata files, and `photo-gc.web.app` needs a clear path toward:

1. Standardized, chronological event folder names.
2. Human-readable and machine-parseable `README.md` metadata per event folder.
3. A fast, portable `data/catalog.json` index.
4. Three access tiers: `public` (no login), `shared` (allowlisted Gmail accounts), and `private` (owner only).

## Decision

1. **Standardized Event Folder Schema**
   - Single-day event: `library/YYYY/YYYY-MM-DD_event-slug`
   - Generic year-bucket collection (sorts to beginning of year, replacing `123x_`): `library/YYYY/YYYY-00-00_event-slug`
   - Multi-day event: `library/YYYY/YYYY-MM-DD_to_MM-DD_event-slug`
   - Subfolders inside multi-day events: `library/YYYY/<event>/YYYY-MM-DD_event-slug` (full year prefix for self-describing consistency, instead of `DD_` or `MM-DD_`)
   - Slugs are lowercase ASCII kebab-case (`[a-z0-9-]`), transliterating German umlauts (`ä→ae`, `ö→oe`, `ü→ue`, `ß→ss`) and Vietnamese/Latin diacritics (`đ→d`, NFD marks stripped).

2. **Per-Event `README.md` Frontmatter**
   Each event folder holds a `README.md` with YAML frontmatter:
   ```yaml
   ---
   id: YYYY-MM-DD_event-slug
   title: "Event Title"
   date_start: YYYY-MM-DD
   date_end: YYYY-MM-DD
   location: ""
   people: []
   tags: []
   cover: ""
   visibility: private # private | shared | public
   ---
   ```

3. **Two-Stage Curation & Write Safety**
   - The **Events** tab in `photo-gc.web.app` computes live folder statistics from `folders/`, parses legacy names, drafts `README.md` metadata into Firestore `events/{folderId}` (allowlist-only), exports `data/catalog.json`, and queues approval-gated `rename` operations (`targetType: "folder"`) into `operations/`.
   - **Deliberate Service Account Edit Mode (`v1.2.1`)**: A server-enforced toggle (`syncState/drive_edit.enabled`, **OFF** by default) lets the user deliberately enable `renameDriveFolder` and `updateDriveReadme` Cloud Functions using `indexer@photo-gc.iam.gserviceaccount.com` (requires **Editor** role on Drive). This can rename existing folders and overwrite *existing* `README.md` files, but cannot create new files in personal My Drive.
   - Creating new files (`README.md`, `data/catalog.json`) requires either a Google Apps Script / local sync one-time seed, a Workspace Shared Drive, or `kreier.sync@gmail.com` OAuth2 (`src/photo_gc/oauth_drive.py` + `photo-gc apply-ops`) per [ADR-0002](0002-google-drive-service-account-and-sync-account.md).

4. **Three Visibility Tiers (Future Serving Gate)**
   - Every event draft defaults to `visibility: private`.
   - `firestore.rules` and `storage.rules` remain strictly allowlist-only until dedicated public/shared projection rules and allowlist management (`shared` Gmail list vs. owner-only admin list) are implemented and verified so private files, paths, and GPS coordinates never leak.

## Consequences

- Historical naming cleanup can be staged safely in the UI right away without risking bulk unintended Drive mutations.
- Transliterated folder slugs stay filesystem/URL/Synology-safe while event titles preserve full Unicode diacritics.
- `src/photo_gc/ops_worker.py` treats `targetType: "folder"` renames cleanly (skipping SHA-256 verification and updating `folders/{folderId}` rather than `files/{folderId}`).
- Follow-up work: bootstrap OAuth2 (`credentials.json`/`token.json`) for `kreier.sync@gmail.com`, add Drive text-file create/update (`README.md` + `data/catalog.json`) to `OAuthDriveClient`, recognize `README.md` cleanly in Drive scanners, and implement `public`/`shared` projection serving rules.
