# ADR-0003: Public Library Statistics and Authenticated Workspace

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

`photo-gc.web.app` should showcase high-level statistics of the photo library to any visitor without requiring login, while keeping the actual photo collection, folder structure, and management tools private and restricted to authorized users.

## Decision

1. **Public Surface (Unauthenticated):**
   - Visitors to `photo-gc.web.app` can view a public statistics dashboard powered by a single pre-aggregated Firestore document (`stats/library`).
   - Exposed fields are strictly aggregate metrics: total photo count, total size in bytes, counts by year/decade, counts by MIME type/extension, top-level category summary, and `lastSyncedAt`.
   - No individual filenames, Google Drive file IDs, thumbnails, or personal folder paths are readable without authentication.

2. **Authenticated Workspace (Firebase Auth + Allowlist):**
   - Users sign in via Firebase Authentication (e.g., Google Sign-In).
   - `firestore.rules` restricts read/write access on `photos/**`, `folders/**`, `categories/**`, and `operations/**` to authenticated users whose email matches an explicit allowlist (e.g., owner and `kreier.sync@gmail.com`).
   - Authenticated users gain access to photo browsing, search/filtering, categorization, tagging, and move/organization actions.

## Consequences

- **Privacy by default:** Unauthenticated visitors cannot enumerate files or access Drive IDs.
- **Minimal public read cost:** Every anonymous visit consumes only **1 Firestore read** (`stats/library`), protecting Spark plan quotas from traffic spikes.
- **Simple authorization:** An email allowlist in `firestore.rules` avoids complex RBAC infrastructure while keeping the personal library secure.
