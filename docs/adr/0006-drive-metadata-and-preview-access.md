# ADR-0006: Google Drive Metadata Indexing, Exact GPS Storage, and Browser Previews

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

In `kreier/bilder`, indexing a local NAS requires streaming every file from disk to compute SHA-256 hashes, parsing EXIF tags locally, and generating local thumbnails. In `photo-gc`, the library resides in Google Drive and the web app runs on Firebase Hosting (Spark plan, no Cloud Functions, limited hosting bandwidth).

We also want to preserve exact GPS coordinates (when present in camera EXIF) to support future location, history, diary, and people-in-place features, while keeping all personal metadata strictly private.

## Decision

1. **Use Drive API v3 server-computed metadata first (zero byte downloads):**
   - Request `id`, `name`, `parents`, `mimeType`, `fileExtension`, `size`, `sha256Checksum`, `md5Checksum`, `headRevisionId`, `createdTime`, `modifiedTime`, `trashed`, `imageMediaMetadata`, and `videoMediaMetadata` in batches of `pageSize=1000`.
   - Use Drive's `sha256Checksum` as the authoritative exact-content hash for binary files. If `sha256Checksum` is absent (e.g., Google-native documents or rare unhashed objects), record the item as a `Finding` rather than crashing or inventing a hash.
   - Track `takenAtSource` (`"exif"` | `"createdTime"` | `"modifiedTime"`) so date provenance is explicit.

2. **Store exact GPS coordinates in private Firestore records only:**
   - Extract `imageMediaMetadata.location` (`latitude`, `longitude`, and optional `altitude`) into `files/{driveFileId}.gps` and set `hasGps: true`.
   - Never expose GPS coordinates, location clusters, filenames, paths, or Drive IDs in `stats/library` or in this public Git repository.
   - `firestore.rules` restricts `files/{driveFileId}` reads and writes strictly to allowlisted accounts.

3. **Zero-OAuth browser previews (no full-Drive scope requested):**
   - Google Drive does not offer a single-folder `drive.readonly` OAuth scope for user sign-in (`drive.readonly` grants read access to the entire personal Drive).
   - Therefore, `photo-gc.web.app` requests **basic Firebase Sign-In only** (email/identity — zero Google Drive OAuth permissions).
   - Inside the authenticated File Detail Drawer, previews embed Google Drive's standard `/file/d/{id}/preview` iframe alongside an **Open in Google Drive** link, relying strictly on the user's normal browser session with zero Firebase Hosting bandwidth.
   - *(Updated by [ADR-0007](0007-firebase-blaze-plan-and-thumbnail-pipeline.md)):* Following the upgrade to Firebase Blaze, inline grid thumbnails will be generated server-side and cached in private Cloud Storage at `thumbs/{sha256}.webp`, keeping zero-OAuth Drive sign-in intact while retaining `/file/d/{id}/preview` and **Open in Google Drive** as fallbacks for originals and unprocessed items.
   - Never commit or host real catalog snapshots (JSON/SQLite) in `public/` or GitHub Pages.

## Consequences

- **Ultra-fast, low-bandwidth indexing:** Listing 3,260 images in `raw/S24/` takes ~4 Drive API calls and downloads zero image bytes.
- **Ready for future geo/diary features:** Exact private coordinates are captured from day one without modifying original files.
- **Deeper metadata deferred:** Fields Drive does not expose (e.g., XMP keywords, MakerNotes, perceptual hashes) require a future out-of-band worker that selectively downloads files or thumbnails.
