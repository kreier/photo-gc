"use strict";

const admin = require("firebase-admin");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { google } = require("googleapis");
const sharp = require("sharp");

admin.initializeApp();

const db = admin.firestore();
const storage = admin.storage();

// Keep in sync with firestore.rules and storage.rules (ADR-0007).
const ALLOWED_EMAILS = new Set([
  "kreier.sync@gmail.com",
  "matthias.kreier@gmail.com",
]);

const THUMB_MAX_EDGE = 400;
const THUMB_WEBP_QUALITY = 78;
const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;

let driveClientPromise = null;

async function getDriveClient() {
  if (!driveClientPromise) {
    driveClientPromise = (async () => {
      const auth = new google.auth.GoogleAuth({
        scopes: [DRIVE_READONLY_SCOPE],
      });
      return google.drive({ version: "v3", auth });
    })();
  }
  return driveClientPromise;
}

function assertAuthorized(request) {
  const token = request.auth && request.auth.token;
  if (!token || token.email_verified !== true) {
    throw new HttpsError("unauthenticated", "Verified Firebase sign-in required.");
  }
  if (!ALLOWED_EMAILS.has(token.email)) {
    throw new HttpsError("permission-denied", "Account is not authorized.");
  }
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

/**
 * Prefer Drive's server-generated thumbnailLink (=s800) because:
 * 1. It is ~10-20x smaller than downloading full camera originals (much faster).
 * 2. Google decodes HEIC/HEIF server-side into JPEG/PNG, avoiding libheif codec limits.
 * Falls back to `alt=media` when Drive has not generated a thumbnailLink yet.
 */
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
  } catch (err) {
    logger.warn("thumbnailLink fetch failed, falling back to alt=media", {
      driveFileId,
      error: err && err.message ? err.message : String(err),
    });
  }

  if (isHeicMime(mimeType)) {
    throw new Error(
      "Google Drive has no server-side thumbnail available for this HEIC/HEIF file yet."
    );
  }

  const response = await drive.files.get(
    {
      fileId: driveFileId,
      alt: "media",
      supportsAllDrives: true,
    },
    { responseType: "arraybuffer" }
  );
  return { buffer: Buffer.from(response.data), source: "drive_media" };
}

/**
 * Generates (or returns cached) a content-addressed WebP thumbnail in private
 * Cloud Storage at `thumbs/{sha256}.webp` and records pointer metadata on
 * `files/{driveFileId}`.
 *
 * The browser fetches the thumbnail bytes directly via Firebase Storage SDK
 * under `storage.rules` (allowlist-only). No public URL or Drive OAuth scope
 * is exposed.
 */
exports.getOrCreateThumbnail = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 60,
    maxInstances: 10,
  },
  async (request) => {
    assertAuthorized(request);

    const driveFileId =
      request.data && typeof request.data.driveFileId === "string"
        ? request.data.driveFileId.trim()
        : "";
    if (!DRIVE_ID_RE.test(driveFileId)) {
      throw new HttpsError("invalid-argument", "Valid driveFileId is required.");
    }

    const fileRef = db.collection("files").doc(driveFileId);
    const snap = await fileRef.get();
    if (!snap.exists) {
      throw new HttpsError("not-found", "File record not found in catalog.");
    }

    const doc = snap.data() || {};
    const mimeType = String(doc.mimeType || "");
    if (!mimeType.startsWith("image/")) {
      throw new HttpsError(
        "failed-precondition",
        `Unsupported MIME type for thumbnail generation: ${mimeType || "unknown"}`
      );
    }

    let step = "storage_check";
    try {
      const thumbPath = resolveThumbPath(driveFileId, doc.sha256);
      const bucket = storage.bucket();
      const thumbFile = bucket.file(thumbPath);

      // Return cached thumbnail metadata if another duplicate/request already built it.
      const [exists] = await thumbFile.exists();
      if (exists) {
        if (doc.thumbPath !== thumbPath || doc.thumbStatus !== "ready") {
          step = "firestore_update_cached";
          await fileRef.set(
            {
              thumbPath,
              thumbStatus: "ready",
              thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
        return {
          status: "ready",
          thumbPath,
          width: doc.thumbWidth || null,
          height: doc.thumbHeight || null,
          cached: true,
        };
      }

      step = "drive_download";
      const drive = await getDriveClient();
      const { buffer: inputBuffer, source: thumbSource } = await downloadSourceImage(
        drive,
        driveFileId,
        mimeType
      );

      step = "sharp_resize";
      const { data: webpBuffer, info } = await sharp(inputBuffer)
        .rotate() // Respect EXIF orientation.
        .resize({
          width: THUMB_MAX_EDGE,
          height: THUMB_MAX_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: THUMB_WEBP_QUALITY })
        .toBuffer({ resolveWithObject: true });

      step = "storage_upload";
      await thumbFile.save(webpBuffer, {
        contentType: "image/webp",
        resumable: false,
        metadata: {
          cacheControl: "private, max-age=31536000, immutable",
        },
      });

      step = "firestore_update";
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

      return {
        status: "ready",
        thumbPath,
        thumbSource,
        width: info.width,
        height: info.height,
        cached: false,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error("getOrCreateThumbnail failed", {
        driveFileId,
        mimeType,
        step,
        error: msg,
        code: err && err.code,
      });
      await fileRef
        .set(
          {
            thumbStatus: "error",
            thumbErrorStep: step,
            thumbError: msg.slice(0, 300),
            thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
          },
          { merge: true }
        )
        .catch(() => {});

      const isUnsupportedFormat =
        step === "sharp_resize" &&
        /heic|heif|unsupported image format|bad seek/i.test(msg);
      if (isUnsupportedFormat) {
        throw new HttpsError(
          "failed-precondition",
          `Unsupported image format (${mimeType}) for sharp decoder.`,
          { step, reason: msg.slice(0, 200) }
        );
      }

      throw new HttpsError(
        "failed-precondition",
        `Thumbnail failed at ${step}: ${msg.slice(0, 200)}`,
        { step, reason: msg.slice(0, 200) }
      );
    }
  }
);
