# Changelog

All notable changes to `photo-gc` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.6.0] - 2027-01-02

### Added
- **ADR-0011: Local SQLite Catalog Snapshot & Perceptual Similarity Hashing** (`docs/adr/0011-sqlite-catalog-snapshot-and-similarity-hashing.md`, `src/photo_gc/sqlite_catalog.py`, `scripts/build_catalog_sqlite.py`, `functions/compute_dhash.js`, `tests/test_sqlite_catalog.py`):
  - Single-writer read-only `library/data/catalog.sqlite` snapshot (32-byte binary `BLOB` hashes, `int32` primary keys, nullable unique `gdrive_id`, `folders` / `images` / `files` / `decisions` / `transfers` / `meta` tables) finalized with `PRAGMA journal_mode = DELETE; VACUUM;` for safe Drive / Synology Cloud Sync.
  - Added 64-bit horizontal difference hash (`dhash`) generator (`functions/compute_dhash.js`) reading existing `thumbs/{sha256}.webp` objects from Cloud Storage (zero Drive downloads) + 4×16-bit indexed band buckets (`dhash_b0..b3`) for sub-millisecond similarity queries catching WhatsApp/Viber downscaled copies and GPS-stripped JPEG re-encodes.
  - Excluded `library/data/**`, `*.sqlite`, `*.sqlite3`, `*.sqlite-wal`, `*.sqlite-shm`, and `changes.jsonl` from Drive indexing in both `functions/scanner.js` and `src/photo_gc/config.py`.
  - Added `getSqliteCatalogStatus` callable and **`library/data/catalog.sqlite`** panel under **System → Backup & Export**.
- **Persistent Transfer Logs, Permission Diagnostics & Retry UI** (`functions/index.js`, `firestore.rules`, `public/js/catalog.js`, `public/js/curation.js`, `public/js/app.js`):
  - Added allowlist-only `transferLogs/{transferId}` (and `catalogEvents/{eventId}`) in `firestore.rules`.
  - Updated `consumeTemplateAndImport` and `moveFilesToEventFolder` to persist moved/failed file lists with exact Drive error messages, detect read-only `raw/` permissions (`capabilities.canMoveItemWithinDrive === false`), and never mark 0-move failures as `executed`.
  - Added `reconcileEmptyTemplateImports` callable to recover previously created empty template folders (`event-001`..`event-010`) into `transferLogs/` with their waiting `raw/` files for 1-click Retry.
  - Added **Import → Transfer Log** sub-tab with expandable moved/failed tables, **JSON/CSV Log** downloads (`transferLogToCsv`), **Reconcile Empty Imports**, and chunked **Retry Failed (N)** with live progress bar.
- Bumped frontend version and PWA shell cache to `v1.6.0` (`photo-gc-shell-v48`).

## [1.5.14] - 2027-01-01

### Added
- **Same-Day Event Collision & Partial Import Dialog** (`public/js/curation.js`, `public/js/catalog.js`, `public/js/app.js`):
  - Added `findSameDayLibraryEvents` and `classifyImportCollisions` to detect existing `library/` events on the same date and compare incoming RAW files by exact SHA-256, filename/stem (catching `.HEIC` vs `.JPG` pairs and case differences), resolution, file size, and **GPS preservation**.
  - Added early **`⚠ exists: <folder>`** badges and **`Compare`** action buttons directly in the **Import** tab table, plus an inline collision alert in **Import Studio**.
  - Added dedicated **Same-Day Collision & Partial Import** modal with 4 summary cards (`Truly New`, `RAW Upgrades`, `Keep Lib / Review`, `Exact SHA-256`), side-by-side comparison table, selective checkboxes, **Partial Import Selected → Existing Folder** (moves straight into the existing event with **0 template slots consumed** and live chunked progress), and **Mark Day Done (Skip)**.
  - Root-cause finding verified on `2016-10-06` (`library/2016/2016-10-06_angkor-wat` vs `raw/iCloud`): all 371 larger iCloud copies share the same `3264×2448` resolution and `Apple iPhone 5s` camera as DS216 copies, but DS216 copies had **GPS EXIF stripped** (371/371 iCloud-only GPS) and ~18–22% smaller JPEG compression.
- **Chunked Live Transfer Progress & Executed Import Tracking** (`functions/index.js`, `public/js/catalog.js`, `public/js/app.js`):
  - Added `moveFilesToEventFolder` callable (up to 100 files per chunk) and updated **Import Studio** to move files in chunks of 30 with a live progress bar (up to 1,500 files per event).
  - Updated `consumeTemplateAndImport` to read `slotBefore.data.parents` explicitly before `removeParents`.
  - Added `fetchExecutedImportKeys()` and next-slot display (`next: event-002`) so completed imports immediately advance to the next unimported day across reloads.
- Bumped frontend version and PWA shell cache to `v1.5.14` (`photo-gc-shell-v47`).

## [1.5.13] - 2027-01-01

### Added
- **Template Pool Import Execution — Option B** (`scripts/google_apps_script_templates.js`, `functions/index.js`, `functions/scanner.js`, `src/photo_gc/config.py`, `public/js/catalog.js`, `public/js/app.js`):
  - Added `scripts/google_apps_script_templates.js` (`createTemplateBatch` / `checkTemplatePool`) to generate 100 user-owned `event-001` .. `event-100` folders with template `README.md` files inside `library/_template/` (reuses `_templates/` if present; re-run anytime to add 100 more).
  - Excluded `_template/**`, `_templates/**`, `library/_template/**`, and `library/_templates/**` in `DEFAULT_EXCLUDE_PATTERNS` across both Node and Python scanners so unused slots never pollute library stats.
  - Added `getTemplatePoolStatus` (read-only) and `consumeTemplateAndImport` (requires Drive Edit Mode ON) Cloud Functions: moves & renames 1 slot into `library/YYYY/YYYY-MM-DD_event-slug` (creating `library/YYYY` if missing), overwrites its user-owned `README.md`, moves up to 500 matching RAW files inside (0 extra quota), and updates Firestore `folders/`, `events/`, `files/`, and `scanEvents/`.
  - Added **Check Pool** & **Apps Script (100 slots)** controls on the **Import** tab, plus live **Import Now (Use 1 Template)** in **Import Studio**.
- **Browser Back / Forward History Routing** (`public/js/curation.js`, `public/js/app.js`):
  - Added hash-based `history.pushState` / `popstate` routing (`buildRouteHash`, `parseRouteHash`) covering top-level tabs, `Review` and `System` sub-tabs, `Library` year/folder filters, and closing open Lightbox / Inspector overlays before navigating away from `photo-gc.web.app`.
  - Preserved backwards compatibility for `#/review/import` redirecting to `#/import`.
- **Top-level `Import` tab with combined `All RAW sources` & `EXIF dates only` filter** (`public/index.html`, `public/js/app.js`, `public/js/curation.js`):
  - Promoted **Import** from a `Review` sub-tab to a dedicated top-level tab right after **Events**.
  - Added `mergeImportSourcePiles` (**All RAW sources** merged view, excluding frozen `ds216` baseline) sorted by largest unimported day first.
  - Added `exif_only` (**EXIF dates only**) filter option in the Date Source selector.
- **Multi-day Event Subfolder `README.md` Audit & Fix** (`functions/index.js`, `public/js/curation.js`, `public/js/app.js`):
  - Extended `syncEventReadmesFromDrive` to detect, parse, and sync `README.md` files on depth-4 nested event subfolders (`library/YYYY/<event>/<day-subfolder>`).
  - Extended `classifyEventSubfolders` with `readmeStatus` (`ready` / `draft` / `missing`), geo/frontmatter fields, and `multiDayParentsMissingSubReadme` count.
  - Added **Multi-day Subfolder READMEs** chip + **Fix Missing Subfolder READMEs** batch editor, per-row **Curate** & **README.md** template download (`## Story` section + parent location/GPS inheritance), and **Export README Bundle** JSON download.

### Fixed
- **16:9 Import Studio: Side-by-Side Photos + Map, Sliders, Progressive Loading & Real GPS Counts** (`public/js/catalog.js`, `public/js/app.js`, `public/css/styles.css`):
  - Replaced `fetchImportPilePreview`'s capped `maxPreview: 8` / `maxGps: 15` / `maxScan: 1200` scan with `fetchImportPileAll`, using the existing `(year, takenAt)` composite index range query to load **all** photos and **all** GPS pins for the day progressively (with a `Pause / Resume thumbs` control).
  - Upgraded **Import Studio** to a 16:9 3-column layout (**Metadata | Photos Grid | Map**) with persisted **Images / Map split slider** (`25%–75%`) and **Thumbnail size slider** (`76–260px`), clean tile placeholders (`ext` + filename + `📍`), auto-generating WebP thumbnails (3 concurrent, cancellable via `shouldStop`), and exact GPS count badges (e.g. `287 / 400 GPS (72%) · spread`).
  - Added clustering (`L.markerClusterGroup`) when >150 GPS points are plotted on the map.
- **Geotag Studio & Import Studio Lightbox click + auto-thumbs + GPS count** (`public/js/app.js`, `public/js/catalog.js`):
  - Fixed bug where clicking preview thumbnails called `lightbox.open(previewFiles, index)` instead of `lightbox.open(previewFiles, driveFileId)`.
  - Enabled `autoGenerate: true` with SHA-256 deduplication in **Geotag Studio** and **Import Studio**.
  - Removed the `.slice(0, 5)` cap in `fetchFolderPreviewAndGps` and paginated up to 500 files so Geotag Studio shows accurate `X / Y with GPS (%)` counts and all GPS pins.
- **Missing WebP previews in Review → Duplicates** (`functions/scanner.js`, `public/js/curation.js`, `public/js/app.js`):
  - Propagated ready `thumbPath`/`thumbStatus` (and `mimeType`) across all copies sharing a SHA-256 in `computeDuplicateGroups`.
  - Added `resolveDuplicateCopyThumbPath` fallback to `thumbs/{sha256}.webp` across every copy card in a duplicate group.
  - Upgraded `hydrateThumbPlaceholders` to deduplicate on-demand thumbnail generation by `data-thumb-sha` so a 10-copy duplicate group triggers `getOrCreateThumbnail` at most once and populates all 10 cards.
- Bumped frontend version and PWA shell cache to `v1.5.13` (`photo-gc-shell-v46`).

## [1.5.12] - 2026-12-30

### Changed
- **Compact 3-up frameless Event Heatmap (`2025, 2026, 2027` on top row)** (`public/js/app.js`, `public/css/styles.css`):
  - Shrunk heatmap cells (`10px + 2px` → `8px + 1px`, ~477px wide per year) and removed inner card borders/rectangles so **3 years sit side-by-side** cleanly on desktop.
  - Ordered rows newest-triad first left-to-right: **`2025, 2026, 2027`**, then `2022, 2023, 2024`, …, down to `2004, 2005, 2006`.
- **Wider viewport & 4-column `By Camera` chart** (`public/css/styles.css`, `public/js/app.js`):
  - Raised desktop `max-width` to `min(2280px, 98vw)` and added `.bar-list.cols-4` (`4` → `3` → `2` → `1` responsive) for **By Camera**.
- **Cleaner `Year Collections` label in Events** (`public/js/app.js`):
  - Removed `YYYY-00-00 / 123x` from the KPI sub-line (now `Excluded from event count`).
- Bumped frontend version and PWA shell cache to `v1.5.12` (`photo-gc-shell-v45`).

## [1.5.11] - 2026-12-30

### Added
- **GitHub-style Event Heatmap (2004–2027) under Stats → By Year** (`public/js/curation.js`, `public/js/app.js`, `public/css/styles.css`):
  - Renders **2 years side-by-side per row** on desktop (`buildEventHeatmapYearData`, zero extra Firestore reads).
  - Added **`Single color` / `Single vs Period`** color mode switch (GitHub green vs sky-blue single-day / amber multi-day / violet overlap).
  - Added **`Binary` / `Pictures`** scale switch (event presence highlight vs log-scaled picture count per day).
  - Clicking any active day square jumps directly to that event folder in **Library**.

### Fixed
- **Geotag & Import Studio modal width capped at `820px`** (`public/css/styles.css`):
  - Fixed CSS cascade override where base `.ev-modal` (declared later in the stylesheet) overrode `.geo-studio-modal`. Added `.ev-modal.geo-studio-modal` at higher specificity at the bottom of `styles.css` (`min(1760px, 98vw)`).
- Bumped frontend version and PWA shell cache to `v1.5.11` (`photo-gc-shell-v44`).

## [1.5.10] - 2026-12-30

### Added
- **DMS coordinates & short Google Maps link support** (`public/js/curation.js`, `public/js/catalog.js`, `functions/index.js`, `public/js/app.js`):
  - Added DMS parsing in `parseGoogleMapsInput` (e.g. `10°45'37.8"N 106°41'23.1"E`, smart quotes, lowercase `n/s/e/w`, and degrees+decimal minutes).
  - Added authenticated `resolveMapUrl` Cloud Function (restricted strictly to `maps.app.goo.gl` and `goo.gl`) to expand short Google Maps share links before extracting pin coordinates.
- **Wider Geotag Studio with 10 previews & text editing** (`public/js/app.js`, `public/js/catalog.js`, `public/css/styles.css`):
  - Expanded modal width to `min(1760px, 98vw)`, left panel to `440px`, and map height to `min(72vh, 680px)`.
  - Increased folder preview strip to **up to 10 photos** (`5×2` grid).
  - Added inline **Event Title** and **Markdown Notes** editors (synced into draft and existing `README.md`).
- Bumped frontend version and PWA shell cache to `v1.5.10` (`photo-gc-shell-v43`).

## [1.5.9] - 2026-12-30

### Added
- **Full-screen `Import Studio` Modal (`Review → Import from RAW`)** (`public/js/app.js`, `public/js/catalog.js`, `public/js/curation.js`):
  - Replaced the plain folder jump on **Open** and added **`Review & Import (N)`** to open a 2-column Studio modal with up to **8 preview photos** (`fetchImportPilePreview` with Lightbox zoom), an interactive **dark-mode Leaflet map** plotting pile GPS pins + **`Use centroid`**, **Nominatim place search**, Google Maps URL paste, **Skip videos**, **Copy vs Move** option, live **`README.md` preview**, and **Save Import Plan → Next** (saved to `events/import_<source>_<date>`).
  - **Auto reverse-geocoding:** Automatically resolves the pile's GPS centroid into a readable location and updates the proposed canonical folder name (e.g. `2018-02-21_singapore`).
- **`Activate File Creation` toggle (`syncState/file_create`)** (`public/js/catalog.js`, `public/js/app.js`):
  - Mirrors **Drive Edit Mode** in **Events**: **OFF** by default (planning only), explicit confirmation prompt before activating, server-persisted in `syncState/file_create.enabled` ready for Stage 2 owner OAuth2 / Apps Script execution.
- **No more `_import` fallback names** (`public/js/curation.js`):
  - Updated `suggestImportFolderName` to ignore generic source names (`raw`, `icloud`, `s24`, `scloud`, `ds216`, `import`) and fall back to location / clean hint / clue / `event`.
- Bumped frontend version and PWA shell cache to `v1.5.9` (`photo-gc-shell-v42`).

## [1.5.8] - 2026-12-30

### Added
- **Smart Import Helper: EXIF vs upload-date fallback separation & filename clue analyzer** (`functions/scanner.js`, `public/js/curation.js`, `public/js/app.js`):
  - Upgraded `computeImportPiles` (`stats/imports`, `schemaVersion: 2`) to extract capture dates from **filenames** (`IMG_YYYYMMDD`, `PXL_YYYYMMDD`, `YYYY-MM-DD`, etc.) when EXIF is missing, and separate genuine **EXIF / filename-dated** piles from **upload-date fallback** dumps (so e.g. `13,712` JPGs stamped with export day `2026-12-26` never crowd out real dated events).
  - Added recurring **filename clue extraction** (`whatsapp`, `screenshot`, `drone`, `panorama`, top recurring tokens), per-pile **extension counts** (`extCounts`), and video counts.
  - Added **Date source filter** (**`EXIF & filename dates only`** default | `All` | `Upload-date fallback only`) and **File type filter** (`All types` | `HEIC / DNG / RAW` | `JPG only` | `Exclude video-only piles`) plus clue/extension badges in **Review → Import from RAW**.
  - Updated `suggestImportFolderName` to fall back to detected filename clues when no subfolder hint exists.
- Bumped frontend version and PWA shell cache to `v1.5.8` (`photo-gc-shell-v41`).

## [1.5.7] - 2026-12-30

### Fixed
- **Dark-mode world map & readable map popups** (`public/css/styles.css`):
  - Defined missing `--surface-2` theme variable in both dark (`#1c2940`) and light (`#f1f5f9`) palettes (fixing `map-year-chip`, `region-photo-chip`, `lib-year-card`, `geo-search-item`, and `scale-toggle`).
  - Styled `.leaflet-popup-content-wrapper`, `.leaflet-popup-tip`, `.leaflet-popup-close-button`, and `.map-popup` using theme variables so hover/click bubbles and year breakdowns stay crisp in both dark and light mode.
  - Added automatic live dark-mode tile styling on `.locations-map`, `.geo-studio-map`, and `.rm-map-box` when in dark mode (`:root:not([data-theme="light"])`).
- Bumped frontend version and PWA shell cache to `v1.5.7` (`photo-gc-shell-v40`).

## [1.5.6] - 2026-12-30

### Added
- **Large Geotag Studio modal (`Geotagged (Location / Geo) → Fix (N)`)** (`public/js/curation.js`, `public/js/app.js`, `public/css/styles.css`):
  - Full-width 2-column modal with a large interactive Leaflet map (`min(68vh, 620px)`), clickable photo GPS markers, **`Use centroid`**, and folder preview strip.
  - Added `parseGoogleMapsInput` accepting plain coordinates, Google Maps `!3d…!4d…` pin URLs, `@lat,lng` URLs, `?q=` / `ll=` URLs, and OpenStreetMap URLs with auto reverse-geocoding.
  - Added built-in **OpenStreetMap Nominatim place search** with clickable results dropdown to jump the map and fill `location` & `geo`.
- **Archive Coherence Check Suite (checks 1–6)** (`functions/scanner.js`, `functions/index.js`, `firestore.rules`, `public/js/catalog.js`, `public/js/app.js`):
  - Added `computeArchiveCoherenceReport` persisted to 1-read `stats/coherence` during `analyzeLibraryCuration` (zero Drive calls), checking **broken `cover:` references**, **EXIF `takenAt` year vs folder `library/YYYY/` mismatches**, **missing EXIF dates** (with `createdTime` / `modifiedTime` context), **missing WebP thumbnails**, and **`rootRole` integrity**.
  - Added collapsible **Archive Coherence Checks (1–6)** table right inside **Events** with one-click shortcuts to each check/fix.
- Bumped frontend version and PWA shell cache to `v1.5.6` (`photo-gc-shell-v39`).

## [1.5.5] - 2026-12-30

### Changed
- **De-duplicated Events `Fix` buttons & added coherence summary strip** (`public/js/app.js`):
  - Removed the redundant greyed-out `Fix Non-Canonical (N)` and `Review Auto-Transfer (N)` toolbar buttons; each progress card now owns a single **`Fix (N)`** action (**Folder Standardization**, **README.md Coverage**).
  - Added a live coherence chip bar displaying **Subfolders (`YYYY`)**, **Year mismatch**, **ID mismatch**, and **Empty years** (with one-click jump to fixable subfolders).
- **Enhanced subfolder schema checker for Year Collections** (`public/js/curation.js`):
  - Added `YYYYMMDD_Title` auto-conversion (e.g. `20040104_EvgeniOnegin` → `2004-01-04_evgeni-onegin`) and `YYYY-MM_Title` manual detection (`2012-02_Schnee`).
  - Scoped `classifyEventSubfolders` strictly to `library/YYYY/<event>/<sub>` (excluding `library/_collections/` from the year-subfolder audit and tracking `yearCollectionSubCount`, `eventSubCount`, and `collectionSubCount`).
- Bumped frontend version and PWA shell cache to `v1.5.5` (`photo-gc-shell-v38`).

## [1.5.4] - 2026-12-30

### Added
- **In-UI `Fix (N)` buttons for non-canonical folders & missing READMEs** (`public/js/app.js`):
  - Added **`Fix (N)`** right on the **Folder Standardization** progress card and **`Fix Non-Canonical (N)`** in the **Events** toolbar, opening the **Review & Rename Studio** on **all** non-canonical folders (including `123x_`, `MM_`, and `manual` folders — not just `autoTransferable`).
  - Added **`Fix (N)`** on the **README.md Coverage** progress card to open the **Event Curate** modal directly on folders missing `README.md`.
  - Added a one-click **`Set YYYY-00-00`** button inside the **Review & Rename Studio** so generic/year-collection folders convert cleanly in one click.
- Bumped frontend version and PWA shell cache to `v1.5.4` (`photo-gc-shell-v37`).

## [1.5.3] - 2026-12-30

### Fixed
- **Events coverage denominator bug (`666 / 654`)** (`public/js/app.js`):
  - Switched **Folder Standardization**, **README.md Coverage**, **Geotagged**, and **People Tagged** progress bars and summary badges to divide by `summary.totalFolders` (all `library/YYYY/*` folders including **Year Collections**) so percentages never exceed `100%`.
  - Made the **Folder Standardization** and **README.md Coverage** progress counters clickable quick filters (`needs_rename`, `readme_missing`) to jump directly to remaining folders.
- **Library overview unique photo counts** (`public/js/app.js`):
  - Updated the Library overview KPI pill to show **unique SHA-256 photos** (`71,737` imported in Library, with physical file count underneath) plus a **`Total Unique (All)`** pill (`108,776` across Library & Sources, showing `not yet imported`).
- **Duplicates filter & Places year hint** (`public/js/app.js`):
  - Added a relation filter dropdown (`Library Duplicates` default | `Sources Duplicates` | `Imported Copies` | `All Groups`) in **Review → Duplicates** with a clear banner prompting **Analyze Overlap & Duplicates** (zero Drive calls) when viewing pre-`v1.5.2` duplicate groups.
  - Updated the **Places** missing-years badge to clarify that **no Drive `Scan Metadata` is required** — only **Analyze Overlap**.

### Changed
- **Wider desktop UI (`+240px`)** (`public/css/styles.css`):
  - Increased `.header-inner` and `main` `max-width` from `1440px / 1760px / 1920px` to `1680px / 2000px / 2160px`.
- Bumped frontend version and PWA shell cache to `v1.5.3` (`photo-gc-shell-v36`).

## [1.5.2] - 2026-12-30

### Changed
- **Unified Single-Database Stats & True Duplicates vs Imported Distinction** (`functions/scanner.js`, `functions/index.js`, `public/js/app.js`):
  - Clarified across the catalog and UI that files appearing in both **Sources (`raw/`)** and **Library (`library/`)** are **Imported** copies, not duplicates.
  - Added `relation` (`canonical_dup` | `staging_dup` | `imported_copy`), `canonicalCount`, and `stagingCount` to `computeDuplicateGroups`, and updated `stats/library.duplicateGroupCount` to track **within-Library duplicates** instead of counting imported `RAW` copies.
  - Extended `computeZoneStatsAndOverlap` (`stats/zones`) with:
    - `zones.<role>.multiplicity`: exact copy-count distribution (`1×`, `2×`, `3×`, `4×`, `5×+`, `duplicateGroupCount`, `extraFiles`, `extraBytes`, `maxCopies`).
    - `overlap.combinedUniqueSha`: total unique SHA-256 photos across the unified database.
    - `sources[]`: per-source breakdown (`raw/ds216`, `raw/iCloud`, `raw/S24`, `raw/sCloud`, etc.) with total files, size, unique SHA-256, imported count, not-yet-imported count, and `% of Library`.
    - `ds216Parity`: exact SHA-256 parity verification between `raw/ds216` and `library/`.
  - Updated **Stats** tab to present unified top-level KPIs (*Unique Photos*, *Imported (Library)*, *Not Yet Imported*, *Library Duplicates*, *Sources Duplicates*, *With GPS*), a **Sources (RAW) → Library Coverage** table, and a **Copy Multiplicity (`1×` / `2×` / `3×` / `4×` / `5×+`)** comparison table.
- Verified live Firestore SHA-256 parity: **`raw/ds216` ↔ `library/` is a 100.00% match** (`71,737` unique SHA-256s, `0` missing in either direction; `74,403` files / `153.96 GB` each).
- Bumped frontend version and PWA shell cache to `v1.5.2` (`photo-gc-shell-v35`).

## [1.5.1] - 2026-12-30

### Added
- **Generic year-bucket event schema (`YYYY-00-00_event-slug`)** (`public/js/curation.js`, `public/js/app.js`):
  - Allowed `YYYY-00-00_event-slug` in `isCanonicalEventFolderName`, `parseEventFolderName`, `buildEventFolderNameFromDates`, and `validateEventFrontmatter` so generic collections can sort to the **beginning** of a year instead of `123x`.
  - Updated `123x_` legacy year-wide suggestions to `${year}-00-00_${slug}`.
  - Converted Event Editor `date_start` / `date_end` inputs from `<input type="date">` to validated text inputs with a **`Set YYYY-00-00`** helper button.
  - Separated **Events** into **`Single-day events`**, **`Multi-day events`**, and **`Year collections`** (`YYYY-00-00_` / `123x_`, excluded from `totalEvents`), with dedicated KPI cards, Library overview sub-counts, and Events status filters.
- **Library overview Year Selector** (`public/js/curation.js`, `public/js/app.js`, `public/css/styles.css`):
  - Added clickable **Browse by Year** cards inside the Library overview showing event count, year collection count, and picture count per year, with **`Year / Events / Pictures`** sort buttons (`sortLibraryYears`).
- **Multi-day event subfolder schema checker & fix (`YYYY-MM-DD_event-slug`)** (`public/js/curation.js`, `public/js/app.js`):
  - Added `parseEventSubfolderName` and `classifyEventSubfolders` to check nested subfolders (`library/YYYY/<event>/<sub>`) against `YYYY-MM-DD_event-slug`, expanding `DD_event-slug` and `MM-DD_event-slug` using the parent event's year and month (flagging ambiguous cross-month `DD_` folders for manual review).
  - Enhanced **Events → Non-Year & Nested** with status badges, suggested names, single-folder **`Rename Now` / `Queue`**, and **`Queue Subfolder Fixes`**.
- **World Map (`Places`) year toggle & interactive hover breakdown** (`functions/scanner.js`, `public/js/curation.js`, `public/js/catalog.js`, `public/js/app.js`, `public/css/styles.css`):
  - Upgraded `stats/locations` to `schemaVersion: 2` with per-cluster `byYear` maps (`[lat, lng, count, sampleId, thumbPath, byYear]`), backwards-compatible with `v1`.
  - Added **`Count / Years`** marker label toggle, hover/click popups showing **`Open these N photos`** and clickable per-year breakdown chips (e.g., `2014: 190`, `2013: 110`), and an inline **Region Photos** panel backed by `fetchGeotaggedRegionFiles`.
- **Import from RAW Helper (`Review → Import from RAW`)** (`functions/scanner.js`, `functions/index.js`, `firestore.rules`, `public/js/catalog.js`, `public/js/curation.js`, `public/js/app.js`):
  - Added `computeImportPiles` persisted to 1-read `stats/imports` during `analyzeLibraryCuration`, grouping `raw/<source>` files by source, year, and day/month piles with *already imported* vs *not yet imported* coverage (tagging `raw/ds216` as baseline).
  - Added source cards, Day/Month toggle, Year & Status filters, Sort (`Largest unimported`, `Most photos`, `Newest`, `Oldest`), GPS map links, editable proposed `library/YYYY/...` folder names, copy helper, and quick **Open** button.

### Fixed
- **Stale/removed folders (e.g. `1903-1974`) lingering after count refresh** (`functions/scanner.js`, `functions/index.js`):
  - Added `findStaleFolderIds` and deleted stale `folders/{folderId}` documents during fresh `refreshFolderCounts` runs (both after Phase 1 skeleton listing and before Phase 3 finalization) and in `refreshEventFoldersFromDrive` when the `library` root is verified present.
- Bumped frontend version and PWA shell cache to `v1.5.1` (`photo-gc-shell-v34`).

## [1.5.0] - 2026-12-30

### Added
- **Full-screen non-blocking `Review & Rename` Studio** (`public/js/app.js`, `public/js/curation.js`, `public/js/catalog.js`, `public/css/styles.css`):
  - Expanded modal to full-screen 2-column layout (`min(1360px, 97vw)`).
  - **Non-blocking background commits:** **`Confirm & Rename → Next`** (`Enter`) advances instantly while Drive rename and `README.md` update run asynchronously, showing a floating 1.8s toast notification and live in-flight/done/failed header badges.
  - **Folder preview strip:** Loads up to **5 images** per folder via `fetchFolderPreviewAndGps()` (single indexed Firestore query) with automatic background WebP thumbnail generation and click-to-open Lightbox.
  - **Editable Event Title:** Synchronizes live into both YAML frontmatter `title:` and the Markdown `# Heading` (`syncMarkdownHeadingTitle`).
  - **Geotagged files & confirmation map:** Lists up to **5 geotagged photos** with Haversine distances and pairwise spread (`haversineDistanceKm`, `formatDistance`, `summarizeGeotaggedPoints`), renders a zoomed-in Leaflet map with clickable markers and click-to-set pin, **`Use centroid`**, and optional OpenStreetMap Nominatim place-name lookup to populate `location` & `geo`.
- **Completed live Firestore `rootRole` backfill**: Stamped `rootRole: "staging"` onto all `112,619` legacy `raw/` docs (`0` errors, `0` unknown paths).
- Bumped frontend version and PWA shell cache to `v1.5.0` (`photo-gc-shell-v33`).

## [1.4.0] - 2026-12-30

### Added
- **Background thumbnail auto-generation on Library** (`public/js/app.js`):
  - `hydrateThumbPlaceholders()` now automatically invokes `getOrCreateThumbnail` in the background (`concurrency: 3`) for visible image tiles missing a WebP thumbnail, updating the DOM card in place as each finishes.
- **Fixed-position `Review & Rename` modal** (`public/js/app.js`, `public/css/styles.css`):
  - Freezes the filtered queue snapshot so buttons never shift after renaming; includes **`← Prev`**, **`Skip (S)`**, **`Confirm & Rename → Next`**, keyboard shortcuts (`Enter`, `S`/`→`, `←`, `Esc`), and an inline editable diff preview.
- **Full-screen 2-column Event Curate Modal** (`public/js/app.js`, `public/js/curation.js`, `public/css/styles.css`):
  - Replaced the cramped right slide-over with a full-viewport 2-column modal supporting **`← Prev` / `Next →`** navigation.
  - Added bidirectional `date_start`/`date_end` ↔ folder-name ↔ `id` synchronization (plus **`Build from Date + Title`** helper).
  - Added live frontmatter validation (`parseGeoCoords`, `buildEventFolderNameFromDates`, `validateEventFrontmatter`) with per-field ✓/⚠/✕ messages.

### Fixed
- **Manual folder rename button permanently disabled** (`public/js/app.js`):
  - Fixed the bug where folders without an auto-suggested rename (e.g. `Trung Tam Pictures`) kept **Rename Folder Now** disabled even after typing a new canonical folder name.
- **RAW Library empty-state explanation** (`public/js/app.js`):
  - Diagnosed that all `112,619` `raw/` documents scanned before `v1.1.0` lack `rootRole: "staging"`; replaced the generic *"No photos match this filter."* notice with a clear explanation pointing to **Folders** (works immediately by `parentId`) or re-scanning / backfilling `rootRole`.
- Bumped frontend version and PWA shell cache to `v1.4.0` (`photo-gc-shell-v32`).

## [1.3.0] - 2026-12-30

### Added
- **`kreier/bilder`-inspired Library landing Overview** (`public/js/app.js`, `public/css/styles.css`):
  - Added an **Archive Overview** hero card showing total photos, **Events count**, canonical/README status, geotagged events, and events with people, plus quick navigation pills.
  - Added **On This Day** and **Recent Events** horizontal strips and enabled **Rediscover Photos** by default (prioritizing photos with generated thumbnails).
  - Polished empty-thumbnail grid tiles with a subtle gradient card placeholder.
- **Event Drive Sync, `catalog.json` Control Card, Geotag & People Tracking** (`functions/scanner.js`, `functions/index.js`, `firestore.rules`, `public/js/curation.js`, `public/js/catalog.js`, `public/js/app.js`):
  - Added read-only `syncEventReadmesFromDrive` Cloud Function (bulk-lists all `README.md` files on Drive, parses YAML frontmatter including optional `geo`, updates `folders/{id}.hasReadme`, `events/{id}`, and `stats/events`).
  - Added read-only `refreshEventFoldersFromDrive` Cloud Function to refresh canonical folder names directly from Drive without a full count scan.
  - Added **`catalog.json` status & action card** (`Check README.md on Drive`, `Check Folder Names`, `Update catalog.json`, `Download catalog.json`), plus **Geotagged Events** and **Events w/ People** KPIs, progress bars, filters, and `geo` coordinates field in the Event Drawer.
- **Events Insights & Leaderboard on Stats** (`public/js/app.js`, `public/js/curation.js`):
  - Added sortable leaderboard (`Most Pictures`, `Most People`, `Longest Duration`, `Total Size`, `Newest`, `Oldest`) and summary chips (`Events`, `Canonical`, `README`, `Geotagged`, `With People`, `Longest`).
- Bumped frontend version and PWA shell cache to `v1.3.0` (`photo-gc-shell-v31`).

## [1.2.2] - 2026-12-30

### Changed
- **Standardized event folder schema to include year prefix** (`public/js/curation.js`, `public/js/app.js`, `docs/adr/0010-event-folders-readme-frontmatter-and-visibility-tiers.md`):
  - Single-day folders now standardize to `YYYY-MM-DD_event-slug` (e.g. `2011-08-27_heidepark`).
  - Multi-day folders now standardize to `YYYY-MM-DD_to_MM-DD_event-slug` (e.g. `2000-02-28_to_04-16_afrika`).
  - Event frontmatter `id` uses `YYYY-MM-DD_event-slug` (no duplicate year prefix), and legacy `MM-DD_` folders are recognized and suggested with the `YYYY-` prefix added.
- Bumped frontend version and PWA shell cache to `v1.2.2` (`photo-gc-shell-v30`).

## [1.2.1] - 2026-12-30

### Added
- **Deliberate Service-Account Drive Edit Mode switch (`Events`)** (`functions/scanner.js`, `functions/index.js`, `public/js/catalog.js`, `public/js/app.js`, `public/css/styles.css`, ADR-0002, ADR-0010):
  - Added a server-enforced toggle stored in `syncState/drive_edit` (`enabled: false` by default) with an explicit confirmation prompt before activating.
  - Added `renameDriveFolder` and `updateDriveReadme` Cloud Functions (`us-west1`, `indexer@photo-gc.iam.gserviceaccount.com`) using a separate lazy `drive`-scope client strictly gated by `assertDriveEditEnabled()` (keeping all scan & thumbnail paths on `drive.readonly`).
  - Supports renaming existing folders (updating child `relPath` entries in Firestore + `scanEvents` audit entry) and overwriting *existing* `README.md` files; refuses creation with a clear quota explanation when no `README.md` exists yet.
  - Added `validateDriveFolderName` and `computeRenamedFolderRelPath` helpers + unit tests.
- Bumped frontend version and PWA shell cache to `v1.2.1` (`photo-gc-shell-v29`).

## [1.2.0] - 2026-12-30

### Added
- **Event Curation tab (`Events`) & ADR-0010** (`public/js/curation.js`, `public/js/catalog.js`, `public/js/app.js`, `public/index.html`, `public/css/styles.css`, `firestore.rules`, `docs/adr/0010-event-folders-readme-frontmatter-and-visibility-tiers.md`):
  - Added pure helpers `slugifyEventSegment`, `humanizeEventTitle`, `isCanonicalEventFolderName`, `parseEventFolderName`, `formatEventReadme`, `parseEventReadme`, `buildBlankReadmeTemplate`, `classifyLibraryEventFolders`, and `buildEventCatalogJson`.
  - Handles legacy `MMDD_EventSlug`, trailing `MMDD` and `DD` ranges (while avoiding false positives on hyphenated codes like `S-21` or `2014-15`), German umlauts (`ä/ö/ü/ß`), Vietnamese diacritics (`đ`/NFD), month-only `MM_event`, and `1232_–1234_` year-wide buckets.
  - Built **Events** workspace tab with summary KPIs, folder/README progress bars, clickable per-year breakdown, filters/search, non-year & nested folder inspector, bulk approval-gated rename queueing, blank `README.md` template download, and `data/catalog.json` export.
  - Built Event Drawer Editor with live canonical-name validation, full frontmatter editor (`id`, `title`, `date_start`, `date_end`, `location`, `people`, `tags`, `cover`, `visibility`), Markdown notes, live `README.md` preview (Copy / Download), Firestore draft persistence (`events/{folderId}` behind `isAuthorizedUser()`), and single-folder rename queueing.
- **Folder rename support in `ops_worker.py` / `cli.py`**:
  - Skips SHA-256 verification for `targetType: "folder"` / `GOOGLE_FOLDER_MIME` renames and writes updates to `folders/{folderId}` instead of `files/{folderId}`.
- Bumped frontend version and PWA shell cache to `v1.2.0` (`photo-gc-shell-v28`).

## [1.1.9] - 2026-12-29

### Changed
- **Stats layout & 1300px year labels** (`public/js/app.js`, `public/css/styles.css`):
  - Moved the **RAW ↔ LIBRARY Coverage (SHA-256)** panel to the bottom of **Stats** (below the distribution charts).
  - Lowered the threshold to display all year labels and absolute counts on **By Year** down to `1300px` viewport width (`@container (min-width: 1180px)` / `@media (min-width: 1300px)`).
- **Adjustable / `2×` World Map height on Places** (`public/js/app.js`, `public/css/styles.css`):
  - Enabled vertical drag-resizing (`resize: vertical`) on `.locations-map` and added a persistent **`Tall Map (2×)` / `Normal Height`** toggle button (`localStorage` key `photo-gc-map-tall`) with a `ResizeObserver` calling `map.invalidateSize()`.
- **Faster unchanged-folder skipping in `executeMetadataScan` (`1.1.9-fn`)** (`functions/index.js`):
  - Prefetched up to `6` folders in parallel per wave using lightweight fingerprint fields (`id,name,mimeType,size,modifiedTime,headRevisionId,sha256Checksum,trashed`) for already-indexed folders (and full fields directly for new folders), fetching `FULL_FILE_FIELDS` only when a folder's `dirFingerprint` actually changes.
  - Throttled progress-card Firestore writes during skip streaks from **every skipped folder** to every `1.2s` (and checkpoints to every `60` skips / `25s`), keeping crash-safe queue order (`wave.slice(wi + 1).concat(queue)`).
- Bumped frontend version and PWA shell cache to `v1.1.9` (`photo-gc-shell-v27`).

## [1.1.8] - 2026-12-29

### Added
- **Per-year `LIBRARY` vs extra in `RAW` coverage table** (`functions/scanner.js`, `public/js/app.js`, `public/css/styles.css`):
  - Extended `computeZoneStatsAndOverlap` with `overlap.byYear` (`inBoth`, `rawOnly`, `libraryOnly`) computed strictly from existing Firestore `files/` records (zero Drive API calls).
  - Rendered a per-year coverage table with inline mix bar inside **Stats → RAW ↔ LIBRARY Coverage**.
  - Clarified fallback messaging when `stats/zones` has not been computed yet so it prompts **Analyze Overlap** (Firestore-only) instead of **Scan Metadata**.
- **`Linear / Log` toggle & wide-screen (`>= 1700px`) labels for By Year chart** (`public/js/app.js`, `public/index.html`, `public/css/styles.css`):
  - Added a persistent `Linear / Log` scale toggle (using `log10(count + 1)`) on both **Stats** and the public dashboard while keeping exact absolute counts in labels and tooltips.
  - Added explicit `@media (min-width: 1700px)` rules so every year label and absolute count displays cleanly on wide viewports (and expanded max container width to `min(1920px, 97vw)`).
- **1-read pre-aggregated World Map (`stats/locations`)** (`functions/scanner.js`, `functions/index.js`, `firestore.rules`, `public/js/catalog.js`, `public/js/app.js`):
  - Added `computeLocationClusters` (adaptive grid precision `0.01°`–`0.5°`, keeping payload well under Firestore's 1 MiB document limit) inside `analyzeLibraryCuration` (with `gps` added to `FILE_FIELDS`).
  - Updated **Places** to load ALL geotagged coordinates per zone from `stats/locations` in **1 single Firestore read** with weighted cluster counts (`1.2k`, etc.), keeping **Browse Individual Files** as an optional fallback.
  - Added private read rule for `stats/locations` in `firestore.rules` and unit tests in `functions/scanner.test.js`.
- Bumped frontend version and PWA shell cache to `v1.1.8` (`photo-gc-shell-v26`).

## [1.1.7] - 2026-12-29

### Fixed
- **`analyzeLibraryCuration` `"internal"` crash** (`functions/index.js`, `public/js/catalog.js`):
  - Paginated `files/` reads in chunks of `2,000` documents (instead of loading all 100k+ docs at once), raised memory to `2GiB` and timeout to `540s` (client & server), and wrapped execution in `try/catch` returning descriptive error messages.

### Added
- **Top `LIBRARY` / `RAW` Zone Selector** (`public/js/app.js`, `public/js/catalog.js`, `functions/scanner.js`, `firestore.rules`):
  - Replaced the `"Scan: Google Drive Photo Library (RAW)"` dropdown with a persistent **`LIBRARY` / `RAW`** zone selector (stored in `localStorage`).
  - **Folders**: removed the redundant `ZONE` column and started folder browsing one level lower (inside the selected zone directly, with **Expand Top Level** / **Collapse All**).
  - **Stats**: scoped KPIs and charts to the selected zone (from new private `stats/zones` computed in `analyzeLibraryCuration` via `computeZoneStatsAndOverlap`), removed the duplicate Curated/RAW lifecycle strip, and added a **RAW ↔ LIBRARY Coverage (SHA-256)** panel showing *In both*, *RAW not in LIBRARY*, and *LIBRARY not in RAW*.
  - **Library**: removed the redundant zone filter dropdown and scoped the folder dropdown to the selected zone.
  - Added private read rule for `stats/zones` in `firestore.rules` and unit test in `functions/scanner.test.js`.
- Bumped frontend version and PWA shell cache to `v1.1.7` (`photo-gc-shell-v25`).

## [1.1.6] - 2026-12-29

### Added
- **Automated Background Metadata Scan (`scheduledMetadataScan`)** (`functions/scanner.js`, `functions/index.js`, `public/js/catalog.js`, `public/js/app.js`):
  - Extracted `executeMetadataScan` shared worker with an atomic Firestore lease lock (`syncState/{rootId}.scanLock`, 3-minute TTL renewed on folder commits and every 15 skipped folders) so manual and scheduled runs never overlap.
  - Raised default per-batch metadata limits from `4,000` writes / `240s` to **`12,000` writes / `360s`** (3× fewer pauses) and skipped rewriting recursive totals across all folders on intermediate paused batches.
  - Added `scheduledMetadataScan` (`onSchedule("every 10 minutes")`, `us-west1`, `512MiB`, `timeoutSeconds: 540`, `maxInstances: 1`) driven by pure helper `shouldRunScheduledMetadataScan`: resumes queued scans in the background even when the browser is closed (plus optional 24h daily incremental pass that skips unchanged folders via SHA-256 `dirFingerprint`). Opt-in per root (`syncState/{rootId}.autoBackgroundEnabled`); idle ticks perform 1 read per root and exit immediately.
  - Added **Background Auto-Scan** panel & toggles in **System → Scans & Queue**, **`Scan Metadata (Auto)`** foreground chaining button, and **Continue in Background** / **Auto-run All (Tab)** buttons on pause notices.
  - Tagged scheduled runs with `trigger: "scheduler"` (`auto` badge in Scan Run History) and added unit tests for `shouldRunScheduledMetadataScan`.
- Bumped frontend version and PWA shell cache to `v1.1.6` (`photo-gc-shell-v24`).

## [1.1.5] - 2026-12-28

### Fixed
- **Resumable, parallel `Update Counts` (`refreshFolderCounts`) to prevent `deadline-exceeded`** (`functions/scanner.js`, `functions/index.js`, `public/js/catalog.js`, `public/js/app.js`):
  - Root cause: bulk listing all non-folder files sequentially in a single `timeoutSeconds: 300` call hit Drive API's ~460-item/page ceiling (`128,340` files / `279` pages ≈ 300s) and stored no checkpoint, so every restart began from page 1.
  - Refactored `refreshFolderCounts` into 3 crash-safe phases using pure helpers (`buildScopedFolderTree`, `buildParentBatchQuery`, `accumulateBatchFileCounts`, `finalizeCountsFromFolderMap`):
    1. Bulk-lists folders (`id,name,parents`), scopes via BFS, excludes `_quarantine/**`, `@eaDir/**`, `#recycle/**`, and writes only new/changed folder skeleton docs.
    2. Counts files concurrently (`concurrency: 6`) in parent-folder batches (`batchSize: 30`, minimal `parents,name,size` fields, O(folders) memory) with retry/backoff for transient `429`/`5xx`/`403` rate-limit errors.
    3. Rolls up recursive totals, commits `stats/library`, and clears the checkpoint in `syncState/counts_{rootId}` (auto-chunking above 8,000 pending folders).
  - Persists completed folder counts to `folders/{id}` before advancing `pendingCheckpointSet` so crashes or pauses never double-count or lose finished batches; cleans up stale `running` count runs older than 10 minutes.
  - Raised server `timeoutSeconds` and client callable timeout from `300s` to `540s` (with a `240s` soft pause budget) and updated **Update Counts** in `public/js/app.js` to auto-continue across batches with **Stop after batch**, **Resume Counts**, and **Start Fresh** controls.
  - Added unit tests for the new count helpers in `functions/scanner.test.js`.
- Bumped frontend version and PWA shell cache to `v1.1.5` (`photo-gc-shell-v23`).

## [1.1.4] - 2026-12-28

### Fixed
- **Zone assignment for `photo-gc/library/` vs. `photo-gc/raw/`** (`functions/scanner.js`, `functions/index.js`, `public/js/curation.js`):
  - Added `resolveEffectiveRootRole(relPath, defaultRole)` so when the shared parent `photo-gc/` Drive folder is scanned directly, `library` / `library/**` is **always** classified as `canonical` (`LIBRARY`) and `raw` / `raw/**` as `staging` (`RAW`) — never nesting `library` inside `RAW`.
  - Updated `buildFolderTree()` to hoist top-level `library/` and `raw/` wrapper folders straight into `LIBRARY (Curated)` and `RAW (Staging)` so expanding either row immediately shows its direct contents with zero extra click (even before rescanning older Firestore docs).
- **Footer cache label**: displayed `SHELL_CACHE_NAME` next to the app version (`photo-gc v1.1.4 (photo-gc-shell-v22)`).
- Added unit test for the shared `photo-gc/` parent root layout in `functions/scanner.test.js`.

## [1.1.3] - 2026-12-28

### Added
- **Collapsible 1-layer Folder Tree** (`public/js/curation.js`, `public/js/app.js`, `public/css/styles.css`):
  - Replaced the flat 2,493-row table on **Folders** with a hierarchical tree grouped into **`LIBRARY (Curated)`** and **`RAW (Staging)`** (collapsed by default).
  - Expanding any row opens **strictly one layer** of direct subfolders; collapsed rows display exact recursive sums (`Total Files`, `Total Size`, and subfolder count) computed bottom-up via `buildFolderTree()`.
  - Added **Expand LIBRARY / RAW** and **Collapse All** buttons and bumped `CatalogClient.fetchFolders()` default limit from `2,500` to `5,000`.
  - Added unit test in `functions/scanner.test.js` covering recursive sums and 1-layer expansion.

### Fixed
- **Version badge flipping back to `v1.1.1`** (`public/js/*.js`, `public/sw.js`, `firebase.json`):
  - Root cause: internal ES module imports (`./curation.js`, `./catalog.js`, `./lightbox.js`) lacked `?v=` query strings, so cached `curation.js` from `v1.1.1` could overwrite `#appVersion` after `DOMContentLoaded`.
  - Added `?v=1.1.3` to all internal ES module imports, switched Service Worker registration to `updateViaCache: "none"` + `reg.update()`, used `fetch(url, { cache: "reload" })` during SW install (skipping `/api/`), and added `Cache-Control: no-cache, no-store, must-revalidate` Hosting headers for `/`, `/index.html`, and `/sw.js`.
- Bumped frontend version and PWA shell cache to `v1.1.3` (`photo-gc-shell-v21`).

## [1.1.2] - 2026-12-28

### Added
- **`kreier/photo-diff` Index API (`GET /api/v1/index`, `schema_version: "1.0"`)** (`functions/index_api.js`, `functions/index.js`, `firebase.json`, `firestore.rules`, `firestore.indexes.json`):
  - Pure, unit-tested module `functions/index_api.js` implementing constant-time Bearer token auth (`crypto.timingSafeEqual` against Secret Manager `PHOTO_GC_API_TOKEN`), POSIX UTF-8 NFC path normalization with traversal protection, status mapping (`active`, `quarantined`, `deleted`, `missing`), UTC `Z` timestamps, and base64url cursor pagination.
  - 2nd-gen `indexApi` Cloud Function (`us-west1`) exposed at `https://photo-gc.web.app/api/v1/index` via Firebase Hosting rewrite.
  - Supports `?summary=true` (reads cached `stats/diff_summary` / `stats/library` — 1–2 reads total, never scanning `files/`), `?since=<ISO8601>` delta fetch, and `?cursor=<tok>&limit=<n>` paginated fetch (`limit` 1..50,000, default 5,000).
  - Automatically defaults to the `canonical` (`library`) zone when registered so `photo-diff` compares DS216+II `/photo` (`kreier/bilder`) apples-to-apples against Google Drive `library`.
  - Updates `stats/diff_summary` (with deterministic `digest_sha256` and per-status counts/bytes) inside `analyzeLibraryCuration`.
  - Added private rule for `stats/diff_summary` in `firestore.rules` and unit tests in `functions/index_api.test.js` (delta `?since=` queries use Firestore's automatic single-field `lastSeenAt` ASC index).
  - Bumped frontend version and PWA shell cache to `v1.1.2` (`photo-gc-shell-v20`).

## [1.1.1] - 2026-12-28

### Fixed
- **Live progress bar during `Update Counts` (`refreshFolderCounts`)** (`functions/index.js`, `public/js/app.js`):
  - Previously `refreshFolderCounts` only wrote `scanRuns/{runId}` when finished, leaving the UI bar frozen at 25% until completion. It now writes throttled live progress (`listing` pages/folders/files → `aggregating` → `saving` folder batches → `completed`/`failed`) directly to `scanRuns/{runId}` so the real-time `onSnapshot` progress bar updates smoothly throughout the scan.
- **By Year column chart overflow & wide-screen labels** (`public/css/styles.css`, `public/js/app.js`):
  - Fixed horizontal scrollbar caused by `min-width: 14px` and non-shrinking `white-space: nowrap` year/count labels (`min-width: 0` on `.col-item` and zero-width centered `.col-count`/`.col-label`).
  - Widened `.header-inner` and `main` to `min(1760px, 96vw)` on viewports `>= 1600px` and used a CSS container query (`@container (min-width: 1480px)`) to reveal **every** year and photo-count label (including odd years from 1958 onward) when enough horizontal room is available.
- Bumped frontend version and PWA shell cache to `v1.1.1` (`photo-gc-shell-v19`).

## [1.1.0] - 2026-12-27

### Added
- **Accepted ADRs for Multi-Zone Canonical Archive & Selective Cloud Export** (`docs/adr/`):
  - [ADR-0008](docs/adr/0008-canonical-archive-quarantine-and-tombstone-ledger.md): Multi-Zone Canonical Archive (`canonical` Curated folder ↔ Synology DS216+II `/photo`, untouched `staging` `RAW` with frozen `raw/ds216`, and `_quarantine/`), two-stage `_quarantine/_to_purge/` permanent removal, and eternal `tombstones/{sha256}` ledger (retaining private `thumbs/{sha256}.webp` thumbnails for visual audit).
  - [ADR-0009](docs/adr/0009-burst-stacks-curation-and-cloud-photo-export.md): `Stack → Photo → File → FileVersion` burst hierarchy, reversible 5-star ratings and Pick/Reject flags, and hub-and-spoke export manifests for iCloud Photos and Google Photos.
- **Multi-Zone Roots, Tombstone Reappearance Guard & Two-Stage Purge** (`src/photo_gc/`, `functions/`, `firestore.rules`, `firestore.indexes.json`):
  - Added `role` (`canonical` | `staging` | `quarantine`) to `ScanRootConfig` and `scanRoots/{rootId}`, Synology exclusions (`@eaDir/**`, `#recycle/**`, `SYNOPHOTO_*`, `_exports/**`), canonical-scoped `stats/library` rollups, and `tombstones/{sha256}` reappearance detection (`previouslyDeleted`) across both Python (`planner.py`) and Cloud Functions (`functions/scanner.js`, `functions/index.js`).
  - Extended `ops_worker.py` and `photo-gc apply-ops` with `promote` (`RAW → Curated` refined folder creation), `swap_duplicate_operation`, `mark_deleted`, and two-stage `purge_quarantined` (committing `tombstones/{sha256}` first and moving files to `_quarantine/_to_purge/YYYY-MM-DD`).
  - Added `analyzeLibraryCuration` Cloud Function (`us-west1`, Node.js 24) computing canonical-first `duplicateGroups/{sha256}` and non-authoritative `burst_stack` `proposals/{proposalId}` (with `dedupeKey` dismissal memory).
  - Added `src/photo_gc/curation.py` and `python -m photo_gc export-manifest` CLI command.
- **Zero-Build ES Module `kreier/bilder`-Inspired Web UI (`v1.1.0`)** (`public/`):
  - Modularized frontend into zero-build native ES modules (`public/js/curation.js`, `public/js/catalog.js`, `public/js/lightbox.js`, `public/js/app.js`) with a **Light / Dark Mode (`☀ / ☾`)** theme switch.
  - Upgraded **Library** with a **Visual `4:3` Gallery Grid / Table** toggle, **Full-Screen Keyboard Lightbox** (`←`/`→`/`Esc`, `1`–`5★` ratings, `P` Pick / `X` Reject, `S` Stack Winner, inline tags, and **Burst Stack Filmstrip**), collapsible *Rediscover Highlights* strip, burst collapse toggle, and multi-select bulk toolbar (Pick/Reject, Stars, Tags, Group Burst Stack, Promote to Curated, Quarantine).
  - Expanded **Review** into `Duplicates` (resizable `120px/180px/260px` side-by-side thumbnails), `Bursts & Stacks`, `Quarantine` (`_to_purge` + deletion reason selector), `Tombstones` (with retained WebP thumbnails and reappearance alerts), `Findings`, and `Operations` (**Swap Kept ↔ Quarantine** + Bulk Approve/Cancel).
  - Added **Exports** tab previewing iCloud Photos & Google Photos subsets (collapsing 8-shot bursts to 1 winning pick and preferring JPEG/HEIC over RAW) with 1-click JSON manifest download, plus **System → Roots & Curated Bootstrap** and **Portable Curation & Tombstone JSON Backup / Restore**.
- Added synthetic unit tests in `tests/test_preservation_curation.py` and `functions/scanner.test.js`.

## [1.0.17] - 2026-12-24

### Changed
- **Compact By Year column chart** (`public/css/styles.css`, `public/js/app.js`):
  - Narrowed columns (`flex: 1 1 0; min-width: 14px; max-width: 30px`) so all 36 years fit side-by-side without horizontal scrolling on desktop.
  - Show year and count labels only for **even years** from 1958 onward (keeping individual labels for pre-1958 years and `unknown`).
  - Added visual spacing (`margin-right: 0.75rem`) after sparse years where there is a multi-year gap before the next column.
  - Added instant hover tooltip (`.col-tooltip`) and highlight so exact `year: count` readings are visible on hover for every column (including unlabeled odd years).
- **Camera name normalization** (`public/js/app.js`):
  - Capitalized leading `samsung` → `Samsung` (e.g., `Samsung SM-S928B`) and merged case-insensitive duplicates in `normalizeCameraMap()`.
  - Shortened `SANYO Electric Co. ltd.` → `SANYO`.
- Bumped frontend version and PWA shell cache to `v1.0.17` (`photo-gc-shell-v17`).

## [1.0.16] - 2026-12-24

### Fixed
- **Camera name cleanup in Stats & public charts** (`public/js/app.js`):
  - Collapsed duplicated leading brand names (e.g., `PENTAX PENTAX Optio S` → `PENTAX Optio S`, `KODAK KODAK …` → `KODAK …`).
  - Shortened `OLYMPUS OPTICAL CO.,LT` (and truncated `CO.,L`/`CO.,LT`/`CO.,LTD.`) → `OLYMPUS` and `EASTMAN KODAK COMPANY` → `KODAK`.
  - Stripped Unicode replacement / non-printable control characters and trailing EXIF garbage (e.g., `XIAOYIU %s:%d:d Y ...` → `XIAOYI`).
- Bumped frontend version and PWA shell cache to `v1.0.16` (`photo-gc-shell-v16`).

## [1.0.15] - 2026-12-24

### Changed
- **Wider desktop layout**: increased `.header-inner` and `main` `max-width` from `1120px` to `1440px` in `public/css/styles.css`.
- **Redesigned Stats & public charts layout** (`public/index.html`, `public/js/app.js`, `public/css/styles.css`):
  - **By Year** is now a full-width vertical column bar graph below the 6 KPI cards (sorted chronologically ascending).
  - **By Extension** and **By MIME Type** sit side-by-side in 2-column horizontal bar grids with compact label widths so bars are wider.
  - **By Camera** is a full-width 3-column horizontal bar grid with shortened manufacturer names (`CASIO COMPUTER…` → `CASIO`, `PENTAX Corporation` → `PENTAX`, `OLYMPUS IMAGING CORP./CORPORATION` → `OLYMPUS`, `NIKON CORPORATION` → `NIKON`), merging counts when shortened names match and keeping original names in hover tooltips.
- **Fixed overflowing Scan Run History cards on System**: rendered `summary` objects as wrapped key-value chips (`.summary-chips`) and added `min-width: 0; overflow: hidden;` / `overflow-wrap: anywhere;` on `.item-card`.
- **First stable `1.0.x` release**, aligned with PWA shell cache `photo-gc-shell-v15` (`v1.0.15`).

## [0.11.0] - 2026-12-24

### Added
- **Auto-run thumbnail batching** (`public/js/app.js`, `public/js/catalog.js`):
  - **Generate All Remaining (Auto)** button in **System → Scans & Queue** (and inline **Auto-run All** action after any paused batch) automatically chains `backfillThumbnails` batches (`limit: 500`, `concurrency: 8`, `maxSeconds: 300`) until finished, with cumulative counts and a **Stop after batch** control.
- **Firebase Database & Storage status panel** (`functions/index.js`, `firestore.rules`, `public/js/app.js`):
  - New `getDatabaseStats` Cloud Function (2nd gen, Node.js 24, `us-west1`, `512MiB`, `timeoutSeconds: 180`) measures exact Firestore document counts via `.count()` aggregations, file/thumbnail breakdowns (`present`, `missing`, `hasGps`, `thumbsReady`, `thumbsError`, remaining), exact Cloud Storage `thumbs/` object count/bytes/average size, and backfill cursor status, caching the result in private `stats/database` (allowlisted accounts only; 1 read per System visit).
  - **Measure DB & Storage** / **Refresh DB Stats** button and KPI cards in **System → Scans & Queue** with collapsible per-collection counts.
- **Entry counts behind Stats chart headings** (`public/index.html`, `public/js/app.js`):
  - Added muted count badges behind **By Year**, **By Extension**, **By Camera**, and **By MIME Type** on both the public dashboard and the signed-in **Stats** tab (with tooltip showing total summed files).
- Bumped frontend version and PWA shell cache to `v0.11.0` (`photo-gc-shell-v14`).

## [0.10.0] - 2026-12-24

### Added
- **Resumable `backfillThumbnails` Cloud Function** (`functions/index.js`, 2nd gen, Node.js 24, `us-west1`, `1GiB`, `timeoutSeconds: 540`):
  - Paginates `files/` by document ID (zero composite index required), persists cursor in `syncState/thumbs`, generates private `thumbs/{sha256}.webp` thumbnails via Drive `thumbnailLink` (=s800) + `sharp` (skipping already-ready thumbs), and streams live progress to `scanRuns/{runId}`.
- **Generate Thumbnails (500)** button in **System → Scans & Queue** wired to the live progress bar with one-click **Next 500** resume.
- Bumped frontend version and PWA shell cache to `v0.10.0` (`photo-gc-shell-v13`).

## [0.9.1] - 2026-12-24

### Fixed
- **Fixed `deadline-exceeded` in `refreshFolderCounts`** (`functions/scanner.js`, `functions/index.js`):
  - Replaced `1,458+` sequential per-folder Drive `files.list` calls with 2 parallel bulk paged queries (`mimeType = folder` + `mimeType != folder`, `pageSize=1000` — ~72 API calls total for 67k files, ~20× faster) while strictly scoping results to `rootFolderId`'s BFS tree and respecting `excludePatterns`.
  - Increased `refreshFolderCounts` timeout from `120s` to `300s` (both Cloud Function and browser callable).
- Raised `CatalogClient.fetchFolders()` default limit from `200` to `2,000` so the **Folders** tab displays all `1,458` folders.
- Added unit test for `computeCountsFromBulkListing` in `functions/scanner.test.js`.
- Bumped frontend version and PWA shell cache to `v0.9.1` (`photo-gc-shell-v12`).

## [0.9.0] - 2026-12-23

### Changed
- **Resumable, hash-checked per-folder `runMetadataScan`** (`functions/scanner.js`, `functions/index.js`):
  - Computes a deterministic SHA-256 `dirFingerprint` per folder from direct children (`id|name|size|modifiedTime|headRevisionId|sha256Checksum`); unchanged folders are skipped with **0 `files/` reads & 0 `files/` writes**.
  - Replaces the full-collection `files` read with per-folder `where("parentId", "==", currentFolderId)` queries.
  - Commits each folder's changes (`files/`, `findings/`, `folders/{id}`, and aggregated `stats/library`) **immediately after each folder** so cancelling, timing out, or hitting a batch cap never loses already-scanned folders.
  - Pauses gracefully at `maxFilesPerRun` (default `4,000`) or `maxSeconds` (default `240s`), persisting the remaining `scanQueue` in `syncState/{rootId}` and recording `status: "paused"`.
  - Captures Drive `startPageToken` when completing a clean full pass for future incremental `changes.list` syncs.
  - `refreshFolderCounts` now merges `folders/{id}` so count updates never wipe cached `dirFingerprint` / `directSummary` / `metaScannedAt`.
- **Web UI (`v0.9.0`)**: adds amber `paused` badge and one-click **Resume Scan** button in the status notice (including after partial errors); bumps shell cache to `photo-gc-shell-v11`.

### Added
- Unit tests in `functions/scanner.test.js` for `computeFolderFingerprint`, `buildFolderDirectSummary`, `aggregateStatsFromFolders`, and `recomputeRecursiveFolderCounts`.

## [0.8.0] - 2026-12-23

### Added
- **Native Blaze-plan Cloud Functions for scanning** (`functions/scanner.js`, `functions/index.js`):
  - `refreshFolderCounts` (2nd gen, Node.js 24, `us-west1`): fast Drive tree walk returning exact file/folder counts and total bytes in ~1–3 seconds, updating `folders/`, `stats/library` (preserving metadata breakdowns), and `scanRuns/`.
  - `runMetadataScan` (2nd gen, Node.js 24, `us-west1`, `1GiB`, `timeoutSeconds: 540`): extracts years taken, camera make/model, MIME/extension breakdowns, exact private GPS, SHA-256 duplicates, and findings while preserving manual overrides and cached WebP thumbnails, streaming live progress (`phase`, `percent`, `message`) to `scanRuns/{runId}`.
  - Automatically supersedes stale `pending` documents in `scanRequests/`.
- **Live scan progress bar & Refresh feedback** in `photo-gc.web.app`:
  - **Refresh** now visibly shows `Refreshing…` and confirms with file/folder counts and timestamp.
  - **Update Counts** invokes `refreshFolderCounts` directly and updates `Library`, `Folders`, and `Stats` immediately.
  - **Scan Metadata** invokes `runMetadataScan` directly with a real-time Firestore `onSnapshot` progress bar (reconnects on page reload).
  - **Clear stale queue** button in **System** cleans up any leftover `scanRequests` from `v0.7.0`.
- Unit test suite for the Cloud Function scanner logic (`functions/scanner.test.js`).

### Changed
- Removed the dead `scanRequests` queue UX and GitHub Actions redirects from the primary web workspace.
- Updated `.github/workflows/scan.yml` to **`actions/checkout@v7`** and **`actions/setup-python@v7`** (native **Node.js 24**, fixing Node 20 deprecation warnings) and `ref: ${{ github.ref_name }}` (fixing stale SHA checkout errors on manual dispatch).
- Updated `firestore.rules` comments and `docs/index.md` to reflect Blaze-native Cloud Functions for routine scans (keeping Python CLI for 100k+ bulk offline imports).
- Bumped frontend version and PWA shell cache to `v0.8.0` (`photo-gc-shell-v10`).

## [0.7.0] - 2026-12-23

### Added
- **Two-stage Google Drive scanning**:
  - Lightweight `--mode counts` scan (`GoogleDriveClient.list_counts_tree`, `plan_counts_scan`) fetching only `id,name,parents,mimeType,size,trashed` to update file/folder counts and total bytes without writing per-file docs or wiping existing metadata distributions (`byYear`, `byCamera`, `byExtension`, `byMimeType`, `hasGpsCount`, duplicates).
  - Aggregate scan metadata fields in `PUBLIC_STATS_ALLOWED_KEYS`: `lastScanMode`, `lastCountsScanAt`, and `lastFullScanAt`.
  - Authenticated `scanRequests/` Firestore queue (`firestore.rules` + composite index in `firestore.indexes.json`).
  - `python -m photo_gc process-scans` CLI worker and manual GitHub Actions workflow (`.github/workflows/scan.yml`) supporting `counts`, `full`, `incremental`, and `queue` modes.
  - Web UI scan actions (**Refresh**, **Update Counts**, **Scan Metadata & Years**) with live queued/running status and cancellation controls.
- **Consolidated 6-tab signed-in workspace** (`Library`, `Folders`, `Review`, `Places`, `Stats`, `System`):
  - **Library** (new default signed-in tab): compact year/folder/state filters, photo thumbnails, and paginated browsing immediately upon sign-in.
  - **Folders**: indexed folder tree with direct/recursive file counts and sizes.
  - **Review**: unified inbox with segmented sub-views for **Duplicates**, **Findings**, and **Operations** (showing active badge counts).
  - **Places**: interactive Leaflet + MarkerCluster world map and ~1 km GPS clusters.
  - **Stats**: KPI summary cards and Year / Extension / Camera / MIME bar charts.
  - **System**: scan queue, scan runs, reproducibility root config, audit events, and session Firestore reads/writes diagnostics.
- Unit tests for `counts` scanning and CLI subcommands (`tests/test_counts_scan.py`).
- `CHANGELOG.md` and historical GitHub releases documenting `v0.1.0` through `v0.7.0`.

### Changed
- Signing in now hides the public stats hero, banner, and chart stack so the workspace opens directly to managing the photo library.
- Moved verbose technical text and session Firestore reads/writes diagnostics out of the primary header/landing view into **System**.
- Updated remaining stale `Spark` references to reflect the **Firebase Blaze** plan across `docs/_config.yml`, `docs/index.md`, `AGENTS.md`, `README.md`, `public/manifest.webmanifest`, `public/index.html`, `public/js/catalog.js`, `src/photo_gc/cli.py`, `src/photo_gc/firestore_store.py`, and `.github/workflows/scan.yml` (preserving historical context in ADR-0001 and ADR-0004).
- Bumped frontend version and PWA shell cache to `v0.7.0` (`photo-gc-shell-v9`).

## [0.6.0] - 2026-12-22

### Added
- Bulk thumbnail backfill script (`functions/backfill_thumbs.js`) for pre-generating private WebP thumbnails in Cloud Storage.
- Interactive world map in the **Locations** tab using Leaflet + MarkerCluster with cached WebP thumbnail pins and popups (0 Cloud Function calls during map browsing).

## [0.5.0] - 2026-12-22

### Added
- Upgraded project architecture to the **Firebase Blaze plan** ([ADR-0007](docs/adr/0007-firebase-blaze-plan-and-thumbnail-pipeline.md)), superseding [ADR-0001](docs/adr/0001-firebase-spark-plan-architecture.md).
- Private Cloud Storage security rules (`storage.rules`) for allowlisted `thumbs/{sha256}.webp` thumbnails.
- 2nd-gen Cloud Function (`functions/index.js`, Node.js 24, `us-west1`, `sharp`) for on-demand WebP thumbnail generation with pinned Drive service account access.
- HEIC/HEIF thumbnail support via Google Drive `thumbnailLink` and improved error diagnostics.
- Inline private WebP thumbnails in the web UI file list and detail drawer, with Google Drive embed fallback.

### Changed
- Updated `AGENTS.md`, `README.md`, `docs/index.md`, and ADRs for the Blaze plan and hybrid thumbnail pipeline.

## [0.4.0] - 2026-12-22

### Changed
- Switched browser previews to zero-OAuth Google Drive `/file/d/{id}/preview` iframe embeds (no broad `drive.readonly` OAuth scope requested from end users; updated [ADR-0006](docs/adr/0006-drive-metadata-and-preview-access.md)).
- Simplified `public/js/app.js` and `public/js/catalog.js` by removing client-side Drive OAuth token handling.

## [0.3.2] - 2026-12-22

### Changed
- Made Google Drive preview authorization accessible inline inside the File Detail Drawer.

## [0.3.1] - 2026-12-22

### Added
- Visible frontend version badge (`v0.3.1`) in the header and footer.

### Fixed
- Google Drive preview loading reliability in the File Detail Drawer.

## [0.3.0] - 2026-12-21

### Added
- In-drawer Google Drive previews and links.
- Manual metadata overrides (title, tags, categories, captured date override, notes) keeping extracted EXIF immutable.
- Private GPS location clustering view (`Locations` tab) with Google Maps and OpenStreetMap links.
- Safe, reversible Drive operations worker (`photo-gc auth-oauth`, `photo-gc apply-ops`) using `kreier.sync@gmail.com` OAuth2 with pre-/post-flight SHA-256 verification, `_quarantine/` moves, and explicit refusal of permanent deletion.
- `tests/test_ops_worker.py`.

## [0.2.0] - 2026-12-21

### Added
- Public aggregate statistics dashboard and authenticated 9-tab Data Inspector PWA (`public/index.html`, `public/js/app.js`, `public/js/catalog.js`, `public/css/styles.css`, `public/sw.js`, `public/manifest.webmanifest`, `public/icon.svg`).

## [0.1.0] - 2026-12-21

### Added
- Initial repository setup, `AGENTS.md`, `README.md`, GitHub Pages docs, and status API (`/api/v1/status.json`).
- Architecture Decision Records (`ADR-0000` through `ADR-0006`), adopting the lazy `Photo → File → FileVersion` Firestore model.
- Deterministic Python Google Drive indexer (`src/photo_gc/`): `config.py`, `models.py`, `classifier.py`, `drive_client.py`, `planner.py`, `firestore_store.py`, and `cli.py`.
- Synthetic unit test suite (`tests/`): classifier, config, Firestore guardrails, and planner scenarios.
- Firebase configuration (`firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`).

[0.7.0]: https://github.com/kreier/photo-gc/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/kreier/photo-gc/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/kreier/photo-gc/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/kreier/photo-gc/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/kreier/photo-gc/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/kreier/photo-gc/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/kreier/photo-gc/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/kreier/photo-gc/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kreier/photo-gc/releases/tag/v0.1.0
