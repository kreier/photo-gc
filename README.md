# photo-gc

Manage a 100k+ photo collection in Google Drive with [photo-gc.web.app](https://photo-gc.web.app) on **Firebase (Spark plan)** and **Google Cloud**.

## Overview

`photo-gc` indexes a dedicated Google Drive folder (and its subfolders) and provides a fast web interface for inspecting and organizing a large personal photo archive:

- **Public Dashboard (`photo-gc.web.app`)**: Anyone can view high-level, pre-aggregated statistics of the photo library (total photo count, folder/year distribution, file types, total size, and last sync time) without signing in.
- **Authenticated Workspace**: After signing in via Firebase Authentication (restricted to authorized accounts), users can browse, search, categorize, tag, and queue/execute move and organization actions on photos.

## Architecture & Constraints

- **Firebase Spark Plan**: Runs on Firebase Hosting, Firebase Auth, and Cloud Firestore without requiring Blaze billing or Cloud Functions.
- **Two-Tier Google Drive Access**:
  1. **Service Account** (initial): Granted access to the dedicated Google Drive photo folder and subfolders for indexing and metadata sync.
  2. **Dedicated Account (`kreier.sync@gmail.com`)** (later versions): Used via OAuth2 for file creation, moves, and write operations that Google Drive service accounts cannot perform on personal Drive folders.
- **Quota-Aware Firestore Design**: Pre-aggregated stats documents (`stats/library`) keep public dashboard loads to a single Firestore read.

See the [Architecture Decision Records](docs/adr/README.md) and the [Project Documentation](docs/index.md) for full details.

## Repository Structure

```text
├── .github/workflows/
│   └── pages.yml               # Builds and deploys docs/ to GitHub Pages
├── docs/
│   ├── _config.yml             # Jekyll configuration for GitHub Pages
│   ├── index.md                # Project documentation home
│   └── adr/                    # Architecture Decision Records
│       ├── README.md
│       ├── 0000-adr-template.md
│       ├── 0001-firebase-spark-plan-architecture.md
│       ├── 0002-google-drive-service-account-and-sync-account.md
│       ├── 0003-public-stats-and-authenticated-workspace.md
│       └── 0004-firestore-data-model-for-100k-photos.md
├── AGENTS.md                   # Instructions for AI coding agents
├── .env.example                # Example environment variables for local sync/dev
├── .firebaserc                 # Firebase project alias (photo-gc)
├── firebase.json               # Firebase Hosting & Firestore configuration
├── firestore.indexes.json      # Firestore composite indexes
├── firestore.rules             # Security rules (public stats, private library)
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
