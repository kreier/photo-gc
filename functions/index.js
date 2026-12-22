"use strict";

const admin = require("firebase-admin");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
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

    const thumbPath = resolveThumbPath(driveFileId, doc.sha256);
    const bucket = storage.bucket();
    const thumbFile = bucket.file(thumbPath);

    // Return cached thumbnail metadata if another duplicate/request already built it.
    const [exists] = await thumbFile.exists();
    if (exists) {
      if (doc.thumbPath !== thumbPath || doc.thumbStatus !== "ready") {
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

    try {
      const drive = await getDriveClient();
      const response = await drive.files.get(
        {
          fileId: driveFileId,
          alt: "media",
          supportsAllDrives: true,
        },
        { responseType: "arraybuffer" }
      );

      const inputBuffer = Buffer.from(response.data);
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

      await thumbFile.save(webpBuffer, {
        contentType: "image/webp",
        resumable: false,
        metadata: {
          cacheControl: "private, max-age=31536000, immutable",
        },
      });

      await fileRef.set(
        {
          thumbPath,
          thumbStatus: "ready",
          thumbWidth: info.width,
          thumbHeight: info.height,
          thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return {
        status: "ready",
        thumbPath,
        width: info.width,
        height: info.height,
        cached: false,
      };
    } catch (err) {
      await fileRef.set(
        {
          thumbStatus: "error",
          thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      throw new HttpsError(
        "internal",
        `Thumbnail generation failed: ${err && err.message ? err.message : "unknown error"}`
      );
    }
  }
);
