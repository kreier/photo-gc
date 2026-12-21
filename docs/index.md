# photo-gc

**Manage a 100k+ photo collection in Google Drive with [photo-gc.web.app](https://photo-gc.web.app) on Firebase (Spark plan) and Google Cloud.**

## What is `photo-gc`?

`photo-gc` is a lightweight web application and indexing pipeline designed to organize, inspect, and manage a large personal photo archive stored in a dedicated Google Drive folder tree.

### Key Capabilities

- **Public Library Statistics (`photo-gc.web.app`)**: Unauthenticated visitors can view pre-aggregated statistics about the photo library (total photo count, storage footprint, breakdown by year and file type, and last sync timestamp) without exposing private photos or filenames.
- **Authenticated Photo Management**: Signing in unlocks the full management workspace to browse folders, search and filter photos, assign categories and tags, and queue or execute file moves.
- **Firebase Spark Plan Native**: Built to run entirely within Firebase's free Spark tier (Firebase Hosting, Firebase Authentication, and Cloud Firestore) without requiring Blaze billing or Cloud Functions.
- **Two-Tier Google Drive Access**:
  - **Phase 1 (Service Account)**: Dedicated Google Cloud Service Account granted access to the root photo folder and subfolders for indexing and metadata sync.
  - **Phase 2+ (`kreier.sync@gmail.com`)**: Dedicated Google account via OAuth2 for file creation, cross-folder moves, and write operations not supported by service accounts on personal Drive.

## Architecture & Decisions

All key architectural choices are documented as Architecture Decision Records (ADRs):

- [ADR Index](adr/README.md)
- [ADR-0001: Firebase Spark Plan Architecture](adr/0001-firebase-spark-plan-architecture.md)
- [ADR-0002: Google Drive Service Account and Dedicated Sync Account](adr/0002-google-drive-service-account-and-sync-account.md)
- [ADR-0003: Public Library Statistics and Authenticated Workspace](adr/0003-public-stats-and-authenticated-workspace.md)
- [ADR-0004: Quota-Aware Firestore Data Model for 100k+ Photos](adr/0004-firestore-data-model-for-100k-photos.md)

## Roadmap

1. **Foundation & Docs** *(Current)*: Repository structure, ADRs, Firebase Spark configuration, and GitHub Pages documentation.
2. **Drive Indexer (Service Account)**: Incremental scanner that indexes the shared Google Drive folder tree and writes `stats/library`, `folders/`, and `photos/` to Firestore.
3. **Public Stats & Auth UI (`photo-gc.web.app`)**: Static SPA on Firebase Hosting showing public stats and gated photo organization tools.
4. **Write & Move Operations (`kreier.sync@gmail.com`)**: OAuth2 worker/integration for moving, categorizing, and creating files in Google Drive.
