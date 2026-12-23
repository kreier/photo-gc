"use strict";

const admin = require("firebase-admin");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { google } = require("googleapis");
const sharp = require("sharp");
const crypto = require("crypto");
const {
  GOOGLE_FOLDER_MIME,
  DEFAULT_EXCLUDE_PATTERNS,
  COUNTS_FILE_FIELDS,
  FULL_FILE_FIELDS,
  classifyDriveItem,
  extractTechnicalMetadata,
  computeFolderMap,
  computeCountsResult,
  computeDuplicateGroups,
  computeFullPublicStats,
} = require("./scanner");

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

// --- Native Blaze-Plan Drive Scanning (Cloud Functions 2nd gen) ---

const FUNCTION_SCANNER_VERSION = "0.8.0-fn";
const FIRESTORE_BATCH_LIMIT = 450;

function makeRunId(prefix) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const rand = crypto.randomBytes(3).toString("hex");
  return `${prefix}_${stamp}_${rand}`;
}

function stableFindingId(rootId, driveFileId) {
  return crypto
    .createHash("sha256")
    .update(`${rootId}::finding::${driveFileId}`, "utf8")
    .digest("hex")
    .slice(0, 20);
}

async function resolveScanRoot(requestedRootId) {
  const rootId = typeof requestedRootId === "string" && requestedRootId.trim()
    ? requestedRootId.trim()
    : "primary";

  let snap = await db.collection("scanRoots").doc(rootId).get();
  if (!snap.exists) {
    const first = await db.collection("scanRoots").limit(1).get();
    if (first.empty) {
      throw new HttpsError(
        "failed-precondition",
        "No scan root configured in Firestore (scanRoots). Add a root with driveFolderId or run an initial CLI scan."
      );
    }
    snap = first.docs[0];
  }
  const data = snap.data() || {};
  const driveFolderId = data.driveFolderId || (data.config && data.config.driveFolderId);
  if (!driveFolderId) {
    throw new HttpsError(
      "failed-precondition",
      `scanRoots/${snap.id} is missing driveFolderId.`
    );
  }
  return {
    rootId: data.rootId || snap.id,
    driveFolderId: String(driveFolderId),
    config: data.config || {},
    configHash: data.configHash || "",
  };
}

async function listFolderChildren(drive, folderId, fields) {
  const results = [];
  let pageToken = null;
  const query = `'${folderId}' in parents and trashed = false`;

  do {
    const resp = await drive.files.list({
      q: query,
      pageSize: 1000,
      fields: `nextPageToken,files(${fields})`,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageToken: pageToken || undefined,
    });
    const batch = (resp && resp.data && resp.data.files) || [];
    results.push(...batch);
    pageToken = (resp && resp.data && resp.data.nextPageToken) || null;
  } while (pageToken);

  return results;
}

async function walkDriveTree(drive, rootFolderId, fields, { onFolderScanned } = {}) {
  const items = [];
  const errors = [];
  const queue = [{ id: rootFolderId, prefix: "" }];
  const visited = new Set([rootFolderId]);
  let foldersScanned = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    let children;
    try {
      children = await listFolderChildren(drive, current.id, fields);
    } catch (err) {
      errors.push({
        folderId: current.id,
        relPath: current.prefix,
        error: err && err.message ? err.message : String(err),
      });
      continue;
    }

    foldersScanned += 1;
    children.sort((a, b) => {
      const na = String(a.name || "").toLowerCase();
      const nb = String(b.name || "").toLowerCase();
      if (na !== nb) return na < nb ? -1 : 1;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });

    for (const raw of children) {
      const name = String(raw.name || "");
      const relPath = current.prefix ? `${current.prefix}/${name}` : name;
      const item = Object.assign({}, raw, {
        name,
        relPath,
        parentId: current.id,
      });
      items.push(item);

      if (item.mimeType === GOOGLE_FOLDER_MIME && !visited.has(item.id)) {
        visited.add(item.id);
        queue.push({ id: item.id, prefix: relPath });
      }
    }

    if (onFolderScanned) {
      await onFolderScanned({
        foldersScanned,
        pendingFolders: queue.length,
        itemsFound: items.length,
      });
    }
  }

  return { items, errors, foldersScanned };
}

async function commitBatchedWrites(ops) {
  let written = 0;
  for (let i = 0; i < ops.length; i += FIRESTORE_BATCH_LIMIT) {
    const chunk = ops.slice(i, i + FIRESTORE_BATCH_LIMIT);
    const batch = db.batch();
    for (const op of chunk) {
      const ref = db.doc(op.path);
      if (op.data === null) {
        batch.delete(ref);
      } else if (op.merge) {
        batch.set(ref, op.data, { merge: true });
      } else {
        batch.set(ref, op.data);
      }
    }
    await batch.commit();
    written += chunk.length;
  }
  return written;
}

async function supersedeStaleRequests(modes, runId, now) {
  try {
    const snap = await db.collection("scanRequests").where("status", "==", "pending").limit(50).get();
    if (snap.empty) return;
    const modeSet = new Set(modes);
    const ops = [];
    for (const doc of snap.docs) {
      const mode = String((doc.data() || {}).mode || "").toLowerCase();
      if (modeSet.has(mode)) {
        ops.push({
          path: `scanRequests/${doc.id}`,
          data: { status: "completed", runId, note: "Completed natively via Cloud Function", updatedAt: now },
          merge: true,
        });
      }
    }
    if (ops.length) await commitBatchedWrites(ops);
  } catch (err) {
    logger.warn("Could not supersede pending scanRequests", { error: err && err.message });
  }
}

/**
 * Fast native folder & file count scan (typically 1-3 seconds).
 * Fetches minimal Drive metadata (no checksums, no EXIF, zero per-file writes),
 * updates `folders/`, `stats/library`, and writes a `scanRuns/{runId}` record.
 */
exports.refreshFolderCounts = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 120,
    maxInstances: 2,
  },
  async (request) => {
    assertAuthorized(request);
    const startedMs = Date.now();
    const root = await resolveScanRoot(request.data && request.data.rootId);
    const runId = makeRunId("cnt");
    const now = new Date().toISOString();

    const drive = await getDriveClient();
    const statsSnap = await db.collection("stats").doc("library").get();
    const existingStats = statsSnap.exists ? statsSnap.data() || {} : {};

    const { items, errors } = await walkDriveTree(drive, root.driveFolderId, COUNTS_FILE_FIELDS);
    if (errors.length && !items.length) {
      throw new HttpsError(
        "failed-precondition",
        `Drive listing failed: ${errors[0].error || "unknown error"}`
      );
    }

    const excludePatterns = Array.isArray(root.config.excludePatterns) && root.config.excludePatterns.length
      ? root.config.excludePatterns
      : DEFAULT_EXCLUDE_PATTERNS;

    const { folderMap, statsLibrary, summary } = computeCountsResult({
      rootFolderId: root.driveFolderId,
      observedItems: items,
      excludePatterns,
      existingStats,
      now,
      scannerVersion: FUNCTION_SCANNER_VERSION,
    });

    const scanStatus = errors.length === 0 ? "completed" : "partial";
    const fullSummary = Object.assign({}, summary, { errors: errors.length });

    const ops = [];
    for (const [folderId, folderDoc] of Object.entries(folderMap)) {
      ops.push({ path: `folders/${folderId}`, data: folderDoc });
    }
    ops.push({ path: "stats/library", data: statsLibrary });
    ops.push({
      path: `scanRuns/${runId}`,
      data: {
        runId,
        rootId: root.rootId,
        mode: "counts",
        status: scanStatus,
        scannerVersion: FUNCTION_SCANNER_VERSION,
        configHash: root.configHash,
        startedAt: now,
        completedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        progress: {
          phase: "completed",
          percent: 100,
          message: `${summary.totalFiles.toLocaleString()} files across ${summary.totalFolders.toLocaleString()} folders`,
        },
        summary: fullSummary,
        errors,
      },
    });

    const writes = await commitBatchedWrites(ops);
    await supersedeStaleRequests(["counts"], runId, now);

    const foldersList = Object.values(folderMap).sort((a, b) =>
      String(a.relPath || "").localeCompare(String(b.relPath || ""))
    );

    return {
      runId,
      status: scanStatus,
      summary: fullSummary,
      stats: statsLibrary,
      folders: foldersList,
      writes,
      elapsedMs: Date.now() - startedMs,
    };
  }
);

/**
 * Native metadata scan with real-time Firestore progress updates on `scanRuns/{runId}`.
 * Indexes years taken, camera make/model, MIME/extension breakdowns, exact private GPS,
 * SHA-256 duplicates, and unclassified findings while preserving manual overrides and
 * cached WebP thumbnail pointers.
 *
 * Uses `maxWrites` safety cap (default 18,000) and a 9-minute 2nd-gen timeout.
 * For 100k+ initial bulk imports, continue using `src/photo_gc/` CLI.
 */
exports.runMetadataScan = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "1GiB",
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async (request) => {
    assertAuthorized(request);
    const startedMs = Date.now();
    const maxWrites = Math.min(
      Math.max(500, Number(request.data && request.data.maxWrites) || 18000),
      50000
    );

    const root = await resolveScanRoot(request.data && request.data.rootId);
    const runId = makeRunId("run");
    const startedAt = new Date().toISOString();
    const runRef = db.collection("scanRuns").doc(runId);

    const updateProgress = async (progress, extra = {}) => {
      await runRef.set(
        Object.assign(
          {
            runId,
            rootId: root.rootId,
            mode: "full",
            status: "running",
            scannerVersion: FUNCTION_SCANNER_VERSION,
            configHash: root.configHash,
            startedAt,
            updatedAt: new Date().toISOString(),
            progress: Object.assign({ updatedAt: new Date().toISOString() }, progress),
          },
          extra
        ),
        { merge: true }
      );
    };

    await updateProgress({
      phase: "listing",
      foldersScanned: 0,
      filesFound: 0,
      filesProcessed: 0,
      filesTotal: 0,
      percent: 5,
      message: "Walking Google Drive folders…",
    });

    try {
      const drive = await getDriveClient();
      let lastProgressAt = 0;

      const { items, errors, foldersScanned } = await walkDriveTree(
        drive,
        root.driveFolderId,
        FULL_FILE_FIELDS,
        {
          onFolderScanned: async ({ foldersScanned: fs, pendingFolders, itemsFound }) => {
            const nowMs = Date.now();
            if (nowMs - lastProgressAt < 800 && pendingFolders > 0) return;
            lastProgressAt = nowMs;
            const totalEst = Math.max(fs + pendingFolders, 1);
            const pct = Math.min(35, 5 + Math.round((fs / totalEst) * 30));
            await updateProgress({
              phase: "listing",
              foldersScanned: fs,
              filesFound: itemsFound,
              filesProcessed: 0,
              filesTotal: itemsFound,
              percent: pct,
              message: `Listing folders (${fs}/${totalEst}) · ${itemsFound.toLocaleString()} items found`,
            });
          },
        }
      );

      if (errors.length && !items.length) {
        throw new Error(`Drive listing failed: ${errors[0].error || "unknown error"}`);
      }

      await updateProgress({
        phase: "loading",
        foldersScanned,
        filesFound: items.length,
        percent: 40,
        message: "Loading existing catalog state…",
      });

      const [existingFilesSnap, existingFindingsSnap, statsSnap] = await Promise.all([
        db.collection("files").where("scanRootId", "==", root.rootId).get(),
        db.collection("findings").where("scanRootId", "==", root.rootId).get(),
        db.collection("stats").doc("library").get(),
      ]);

      const existingFiles = {};
      for (const d of existingFilesSnap.docs) existingFiles[d.id] = d.data() || {};
      const existingFindings = {};
      for (const d of existingFindingsSnap.docs) existingFindings[d.id] = d.data() || {};
      const existingStats = statsSnap.exists ? statsSnap.data() || {} : {};

      const now = new Date().toISOString();
      const observedFolders = [];
      const seenFileIds = new Set();
      const seenFindingIds = new Set();
      const mergedFiles = {};
      for (const [id, doc] of Object.entries(existingFiles)) {
        mergedFiles[id] = Object.assign({}, doc);
      }

      const fileWriteOps = [];
      const findingWriteOps = [];
      let discovered = 0;
      let modified = 0;
      let unchanged = 0;
      let excluded = 0;
      let findingsNew = 0;
      let activeFindingsCount = 0;
      let processed = 0;
      let truncatedByWriteCap = false;

      const totalItems = Math.max(items.length, 1);
      const writeCapForItems = Math.max(100, maxWrites - 500); // Reserve headroom for folders/dups/stats.

      for (const item of items) {
        processed += 1;
        if (item.trashed) continue;

        const cls = classifyDriveItem(item, root.config);
        if (cls.kind === "excluded") {
          excluded += 1;
          continue;
        }
        if (cls.kind === "folder") {
          observedFolders.push(item);
          continue;
        }
        if (cls.kind === "finding") {
          const findingId = stableFindingId(root.rootId, item.id);
          seenFindingIds.add(findingId);
          activeFindingsCount += 1;
          const prevF = existingFindings[findingId];
          if (!prevF || prevF.state !== "current" || prevF.relPath !== item.relPath) {
            if (findingWriteOps.length + fileWriteOps.length < writeCapForItems) {
              findingWriteOps.push({
                path: `findings/${findingId}`,
                data: {
                  findingId,
                  scanRootId: root.rootId,
                  driveFileId: item.id,
                  parentId: item.parentId,
                  relPath: item.relPath,
                  name: item.name,
                  mimeType: item.mimeType,
                  ext: cls.ext,
                  sizeBytes: Number(item.size) || 0,
                  classification: cls.reason,
                  state: "current",
                  classifiedFileId: prevF ? prevF.classifiedFileId || null : null,
                  discoveredAt: prevF ? prevF.discoveredAt || now : now,
                  updatedAt: now,
                  lastScanRunId: runId,
                },
              });
              findingsNew += 1;
            }
          }
          continue;
        }

        // Supported media file.
        seenFileIds.add(item.id);
        const meta = extractTechnicalMetadata(item, cls.ext);
        const sizeBytes = Number(item.size) || 0;
        const prev = existingFiles[item.id];

        if (!prev) {
          const newDoc = Object.assign(
            {
              driveFileId: item.id,
              photoId: item.id,
              scanRootId: root.rootId,
              parentId: item.parentId,
              relPath: item.relPath,
              name: item.name,
              mimeType: item.mimeType,
              ext: cls.ext,
              sizeBytes,
              state: "present",
              sha256: item.sha256Checksum || null,
              md5: item.md5Checksum || null,
              headRevisionId: item.headRevisionId || null,
              createdTime: item.createdTime || null,
              modifiedTime: item.modifiedTime || null,
              currentVersion: 1,
              versionCount: 1,
              versions: [],
              categories: [],
              tags: [],
              manual: {},
              firstSeenAt: now,
              lastSeenAt: now,
              lastScanRunId: runId,
            },
            meta
          );
          mergedFiles[item.id] = newDoc;
          if (fileWriteOps.length + findingWriteOps.length < writeCapForItems) {
            fileWriteOps.push({ path: `files/${item.id}`, data: newDoc });
            discovered += 1;
          } else {
            truncatedByWriteCap = true;
          }
        } else {
          const needsUpdate =
            prev.state !== "present" ||
            prev.relPath !== item.relPath ||
            prev.name !== item.name ||
            prev.parentId !== item.parentId ||
            prev.sha256 !== (item.sha256Checksum || null) ||
            prev.headRevisionId !== (item.headRevisionId || null) ||
            prev.modifiedTime !== (item.modifiedTime || null) ||
            prev.year === undefined ||
            (prev.hasGps && !prev.gps);

          const updatedDoc = Object.assign(
            {},
            prev,
            {
              parentId: item.parentId,
              relPath: item.relPath,
              name: item.name,
              mimeType: item.mimeType,
              ext: cls.ext,
              sizeBytes,
              state: "present",
              sha256: item.sha256Checksum || prev.sha256 || null,
              md5: item.md5Checksum || prev.md5 || null,
              headRevisionId: item.headRevisionId || null,
              modifiedTime: item.modifiedTime || null,
              lastSeenAt: now,
              lastScanRunId: runId,
            },
            meta
          );
          mergedFiles[item.id] = updatedDoc;

          if (needsUpdate) {
            if (fileWriteOps.length + findingWriteOps.length < writeCapForItems) {
              fileWriteOps.push({ path: `files/${item.id}`, data: updatedDoc, merge: true });
              modified += 1;
            } else {
              truncatedByWriteCap = true;
            }
          } else {
            unchanged += 1;
          }
        }

        if (processed % 500 === 0) {
          const pct = Math.min(70, 40 + Math.round((processed / totalItems) * 30));
          await updateProgress({
            phase: "indexing",
            foldersScanned,
            filesFound: items.length,
            filesProcessed: processed,
            filesTotal: items.length,
            percent: pct,
            message: `Analyzing metadata (${processed.toLocaleString()}/${items.length.toLocaleString()}) · ${discovered} new, ${modified} updated`,
          });
        }
      }

      // Mark missing files only on complete, error-free, uncapped scans.
      let missing = 0;
      const allowMissing = errors.length === 0 && !truncatedByWriteCap;
      if (allowMissing) {
        for (const [fid, rec] of Object.entries(existingFiles)) {
          if (rec.state === "present" && !seenFileIds.has(fid)) {
            const missingDoc = Object.assign({}, rec, {
              state: "missing",
              missingSince: now,
              lastScanRunId: runId,
            });
            mergedFiles[fid] = missingDoc;
            if (fileWriteOps.length + findingWriteOps.length < writeCapForItems) {
              fileWriteOps.push({ path: `files/${fid}`, data: missingDoc, merge: true });
              missing += 1;
            }
          }
        }
      }

      await updateProgress({
        phase: "writing",
        foldersScanned,
        filesProcessed: items.length,
        filesTotal: items.length,
        percent: 78,
        message: `Writing ${(fileWriteOps.length + findingWriteOps.length).toLocaleString()} catalog updates…`,
      });

      const folderMap = computeFolderMap({
        rootFolderId: root.driveFolderId,
        observedFolders,
        fileEntries: Object.values(mergedFiles),
        now,
      });

      const duplicateGroups = computeDuplicateGroups(mergedFiles, now);
      const statsLibrary = computeFullPublicStats({
        fileRecords: mergedFiles,
        folderMap,
        activeFindingsCount,
        duplicateGroups,
        existingStats,
        now,
        scannerVersion: FUNCTION_SCANNER_VERSION,
      });

      const allOps = [];
      allOps.push(...fileWriteOps);
      allOps.push(...findingWriteOps);
      for (const [folderId, folderDoc] of Object.entries(folderMap)) {
        allOps.push({ path: `folders/${folderId}`, data: folderDoc });
      }
      for (const [sha, dupDoc] of Object.entries(duplicateGroups)) {
        allOps.push({ path: `duplicateGroups/${sha}`, data: dupDoc });
      }
      allOps.push({ path: "stats/library", data: statsLibrary });

      const written = await commitBatchedWrites(allOps);

      const finalStatus = errors.length === 0 && !truncatedByWriteCap ? "completed" : "partial";
      const summary = {
        discovered,
        modified,
        unchanged,
        missing,
        excluded,
        findings: findingsNew,
        totalFiles: statsLibrary.totalFiles,
        totalFolders: statsLibrary.totalFolders,
        totalBytes: statsLibrary.totalBytes,
        years: Object.keys(statsLibrary.byYear || {}).filter((y) => y !== "unknown").length,
        errors: errors.length,
        writes: written,
        truncatedByWriteCap,
      };

      await runRef.set(
        {
          runId,
          rootId: root.rootId,
          mode: "full",
          status: finalStatus,
          scannerVersion: FUNCTION_SCANNER_VERSION,
          configHash: root.configHash,
          startedAt,
          completedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          progress: {
            phase: "completed",
            foldersScanned,
            filesProcessed: items.length,
            filesTotal: items.length,
            percent: 100,
            message: truncatedByWriteCap
              ? `Partial (${maxWrites.toLocaleString()} write cap reached) — re-run to finish remaining files`
              : `Done · ${statsLibrary.totalFiles.toLocaleString()} files · ${summary.years} years indexed`,
          },
          summary,
          errors,
        },
        { merge: true }
      );

      await supersedeStaleRequests(["full", "counts"], runId, new Date().toISOString());

      return {
        runId,
        status: finalStatus,
        summary,
        stats: statsLibrary,
        elapsedMs: Date.now() - startedMs,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error("runMetadataScan failed", { runId, error: msg });
      await runRef.set(
        {
          status: "failed",
          updatedAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          progress: {
            phase: "failed",
            percent: 0,
            message: msg.slice(0, 300),
          },
          errors: [{ error: msg.slice(0, 500) }],
        },
        { merge: true }
      ).catch(() => {});
      throw new HttpsError("internal", `Metadata scan failed: ${msg.slice(0, 240)}`);
    }
  }
);
