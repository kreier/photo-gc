# ADR-0001: Firebase Spark Plan Architecture

- **Status:** Superseded by [ADR-0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md)
- **Date:** 2026-12-21

## Context

`photo-gc` will be hosted at `https://photo-gc.web.app` to manage a 100k+ photo collection stored in Google Drive. The project must run on the **Firebase Spark (free) plan** without upgrading to the pay-as-you-go Blaze plan.

On the Spark plan:
- **Included:** Firebase Hosting, Firebase Authentication, and Cloud Firestore (1 GiB storage, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day).
- **Not included:** Cloud Functions for Firebase (Node.js 20+ / 2nd gen require Blaze billing).

## Decision

1. **Static Web App + Direct Firestore Access:** The frontend deployed to `photo-gc.web.app` is a static single-page application (SPA) using Firebase Hosting, Firebase Authentication, and the Firestore Web SDK.
2. **Out-of-Band Sync & Drive Workers:** Because Firebase Cloud Functions are unavailable on the Spark plan, Google Drive scanning, metadata indexing, and batch write operations are executed out-of-band (e.g., via local CLI scripts, scheduled GitHub Actions workflows, or a free-tier Google Cloud compute/Cloud Run job) that authenticate to Google Drive and write indexed metadata and pre-aggregated statistics to Firestore.
3. **Client-Queued Operations:** Authenticated users in the web app can queue organization tasks (moves, categorization, tag updates) in Firestore (`operations/`), which are either executed client-side when authorized or processed by the sync worker.

## Consequences

- **Zero Firebase billing risk:** The app remains strictly within the Spark free tier.
- **No server-side Firebase triggers:** Real-time Drive-to-Firestore webhooks cannot run inside Firebase Functions; sync is periodic or user-triggered via external workers.
- **Quota discipline required:** All frontend queries and sync batches must respect the 50k reads/day and 20k writes/day Firestore limits.
