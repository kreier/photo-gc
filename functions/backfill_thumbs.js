"use strict";

/**
 * Resumable bulk thumbnail backfill for photo-gc (ADR-0007).
 *
 * Uses Drive API v3 `thumbnailLink` (=s800) first (fast + handles HEIC/HEIF),
 * normalizes to private content-addressed WebP thumbnails at `thumbs/{sha256}.webp`
 * in Cloud Storage, and writes metadata back to `files/{driveFileId}`.
 *
 * Usage (from repo root or functions/):
 *   node functions/backfill_thumbs.js [--concurrency 8] [--limit 500] [--dry-run] [--retry-errors]
 *
 * Auth:
 *   Uses GOOGLE_APPLICATION_CREDENTIALS (e.g., indexer@photo-gc.iam.gserviceaccount.com key)
 *   or Application Default Credentials (`gcloud auth application-default login`).
 */

const admin = require("firebase-admin");
const { google } = require("googleapis");
const sharp = require("sharp");

const THUMB_MAX_EDGE = 400;
const THUMB_WEBP_QUALITY = 78;
const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const DEFAULT_PROJECT_ID =
  process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || "photo-gc";
const DEFAULT_BUCKET = process.env.STORAGE_BUCKET || "photo-gc.firebasestorage.app";

function parseArgs(argv) {
  const opts = {
    concurrency: 8,
    limit: 0,
    dryRun: false,
    retryErrors: false,
    projectId: DEFAULT_PROJECT_ID,
    bucket: DEFAULT_BUCKET,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--retry-errors") opts.retryErrors = true;
    else if (arg === "--concurrency") opts.concurrency = Math.max(1, Number(argv[++i]) || 8);
    else if (arg === "--limit") opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === "--project") opts.projectId = String(argv[++i] || DEFAULT_PROJECT_ID);
    else if (arg === "--bucket") opts.bucket = String(argv[++i] || DEFAULT_BUCKET);
  }
  return opts;
}

function resolveThumbPath(driveFileId, sha256) {
  if (typeof sha256 === "string" && SHA256_HEX_RE.test(sha256)) {
    return `thumbs/${sha256.toLowerCase()}.webp`;
  }
  return `thumbs/id-${driveFileId}.webp`;
}

function isHeicMime(mimeType) {
  return /^image\/hei[cf]/i.test(String(mimeType || ""));
}

async function downloadSourceImage(drive, driveFileId, mimeType) {
  try {
    const meta = await drive.files.get({
      fileId: driveFileId,
      fields: "thumbnailLink",
      supportsAllDrives: true,
    });
    const rawLink = meta && meta.data && meta.data.thumbnailLink;
    if (rawLink) {
      const sizedLink = rawLink.replace(/=s\d+$/, "=s800");
      const resp = await fetch(sizedLink);
      if (resp.ok) {
        const arr = await resp.arrayBuffer();
        if (arr.byteLength > 0) {
          return { buffer: Buffer.from(arr), source: "drive_thumbnail" };
        }
      }
    }
  } catch (_err) {
    // Fall back to alt=media for non-HEIC images.
  }

  if (isHeicMime(mimeType)) {
    throw new Error("No Drive server-side thumbnail available for HEIC/HEIF file.");
  }

  const response = await drive.files.get(
    { fileId: driveFileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer" }
  );
  return { buffer: Buffer.from(response.data), source: "drive_media" };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log("photo-gc thumbnail backfill starting:", opts);

  admin.initializeApp({
    projectId: opts.projectId,
    storageBucket: opts.bucket,
  });
  const db = admin.firestore();
  const bucket = admin.storage().bucket(opts.bucket);

  const auth = new google.auth.GoogleAuth({ scopes: [DRIVE_READONLY_SCOPE] });
  const drive = google.drive({ version: "v3", auth });

  // Scan present image files in pages of 500 to keep memory bounded.
  const candidates = [];
  let lastDoc = null;
  let scanned = 0;

  while (true) {
    let q = db
      .collection("files")
      .orderBy(admin.firestore.FieldPath.documentId())
      .limit(500);
    if (lastDoc) q = q.startAfter(lastDoc);

    const snap = await q.get();
    if (snap.empty) break;

    for (const doc of snap.docs) {
      scanned++;
      const data = doc.data() || {};
      if (data.state !== "present") continue;
      const mimeType = String(data.mimeType || "");
      if (!mimeType.startsWith("image/")) continue;
      if (data.thumbStatus === "ready" && data.thumbPath) continue;
      if (data.thumbStatus === "error" && !opts.retryErrors) continue;

      candidates.push({
        id: doc.id,
        driveFileId: data.driveFileId || doc.id,
        sha256: data.sha256 || null,
        mimeType,
        name: data.name || doc.id,
      });
      if (opts.limit > 0 && candidates.length >= opts.limit) break;
    }

    if (opts.limit > 0 && candidates.length >= opts.limit) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }

  console.log(`Scanned ${scanned} present files. Queued ${candidates.length} image(s) for thumbnails.`);
  if (opts.dryRun || candidates.length === 0) {
    if (opts.dryRun && candidates.length > 0) {
      console.log("Sample:", candidates.slice(0, 5));
    }
    return;
  }

  const readyPaths = new Map(); // thumbPath -> { width, height }
  const stats = { created: 0, cached: 0, errors: 0, done: 0 };
  const startedAt = Date.now();
  let stopped = false;

  process.on("SIGINT", () => {
    console.log("\nReceived SIGINT — finishing in-flight items and exiting...");
    stopped = true;
  });

  async function processOne(item) {
    const thumbPath = resolveThumbPath(item.driveFileId, item.sha256);
    const fileRef = db.collection("files").doc(item.id);
    const thumbFile = bucket.file(thumbPath);

    try {
      // Deduplicate against earlier files processed in this run.
      if (readyPaths.has(thumbPath)) {
        const info = readyPaths.get(thumbPath);
        await fileRef.set(
          {
            thumbPath,
            thumbStatus: "ready",
            thumbWidth: info.width || null,
            thumbHeight: info.height || null,
            thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        stats.cached++;
        return;
      }

      const [exists] = await thumbFile.exists();
      if (exists) {
        readyPaths.set(thumbPath, { width: null, height: null });
        await fileRef.set(
          {
            thumbPath,
            thumbStatus: "ready",
            thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        stats.cached++;
        return;
      }

      const { buffer: inputBuffer, source: thumbSource } = await downloadSourceImage(
        drive,
        item.driveFileId,
        item.mimeType
      );

      const { data: webpBuffer, info } = await sharp(inputBuffer)
        .rotate()
        .resize({
          width: THUMB_MAX_EDGE,
          height: THUMB_MAX_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: THUMB_WEBP_QUALITY })
        .toBuffer({ resolveWithObject: true });

      await thumbFile.save(webpBuffer, {
        contentType: "image/webp",
        resumable: false,
        metadata: {
          cacheControl: "private, max-age=31536000, immutable",
        },
      });

      readyPaths.set(thumbPath, { width: info.width, height: info.height });
      await fileRef.set(
        {
          thumbPath,
          thumbStatus: "ready",
          thumbSource,
          thumbWidth: info.width,
          thumbHeight: info.height,
          thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      stats.created++;
    } catch (err) {
      stats.errors++;
      const msg = err && err.message ? err.message : String(err);
      console.error(`ERROR ${item.name} (${item.driveFileId}): ${msg}`);
      await fileRef
        .set(
          {
            thumbStatus: "error",
            thumbError: msg.slice(0, 300),
            thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
        .catch(() => {});
    } finally {
      stats.done++;
      if (stats.done % 25 === 0 || stats.done === candidates.length) {
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        const rate = (stats.done / Math.max(0.1, elapsed)).toFixed(1);
        console.log(
          `[${stats.done}/${candidates.length}] created=${stats.created} cached=${stats.cached} errors=${stats.errors} (${rate}/s, ${elapsed}s)`
        );
      }
    }
  }

  let cursor = 0;
  async function worker() {
    while (!stopped && cursor < candidates.length) {
      const idx = cursor++;
      await processOne(candidates[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(opts.concurrency, candidates.length) }, () =>
    worker()
  );
  await Promise.all(workers);

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `Backfill finished in ${elapsed}s: created=${stats.created} cached=${stats.cached} errors=${stats.errors} total=${stats.done}`
  );
}

main().catch((err) => {
  console.error("Fatal backfill error:", err);
  process.exit(1);
});
