# Architecture Decision Records (ADRs)

This directory contains the Architecture Decision Records for `photo-gc`.

| ID | Title | Status |
| --- | --- | --- |
| [0000](0000-adr-template.md) | ADR Template | Reference |
| [0001](0001-firebase-spark-plan-architecture.md) | Firebase Spark Plan Architecture | Superseded by [0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md) |
| [0002](0002-google-drive-service-account-and-sync-account.md) | Google Drive Service Account and Dedicated Sync Account (`kreier.sync@gmail.com`) | Accepted |
| [0003](0003-public-stats-and-authenticated-workspace.md) | Public Library Statistics and Authenticated Workspace | Accepted |
| [0004](0004-firestore-data-model-for-100k-photos.md) | Quota-Aware Firestore Data Model for 100k+ Photos | Superseded by [0005](0005-photo-file-version-firestore-model.md) |
| [0005](0005-photo-file-version-firestore-model.md) | Lazy Photo-File-Version Firestore Data Model | Accepted |
| [0006](0006-drive-metadata-and-preview-access.md) | Google Drive Metadata Indexing, Exact GPS Storage, and Browser Previews | Accepted *(preview note updated by [0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md))* |
| [0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md) | Firebase Blaze Plan, Cloud Storage, and Thumbnail Pipeline | Accepted |
| [0008](0008-canonical-archive-quarantine-and-tombstone-ledger.md) | Multi-Zone Canonical Archive, DS216+II Sync, Quarantine, and Deletion Tombstone Ledger | Accepted |
| [0009](0009-burst-stacks-curation-and-cloud-photo-export.md) | Burst Stacks, Curation Picks, and Selective Export to iCloud & Google Photos | Accepted |
| [0010](0010-event-folders-readme-frontmatter-and-visibility-tiers.md) | Event Folder Naming, `README.md` Frontmatter, `catalog.json` & Visibility Tiers | Accepted |
| [0011](0011-sqlite-catalog-snapshot-and-similarity-hashing.md) | Local SQLite Catalog Snapshot, Append-Only Transfer/Change Log & Perceptual Similarity Hashing | Accepted |
