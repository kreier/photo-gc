# photo-gc

![GitHub License](https://img.shields.io/github/license/kreier/photo-gc)
![GitHub Release](https://img.shields.io/github/v/release/kreier/photo-gc)

Manage a 100k+ photo collection in Google Drive with [photo-gc.web.app](https://photo-gc.web.app) on **Firebase (Blaze plan)** and **Google Cloud**.

## Overview

`photo-gc` indexes a dedicated Google Drive folder (and its subfolders) and provides a fast web interface for inspecting and organizing a large personal photo archive:

- **Public Dashboard (`photo-gc.web.app`)**: Anyone can view high-level, pre-aggregated statistics of the photo library (total photo count, folder/year distribution, file types, total size, and last sync time) without signing in.
- **Authenticated Workspace**: After signing in via Firebase Authentication (restricted to authorized accounts), users can browse, search, categorize, tag, and queue/execute move and organization actions on photos.

## Architecture & Constraints

- **Firebase Blaze Plan (with Spark-style quota discipline)**: Uses Firebase Hosting, Firebase Auth, Cloud Firestore, Cloud Storage (for private `thumbs/{sha256}.webp`), and 2nd-gen Cloud Functions for on-demand thumbnail generation while keeping public dashboard loads to a single Firestore read (`stats/library`). See [ADR-0007](docs/adr/0007-firebase-blaze-plan-and-thumbnail-pipeline.md).
- **Two-Tier Google Drive Access**:
  1. **Service Account** (initial): Granted access to the dedicated Google Drive photo folder and subfolders for indexing and metadata sync.
  2. **Dedicated Account (`kreier.sync@gmail.com`)** (later versions): Used via OAuth2 for file creation, moves, and write operations that Google Drive service accounts cannot perform on personal Drive folders.
- **Quota-Aware Firestore Design**: Pre-aggregated stats documents (`stats/library`) keep public dashboard loads to a single Firestore read.

See the [Architecture Decision Records](docs/adr/README.md) and the [Project Documentation](docs/index.md) for full details.

## Repository Structure

```text
├── .github/workflows/
│   ├── pages.yml               # Builds and deploys docs/ to GitHub Pages
│   └── scan.yml                # Manual Drive scan workflow (counts/full/incremental/queue)
├── docs/
│   ├── _config.yml             # Jekyll configuration for GitHub Pages
│   ├── index.md                # Project documentation home
│   └── adr/                    # Architecture Decision Records
│       ├── README.md
│       ├── 0000-adr-template.md
│       ├── 0001-firebase-spark-plan-architecture.md
│       ├── 0002-google-drive-service-account-and-sync-account.md
│       ├── 0003-public-stats-and-authenticated-workspace.md
│       ├── 0004-firestore-data-model-for-100k-photos.md
│       ├── 0005-photo-file-version-firestore-model.md
│       ├── 0006-drive-metadata-and-preview-access.md
│       ├── 0007-firebase-blaze-plan-and-thumbnail-pipeline.md
│       ├── 0008-canonical-archive-quarantine-and-tombstone-ledger.md
│       └── 0009-burst-stacks-curation-and-cloud-photo-export.md
├── functions/                  # Node.js 24 Cloud Functions (sharp WebP thumbnails + backfill)
├── src/photo_gc/               # Python Google Drive indexer, scan queue & safe ops worker
├── tests/                      # Synthetic unittest suite (no real Drive required)
├── public/                     # Static frontend deployed to photo-gc.web.app
├── AGENTS.md                   # Instructions for AI coding agents
├── CHANGELOG.md                # Release history and notable changes
├── pyproject.toml              # Python packaging & optional Drive/Firebase extras
├── requirements.txt            # Convenience dependencies for local Drive/Firebase sync
├── .env.example                # Example environment variables for local sync/dev
├── .firebaserc                 # Firebase project alias (photo-gc)
├── firebase.json               # Firebase Hosting, Firestore, Storage & Functions config
├── firestore.indexes.json      # Firestore composite indexes
├── firestore.rules             # Firestore security rules (public stats/library only)
├── storage.rules               # Cloud Storage security rules (private allowlisted thumbs)
└── README.md
```

## Getting Started

1. **Copy environment template**:
   ```bash
   cp .env.example .env
   ```
2. **Configure Google Drive access**:
   - Create a Google Cloud Service Account and share your dedicated Google Drive photo folder with its email address.
   - Store the key locally (never commit it; `*service-account*.json` is gitignored).
3. **Configure Firebase**:
   - Ensure you have access to the `photo-gc` Firebase project (`firebase login`).
   - Deploy security rules and hosting when ready:
     ```bash
     firebase deploy --only firestore:rules,hosting
     ```

## License

See [LICENSE](LICENSE).
