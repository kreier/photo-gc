"use strict";

const admin = require("firebase-admin");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { google } = require("googleapis");
const sharp = require("sharp");
const crypto = require("crypto");
const {
  verifyBearerToken,
  parseIndexQuery,
  mapFileDocToEntry,
  encodeCursor,
  emptyByStatus,
  computeSummaryDigest,
  buildSummaryResponse,
  buildFullResponse,
  toUtcIso,
} = require("./index_api");

const PHOTO_GC_API_TOKEN = defineSecret("PHOTO_GC_API_TOKEN");
const {
  Readable,
} = require("stream");
const {
  GOOGLE_FOLDER_MIME,
  DEFAULT_EXCLUDE_PATTERNS,
  VALID_ROOT_ROLES,
  COUNTS_FILE_FIELDS,
  FULL_FILE_FIELDS,
  classifyDriveItem,
  extractTechnicalMetadata,
  computeFolderMap,
  buildScopedFolderTree,
  buildParentBatchQuery,
  accumulateBatchFileCounts,
  finalizeCountsFromFolderMap,
  computeDuplicateGroups,
  computeZoneStatsAndOverlap,
  computeLocationClusters,
  computeImportPiles,
  computeArchiveCoherenceReport,
  findStaleFolderIds,
  computeFolderFingerprint,
  buildFolderDirectSummary,
  aggregateStatsFromFolders,
  resolveEffectiveRootRole,
  resolveTombstoneMatch,
  detectBurstProposalsFromRecords,
  shouldRunScheduledMetadataScan,
  recomputeRecursiveFolderCounts,
  validateDriveFolderName,
  computeRenamedFolderRelPath,
  parseEventReadmeFrontmatter,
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
const DRIVE_WRITE_SCOPE = "https://www.googleapis.com/auth/drive";
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;

let driveClientPromise = null;
let driveWriteClientPromise = null;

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

/**
 * Separate write-capable Drive client using the service account.
 * Strictly gated behind `assertDriveEditEnabled()` so all read/scan/thumb
 * paths remain on `drive.readonly`.
 * Note: in personal My Drive, a service account with Editor role CAN rename/move
 * existing folders & files and update existing file contents (e.g. README.md),
 * but CANNOT create new files (0 GB personal quota).
 */
async function getDriveWriteClient() {
  if (!driveWriteClientPromise) {
    driveWriteClientPromise = (async () => {
      const auth = new google.auth.GoogleAuth({
        scopes: [DRIVE_WRITE_SCOPE],
      });
      return google.drive({ version: "v3", auth });
    })();
  }
  return driveWriteClientPromise;
}

async function assertDriveEditEnabled() {
  const snap = await db.collection("syncState").doc("drive_edit").get();
  const data = snap.exists ? snap.data() || {} : {};
  if (data.enabled !== true) {
    throw new HttpsError(
      "failed-precondition",
      "Drive Edit Mode is OFF. Activate the Drive Edit Mode switch in the Events tab to allow service-account edits."
    );
  }
  return data;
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

const FUNCTION_SCANNER_VERSION = "1.1.9-fn";
const FINGERPRINT_FILE_FIELDS =
  "id,name,mimeType,size,modifiedTime,headRevisionId,sha256Checksum,trashed";
const METADATA_LIST_CONCURRENCY = 6;
const FIRESTORE_BATCH_LIMIT = 450;
const COUNT_CHECKPOINT_INLINE_LIMIT = 8000;
const COUNT_CHECKPOINT_CHUNK_SIZE = 5000;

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
  const role = VALID_ROOT_ROLES.has(data.role) ? data.role : "staging";
  return {
    rootId: data.rootId || snap.id,
    label: data.label || data.rootId || snap.id,
    role,
    driveFolderId: String(driveFolderId),
    config: data.config || {},
    configHash: data.configHash || "",
  };
}

async function listDriveChildrenWithRetry(drive, folderId, fields) {
  const results = [];
  let pageToken = null;
  const query = `'${folderId}' in parents and trashed = false`;
  do {
    const resp = await listDrivePageWithRetry(drive, {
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

function isRetryableDriveError(err) {
  const status = Number(
    (err && (err.code || err.status || (err.response && err.response.status))) || 0
  );
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String((err && err.message) || "").toLowerCase();
  if (
    status === 403 &&
    (msg.includes("ratelimit") ||
      msg.includes("rate limit") ||
      msg.includes("quota") ||
      msg.includes("user rate"))
  ) {
    return true;
  }
  return (
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("socket hang up") ||
    msg.includes("internal error") ||
    msg.includes("backend error")
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function listDrivePageWithRetry(drive, params, maxRetries = 4) {
  let attempt = 0;
  for (;;) {
    try {
      return await drive.files.list(params);
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableDriveError(err)) {
        throw err;
      }
      const delayMs = 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      attempt += 1;
      await sleep(delayMs);
    }
  }
}

async function listAllByQuery(drive, query, fields, { onPage, abortAtMs } = {}) {
  const results = [];
  let pageToken = null;
  let pages = 0;
  do {
    if (abortAtMs && Date.now() >= abortAtMs) {
      const err = new Error("Batch soft-deadline reached");
      err.code = "BATCH_SOFT_ABORT";
      throw err;
    }
    const resp = await listDrivePageWithRetry(drive, {
      q: query,
      pageSize: 1000,
      fields: `nextPageToken,files(${fields})`,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageToken: pageToken || undefined,
    });
    const batch = (resp && resp.data && resp.data.files) || [];
    results.push(...batch);
    pages += 1;
    if (onPage) {
      await onPage({ pages, count: results.length, batchSize: batch.length });
    }
    pageToken = (resp && resp.data && resp.data.nextPageToken) || null;
  } while (pageToken);
  return results;
}

async function readCountPendingIds(checkpointRef, checkpointData) {
  if (!checkpointData) return [];
  if (Array.isArray(checkpointData.pendingFolderIds)) {
    return checkpointData.pendingFolderIds.map(String);
  }
  const chunkCount = Number(checkpointData.pendingChunkCount || 0);
  if (chunkCount <= 0) return [];
  const ids = [];
  const snap = await checkpointRef.collection("chunks").get();
  const docs = snap.docs.slice().sort((a, b) => Number(a.id) - Number(b.id));
  for (const d of docs) {
    const arr = (d.data() || {}).ids;
    if (Array.isArray(arr)) {
      for (const id of arr) ids.push(String(id));
    }
  }
  return ids;
}

async function deleteCountCheckpointChunks(checkpointRef) {
  const snap = await checkpointRef.collection("chunks").get();
  if (snap.empty) return;
  const ops = snap.docs.map((d) => ({ path: d.ref.path, data: null }));
  await commitBatchedWrites(ops);
}

async function writeCountCheckpoint(checkpointRef, meta, pendingFolderIds) {
  const ids = Array.isArray(pendingFolderIds) ? pendingFolderIds : [];
  if (ids.length <= COUNT_CHECKPOINT_INLINE_LIMIT) {
    const prevChunkCount = Number(meta.prevChunkCount || 0);
    const payload = Object.assign({}, meta, {
      pendingFolderIds: ids,
      pendingChunkCount: 0,
      pendingCount: ids.length,
    });
    delete payload.prevChunkCount;
    await checkpointRef.set(payload, { merge: true });
    if (prevChunkCount > 0) {
      await deleteCountCheckpointChunks(checkpointRef).catch(() => {});
    }
    return 0;
  }

  const chunkOps = [];
  let chunkCount = 0;
  for (let i = 0; i < ids.length; i += COUNT_CHECKPOINT_CHUNK_SIZE) {
    chunkOps.push({
      path: `${checkpointRef.path}/chunks/${chunkCount}`,
      data: { ids: ids.slice(i, i + COUNT_CHECKPOINT_CHUNK_SIZE) },
    });
    chunkCount += 1;
  }
  await commitBatchedWrites(chunkOps);
  const payload = Object.assign({}, meta, {
    pendingFolderIds: null,
    pendingChunkCount: chunkCount,
    pendingCount: ids.length,
  });
  delete payload.prevChunkCount;
  await checkpointRef.set(payload, { merge: true });
  return chunkCount;
}

async function markStaleCountRuns(rootId) {
  try {
    const snap = await db.collection("scanRuns").where("status", "==", "running").limit(10).get();
    if (snap.empty) return;
    const cutoffMs = Date.now() - 10 * 60 * 1000;
    const nowIso = new Date().toISOString();
    const ops = [];
    for (const d of snap.docs) {
      const data = d.data() || {};
      if (data.mode !== "counts" || data.rootId !== rootId) continue;
      const updatedMs = Date.parse(data.updatedAt || data.startedAt || "");
      if (Number.isNaN(updatedMs) || updatedMs < cutoffMs) {
        ops.push({
          path: `scanRuns/${d.id}`,
          data: {
            status: "failed",
            completedAt: nowIso,
            updatedAt: nowIso,
            progress: {
              phase: "failed",
              percent: Number(data.progress && data.progress.percent) || 0,
              message: "Marked stale after unexpected timeout",
              updatedAt: nowIso,
            },
          },
          merge: true,
        });
      }
    }
    if (ops.length) await commitBatchedWrites(ops);
  } catch (err) {
    logger.warn("Could not clean up stale count runs", { error: err && err.message });
  }
}

/**
 * Resumable, parallel folder & file count scan:
 * - Phase 1 lists all folders (~7 pages for ~2,882 folders), scopes via BFS to `rootFolderId`,
 *   and saves only new/changed folder skeleton docs + a checkpoint in `syncState/counts_{rootId}`.
 * - Phase 2 queries files in parallel batches of `batchSize` parent folders (`'id' in parents or ...`)
 *   using only `parents,name,size` (O(folders) RAM, never holding 100k+ files in memory),
 *   flushing completed folder counts periodically and pausing cleanly before `maxSeconds`
 *   (well inside `timeoutSeconds: 540`) so restarts always continue with zero double-counting.
 * - Phase 3 rolls up recursive folder totals, writes `stats/library`, and clears the checkpoint.
 */
exports.refreshFolderCounts = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 540,
    maxInstances: 2,
  },
  async (request) => {
    assertAuthorized(request);
    const startedMs = Date.now();
    const reqData = request.data || {};
    const reset = Boolean(reqData.reset || reqData.resetCheckpoint);
    const maxSeconds = Math.min(Math.max(30, Number(reqData.maxSeconds) || 240), 480);
    const batchSize = Math.min(Math.max(1, Number(reqData.batchSize) || 30), 100);
    const concurrency = Math.min(Math.max(1, Number(reqData.concurrency) || 6), 10);

    const root = await resolveScanRoot(reqData.rootId);
    const runId = makeRunId("cnt");
    const startedAt = new Date().toISOString();
    const runRef = db.collection("scanRuns").doc(runId);
    const checkpointRef = db.collection("syncState").doc(`counts_${root.rootId}`);

    const writeRunProgress = async (status, progress, extra = {}) => {
      await runRef.set(
        Object.assign(
          {
            runId,
            rootId: root.rootId,
            mode: "counts",
            status,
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

    try {
      await markStaleCountRuns(root.rootId);
      await writeRunProgress("running", {
        phase: "loading",
        percent: 2,
        message: `Starting resumable count scan for root '${root.rootId}'…`,
      });

      const excludePatterns =
        Array.isArray(root.config.excludePatterns) && root.config.excludePatterns.length
          ? root.config.excludePatterns
          : DEFAULT_EXCLUDE_PATTERNS;

      const [drive, statsSnap, existingFoldersSnap, checkpointSnap] = await Promise.all([
        getDriveClient(),
        db.collection("stats").doc("library").get(),
        db.collection("folders").get(),
        checkpointRef.get(),
      ]);

      const existingStats = statsSnap.exists ? statsSnap.data() || {} : {};
      const existingFoldersById = {};
      const otherRootFolders = {};
      for (const fDoc of existingFoldersSnap.docs) {
        const fd = Object.assign({ folderId: fDoc.id }, fDoc.data() || {});
        if (fd.scanRootId && fd.scanRootId !== root.rootId) {
          otherRootFolders[fDoc.id] = fd;
        } else {
          existingFoldersById[fDoc.id] = fd;
        }
      }

      const cpData = checkpointSnap.exists ? checkpointSnap.data() || {} : null;
      let folderMap = {};
      let pendingFolderIds = [];
      let totalFolders = 0;
      let excludedFolders = 0;
      let excludedFiles = 0;
      let pagesFetched = 0;
      let folderPages = 0;
      let resumed = false;
      let activeChunkCount = cpData ? Number(cpData.pendingChunkCount || 0) : 0;

      if (
        !reset &&
        cpData &&
        cpData.phase === "files" &&
        cpData.rootFolderId === root.driveFolderId
      ) {
        const savedPending = await readCountPendingIds(checkpointRef, cpData);
        const missingMeta = savedPending.some((id) => !existingFoldersById[id]);
        if (savedPending.length > 0 && !missingMeta) {
          resumed = true;
          folderMap = existingFoldersById;
          pendingFolderIds = savedPending;
          totalFolders = Math.max(Number(cpData.totalFolders) || 0, Object.keys(folderMap).length);
          excludedFolders = Number(cpData.excludedFolders || 0);
          excludedFiles = Number(cpData.excludedFiles || 0);
          pagesFetched = Number(cpData.pagesFetched || 0);
          folderPages = Number(cpData.folderPages || 0);
        }
      }

      if (!resumed) {
        let lastFolderProgressMs = 0;
        let foldersListed = 0;
        const allFolders = await listAllByQuery(
          drive,
          `mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
          "id,name,parents",
          {
            onPage: async ({ pages, count }) => {
              folderPages = pages;
              foldersListed = count;
              const nowMs = Date.now();
              if (nowMs - lastFolderProgressMs >= 1000 || pages === 1) {
                lastFolderProgressMs = nowMs;
                const pct = Math.min(10, 3 + pages);
                await writeRunProgress("running", {
                  phase: "folders",
                  percent: pct,
                  foldersListed,
                  pages: folderPages,
                  message: `Listing folders… ${foldersListed.toLocaleString()} (${folderPages}p)`,
                }).catch(() => {});
              }
            },
          }
        );

        const nowSkeleton = new Date().toISOString();
        const built = buildScopedFolderTree({
          rootFolderId: root.driveFolderId,
          scanRootId: root.rootId,
          rootRole: root.role,
          allFolders,
          excludePatterns,
          now: nowSkeleton,
        });
        folderMap = built.folderMap;
        excludedFolders = built.excludedFolders;
        totalFolders = Object.keys(folderMap).length;
        pendingFolderIds = Object.keys(folderMap);
        pagesFetched = folderPages;

        // Persist ONLY new or renamed/moved folder metadata so any future resume has exact relPaths.
        const skeletonOps = [];
        for (const [fid, fDoc] of Object.entries(folderMap)) {
          const prev = existingFoldersById[fid];
          if (
            !prev ||
            prev.scanRootId !== fDoc.scanRootId ||
            prev.rootRole !== fDoc.rootRole ||
            prev.name !== fDoc.name ||
            prev.parentId !== fDoc.parentId ||
            prev.relPath !== fDoc.relPath
          ) {
            skeletonOps.push({
              path: `folders/${fid}`,
              data: {
                folderId: fDoc.folderId,
                scanRootId: fDoc.scanRootId,
                rootRole: fDoc.rootRole,
                name: fDoc.name,
                parentId: fDoc.parentId,
                relPath: fDoc.relPath,
              },
              merge: true,
            });
          }
        }
        // Remove stale Firestore folder docs (e.g. relocated/deleted folders like "1903-1974")
        // strictly after a complete fresh traversal succeeded.
        const staleFolderIds = findStaleFolderIds({
          existingFoldersById,
          activeFolderMap: folderMap,
          rootId: root.rootId,
        });
        const staleDeleteOps = staleFolderIds.map((sid) => ({
          path: `folders/${sid}`,
          data: null,
        }));
        if (skeletonOps.length || staleDeleteOps.length) {
          await commitBatchedWrites(skeletonOps.concat(staleDeleteOps));
        }
        for (const sid of staleFolderIds) {
          delete existingFoldersById[sid];
        }
        if (staleFolderIds.length) {
          logger.info("Removed stale folders from Firestore during counts refresh", {
            runId,
            rootId: root.rootId,
            removedCount: staleFolderIds.length,
          });
        }

        activeChunkCount = await writeCountCheckpoint(
          checkpointRef,
          {
            rootId: root.rootId,
            rootFolderId: root.driveFolderId,
            phase: "files",
            totalFolders,
            excludedFolders,
            excludedFiles: 0,
            pagesFetched,
            folderPages,
            lastRunId: runId,
            startedAt,
            updatedAt: nowSkeleton,
            prevChunkCount: activeChunkCount,
          },
          pendingFolderIds
        );
      }

      // Compute exact starting counts from already-completed folders (zero double-counting on resume).
      const pendingSet = new Set(pendingFolderIds);
      let doneFolderCount = 0;
      let filesCounted = 0;
      let bytesCounted = 0;
      for (const [fid, fDoc] of Object.entries(folderMap)) {
        if (!pendingSet.has(fid)) {
          doneFolderCount += 1;
          filesCounted += Number(fDoc.directFileCount || 0);
          bytesCounted += Number(fDoc.directBytes || 0);
        }
      }
      totalFolders = Math.max(totalFolders, doneFolderCount + pendingSet.size);

      const dirtyFolderIds = new Set();
      const pendingCheckpointSet = new Set(pendingFolderIds);
      let flushChain = Promise.resolve();
      let lastCheckpointMs = Date.now();
      let lastProgressWriteMs = 0;
      let paused = false;
      let batchError = null;
      let batchesDoneThisRun = 0;

      const emitFileProgress = async (force = false) => {
        const nowMs = Date.now();
        if (!force && nowMs - lastProgressWriteMs < 1200) return;
        lastProgressWriteMs = nowMs;
        const frac = totalFolders > 0 ? Math.min(1, doneFolderCount / totalFolders) : 1;
        const pct = Math.min(84, Math.max(10, Math.round(10 + frac * 74)));
        const resumeTag = resumed ? " (resumed)" : "";
        await writeRunProgress("running", {
          phase: "files",
          percent: pct,
          foldersDone: doneFolderCount,
          foldersTotal: totalFolders,
          foldersRemaining: pendingSet.size,
          filesListed: filesCounted,
          pages: pagesFetched,
          message: `Counting files${resumeTag}… ${doneFolderCount.toLocaleString()}/${totalFolders.toLocaleString()} folders · ${filesCounted.toLocaleString()} files (${pagesFetched}p)`,
        }).catch(() => {});
      };

      const flushCheckpoint = () => {
        flushChain = flushChain.then(async () => {
          const idsToWrite = Array.from(dirtyFolderIds);
          if (!idsToWrite.length) return;
          const nowFlush = new Date().toISOString();
          const ops = idsToWrite.map((fid) => {
            const f = folderMap[fid];
            return {
              path: `folders/${fid}`,
              data: {
                folderId: fid,
                scanRootId: f.scanRootId || root.rootId,
                rootRole: f.rootRole || root.role,
                name: f.name || "",
                parentId: f.parentId || "",
                relPath: f.relPath || "",
                directFileCount: Number(f.directFileCount || 0),
                directBytes: Number(f.directBytes || 0),
                countsRunId: runId,
              },
              merge: true,
            };
          });
          // Write folder counts FIRST, then advance pendingCheckpointSet (strict crash-safe order).
          await commitBatchedWrites(ops);
          for (const fid of idsToWrite) {
            dirtyFolderIds.delete(fid);
            pendingCheckpointSet.delete(fid);
          }
          activeChunkCount = await writeCountCheckpoint(
            checkpointRef,
            {
              rootId: root.rootId,
              rootFolderId: root.driveFolderId,
              phase: "files",
              totalFolders,
              excludedFolders,
              excludedFiles,
              pagesFetched,
              folderPages,
              lastRunId: runId,
              updatedAt: nowFlush,
              prevChunkCount: activeChunkCount,
            },
            Array.from(pendingCheckpointSet)
          );
          lastCheckpointMs = Date.now();
        });
        return flushChain;
      };

      await emitFileProgress(true);

      // Partition remaining folders into batches and process concurrently.
      const batches = [];
      for (let i = 0; i < pendingFolderIds.length; i += batchSize) {
        batches.push(pendingFolderIds.slice(i, i + batchSize));
      }

      let nextBatchIdx = 0;
      const workerCount = Math.min(concurrency, Math.max(1, batches.length));
      const softAbortMs = startedMs + (maxSeconds + 45) * 1000;

      const workers = Array.from({ length: workerCount }, async () => {
        for (;;) {
          if (batchError) return;
          if ((Date.now() - startedMs) / 1000 >= maxSeconds) {
            paused = true;
            return;
          }
          const idx = nextBatchIdx++;
          if (idx >= batches.length) return;
          const batch = batches[idx];
          const query = buildParentBatchQuery(batch);
          if (!query) continue;

          let files;
          try {
            let lastBatchPages = 0;
            files = await listAllByQuery(drive, query, "parents,name,size", {
              abortAtMs: softAbortMs,
              onPage: async () => {
                pagesFetched += 1;
                lastBatchPages += 1;
                if (lastBatchPages % 2 === 0) {
                  await emitFileProgress(false);
                }
              },
            });
          } catch (err) {
            if (err && err.code === "BATCH_SOFT_ABORT") {
              paused = true;
              return;
            }
            batchError = err;
            return;
          }

          const { counts, excluded: batchExcluded, fileCount } = accumulateBatchFileCounts({
            batchFolderIds: batch,
            files,
            folderMap,
            excludePatterns,
          });

          excludedFiles += batchExcluded;
          filesCounted += fileCount;
          batchesDoneThisRun += 1;

          for (const fid of batch) {
            const stat = counts[fid] || { count: 0, bytes: 0 };
            if (!folderMap[fid]) continue;
            folderMap[fid].directFileCount = stat.count;
            folderMap[fid].directBytes = stat.bytes;
            bytesCounted += stat.bytes;
            dirtyFolderIds.add(fid);
            if (pendingSet.delete(fid)) {
              doneFolderCount += 1;
            }
          }

          await emitFileProgress(false);
          if (Date.now() - lastCheckpointMs >= 25000) {
            await flushCheckpoint();
          }
        }
      });

      await Promise.all(workers);
      await flushCheckpoint();

      if (batchError) {
        const msg = batchError && batchError.message ? batchError.message : String(batchError);
        const remaining = pendingSet.size;
        logger.error("refreshFolderCounts batch failed (checkpoint saved)", {
          runId,
          remaining,
          error: msg,
        });
        await writeRunProgress(
          "failed",
          {
            phase: "failed",
            percent: totalFolders > 0 ? Math.min(84, Math.round(10 + (doneFolderCount / totalFolders) * 74)) : 0,
            foldersDone: doneFolderCount,
            foldersTotal: totalFolders,
            foldersRemaining: remaining,
            filesListed: filesCounted,
            message: `Saved ${doneFolderCount.toLocaleString()}/${totalFolders.toLocaleString()} folders (${remaining.toLocaleString()} left) — ${msg.slice(0, 220)}`,
          },
          {
            completedAt: new Date().toISOString(),
            errors: [{ error: msg.slice(0, 500) }],
            summary: {
              resumed,
              foldersDone: doneFolderCount,
              foldersTotal: totalFolders,
              foldersRemaining: remaining,
              filesCounted,
              bytesCounted,
              pagesFetched,
              batchesDoneThisRun,
            },
          }
        ).catch(() => {});
        throw new HttpsError(
          "unavailable",
          `Count scan interrupted after saving ${doneFolderCount.toLocaleString()}/${totalFolders.toLocaleString()} folders (${remaining.toLocaleString()} left): ${msg.slice(0, 180)}`
        );
      }

      if (paused || pendingSet.size > 0) {
        const remaining = pendingSet.size;
        const pct = totalFolders > 0 ? Math.min(84, Math.round(10 + (doneFolderCount / totalFolders) * 74)) : 10;
        const summary = {
          resumed,
          paused: true,
          canResume: true,
          foldersDone: doneFolderCount,
          foldersTotal: totalFolders,
          foldersRemaining: remaining,
          totalFiles: filesCounted,
          totalBytes: bytesCounted,
          excluded: excludedFolders + excludedFiles,
          pagesFetched,
          batchesDoneThisRun,
        };
        await writeRunProgress(
          "paused",
          {
            phase: "paused",
            percent: pct,
            foldersDone: doneFolderCount,
            foldersTotal: totalFolders,
            foldersRemaining: remaining,
            filesListed: filesCounted,
            pages: pagesFetched,
            message: `Paused & saved · ${doneFolderCount.toLocaleString()}/${totalFolders.toLocaleString()} folders (${remaining.toLocaleString()} left) · ${filesCounted.toLocaleString()} files counted`,
          },
          { summary, errors: [] }
        );
        return {
          runId,
          status: "paused",
          canResume: true,
          summary,
          elapsedMs: Date.now() - startedMs,
        };
      }

      // Phase 3: all folders counted — compute recursive rollups and commit stats/library.
      await writeRunProgress("running", {
        phase: "aggregating",
        percent: 85,
        foldersDone: totalFolders,
        foldersTotal: totalFolders,
        filesListed: filesCounted,
        pages: pagesFetched,
        message: `Rolling up ${totalFolders.toLocaleString()} folders & ${filesCounted.toLocaleString()} files…`,
      }).catch(() => {});

      const freshStatsSnap = await db.collection("stats").doc("library").get();
      const latestStats = freshStatsSnap.exists ? freshStatsSnap.data() || {} : existingStats;
      const now = new Date().toISOString();
      const { folderMap: finalMap, statsLibrary, summary } = finalizeCountsFromFolderMap({
        folderMap,
        otherRootFolders,
        excluded: excludedFolders + excludedFiles,
        existingStats: latestStats,
        now,
        scannerVersion: FUNCTION_SCANNER_VERSION,
      });

      const fullSummary = Object.assign({}, summary, {
        resumed,
        pagesFetched,
        batchesDoneThisRun,
        errors: 0,
      });

      const ops = [];
      for (const [folderId, folderDoc] of Object.entries(finalMap)) {
        ops.push({
          path: `folders/${folderId}`,
          data: {
            folderId: folderDoc.folderId,
            scanRootId: folderDoc.scanRootId || root.rootId,
            rootRole: folderDoc.rootRole || root.role,
            name: folderDoc.name || "",
            parentId: folderDoc.parentId || "",
            relPath: folderDoc.relPath || "",
            directFileCount: Number(folderDoc.directFileCount || 0),
            directBytes: Number(folderDoc.directBytes || 0),
            totalFileCount: Number(folderDoc.totalFileCount || 0),
            totalBytes: Number(folderDoc.totalBytes || 0),
            lastSyncedAt: now,
          },
          merge: true,
        });
      }
      const staleAtFinalize = findStaleFolderIds({
        existingFoldersById,
        activeFolderMap: finalMap,
        rootId: root.rootId,
      });
      for (const sid of staleAtFinalize) {
        ops.push({ path: `folders/${sid}`, data: null });
      }
      ops.push({ path: "stats/library", data: statsLibrary });

      const totalOps = ops.length;
      let written = 0;
      for (let i = 0; i < totalOps; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = ops.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = db.batch();
        for (const op of chunk) {
          const ref = db.doc(op.path);
          if (op.data === null) batch.delete(ref);
          else if (op.merge) batch.set(ref, op.data, { merge: true });
          else batch.set(ref, op.data);
        }
        await batch.commit();
        written += chunk.length;
        const pct = Math.min(98, Math.round(86 + (written / Math.max(totalOps, 1)) * 12));
        await writeRunProgress("running", {
          phase: "saving",
          percent: pct,
          message: `Saving folder rollups (${written.toLocaleString()}/${totalOps.toLocaleString()})…`,
        }).catch(() => {});
      }

      // Clear checkpoint only after final rollups + stats/library are committed.
      if (activeChunkCount > 0) {
        await deleteCountCheckpointChunks(checkpointRef).catch(() => {});
      }
      await checkpointRef.set(
        {
          rootId: root.rootId,
          rootFolderId: root.driveFolderId,
          phase: "completed",
          pendingFolderIds: [],
          pendingChunkCount: 0,
          pendingCount: 0,
          lastRunId: runId,
          completedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );

      await writeRunProgress(
        "completed",
        {
          phase: "completed",
          percent: 100,
          foldersDone: totalFolders,
          foldersTotal: totalFolders,
          filesListed: summary.totalFiles,
          pages: pagesFetched,
          message: `${summary.totalFiles.toLocaleString()} files across ${summary.totalFolders.toLocaleString()} folders`,
        },
        {
          completedAt: new Date().toISOString(),
          summary: fullSummary,
          errors: [],
        }
      );
      await supersedeStaleRequests(["counts"], runId, now);

      const foldersList = Object.values(finalMap).sort((a, b) =>
        String(a.relPath || "").localeCompare(String(b.relPath || ""))
      );

      return {
        runId,
        status: "completed",
        canResume: false,
        summary: fullSummary,
        stats: statsLibrary,
        folders: foldersList,
        writes: written,
        elapsedMs: Date.now() - startedMs,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error("refreshFolderCounts failed", { runId, error: msg });
      if (!(err instanceof HttpsError)) {
        await writeRunProgress(
          "failed",
          { phase: "failed", percent: 0, message: msg.slice(0, 300) },
          {
            completedAt: new Date().toISOString(),
            errors: [{ error: msg.slice(0, 500) }],
          }
        ).catch(() => {});
      }
      throw err instanceof HttpsError
        ? err
        : new HttpsError("internal", `Count scan failed: ${msg.slice(0, 240)}`);
    }
  }
);

const METADATA_SCAN_LEASE_MS = 180 * 1000;
const DEFAULT_METADATA_MAX_WRITES = 12000;
const DEFAULT_METADATA_MAX_SECONDS = 360;

async function acquireMetadataScanLock(syncRef, runId, owner) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(syncRef);
    const data = snap.exists ? snap.data() || {} : {};
    const existing = data.scanLock;
    const nowMs = Date.now();
    if (existing && existing.runId !== runId && Number(existing.expiresAtMs || 0) > nowMs) {
      return { acquired: false, lock: existing };
    }
    const lock = {
      runId,
      owner,
      acquiredAt: new Date(nowMs).toISOString(),
      expiresAtMs: nowMs + METADATA_SCAN_LEASE_MS,
    };
    tx.set(syncRef, { scanLock: lock }, { merge: true });
    return { acquired: true, lock };
  });
}

async function releaseMetadataScanLock(syncRef, runId) {
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(syncRef);
      if (!snap.exists) return;
      const lock = (snap.data() || {}).scanLock;
      if (lock && lock.runId === runId) {
        tx.set(syncRef, { scanLock: null }, { merge: true });
      }
    });
  } catch (err) {
    logger.warn("Could not release metadata scan lock", {
      runId,
      error: err && err.message ? err.message : String(err),
    });
  }
}

/**
 * Shared resumable per-folder metadata scan worker used by both the manual
 * `runMetadataScan` callable and `scheduledMetadataScan` background cron.
 */
async function executeMetadataScan({
  rootId,
  maxFilesPerRun = DEFAULT_METADATA_MAX_WRITES,
  maxSeconds = DEFAULT_METADATA_MAX_SECONDS,
  forceRescan = false,
  resetQueue = false,
  trigger = "manual",
}) {
  const startedMs = Date.now();
  const safeMaxFiles = Math.min(Math.max(100, Number(maxFilesPerRun) || DEFAULT_METADATA_MAX_WRITES), 25000);
  const safeMaxSeconds = Math.min(Math.max(30, Number(maxSeconds) || DEFAULT_METADATA_MAX_SECONDS), 480);

  const root = await resolveScanRoot(rootId);
  const runId = makeRunId(trigger === "scheduler" ? "bg" : "run");
  const startedAt = new Date().toISOString();
  const runRef = db.collection("scanRuns").doc(runId);
  const syncRef = db.collection("syncState").doc(root.rootId);

  const lease = await acquireMetadataScanLock(syncRef, runId, trigger);
  if (!lease.acquired) {
    logger.info("Skipping metadata scan because another scan holds the lock", {
      rootId: root.rootId,
      trigger,
      activeRunId: lease.lock && lease.lock.runId,
      activeOwner: lease.lock && lease.lock.owner,
    });
    return {
      runId: null,
      status: "skipped",
      reason: "already_running",
      canResume: true,
      elapsedMs: Date.now() - startedMs,
    };
  }

  const updateRun = async (fields) => {
    await runRef.set(
      Object.assign(
        {
          runId,
          rootId: root.rootId,
          mode: "full",
          trigger,
          scannerVersion: FUNCTION_SCANNER_VERSION,
          configHash: root.configHash,
          startedAt,
          updatedAt: new Date().toISOString(),
        },
        fields
      ),
      { merge: true }
    );
  };

  try {
    await updateRun({
      status: "running",
      progress: {
        phase: "loading",
        foldersScanned: 0,
        foldersSkipped: 0,
        foldersRemaining: 0,
        filesWritten: 0,
        percent: 2,
        message: "Loading folder checkpoints & resume queue…",
        updatedAt: new Date().toISOString(),
      },
    });

      const [drive, foldersSnap, syncSnap, statsSnap, tombstonesSnap] = await Promise.all([
        getDriveClient(),
        db.collection("folders").get(),
        syncRef.get(),
        db.collection("stats").doc("library").get(),
        db
          .collection("tombstones")
          .select("deletedAt", "reasonCode", "reasonNote", "origins", "originalRelPath")
          .limit(5000)
          .get(),
      ]);

      const tombstonesMap = {};
      for (const tDoc of tombstonesSnap.docs) {
        tombstonesMap[tDoc.id.toLowerCase()] = tDoc.data() || {};
      }

      const folderMap = {};
      for (const doc of foldersSnap.docs) {
        const d = doc.data() || {};
        folderMap[doc.id] = Object.assign({ folderId: doc.id }, d);
      }
      if (!folderMap[root.driveFolderId]) {
        folderMap[root.driveFolderId] = {
          folderId: root.driveFolderId,
          scanRootId: root.rootId,
          rootRole: root.role,
          name: "root",
          parentId: "",
          relPath: "",
          directFileCount: 0,
          directBytes: 0,
          totalFileCount: 0,
          totalBytes: 0,
        };
      } else {
        folderMap[root.driveFolderId].scanRootId = root.rootId;
        folderMap[root.driveFolderId].rootRole = root.role;
      }

      const syncData = syncSnap.exists ? syncSnap.data() || {} : {};
      let existingStats = statsSnap.exists ? statsSnap.data() || {} : {};
      existingStats.tombstoneCount = tombstonesSnap.size;

      // Resume from persisted queue when present (unless resetQueue requested).
      let queue = [];
      let visited = new Set();
      let resumed = false;
      if (!resetQueue && Array.isArray(syncData.scanQueue) && syncData.scanQueue.length > 0) {
        queue = syncData.scanQueue.slice();
        visited = new Set(Array.isArray(syncData.scanVisited) ? syncData.scanVisited : []);
        for (const q of queue) visited.add(q.id);
        resumed = true;
      } else {
        queue = [{ id: root.driveFolderId, relPath: "", parentId: "", name: "root" }];
        visited.add(root.driveFolderId);
      }

      // Capture Drive changes watermark at the start of a fresh pass.
      let pendingStartPageToken = syncData.pendingStartPageToken || null;
      if (!resumed || !pendingStartPageToken) {
        try {
          const tokResp = await drive.changes.getStartPageToken({ supportsAllDrives: true });
          pendingStartPageToken = String(tokResp.data.startPageToken || "");
        } catch (_err) {
          // Non-fatal; incremental token stays as previous.
        }
      }

      let foldersScanned = 0;
      let foldersSkipped = 0;
      let foldersCompletedTotal = resumed ? Number(syncData.scanFoldersDone || 0) : 0;
      let discovered = 0;
      let modified = 0;
      let unchanged = 0;
      let missing = 0;
      let excluded = 0;
      let findingsNew = 0;
      let previouslyDeletedMatches = 0;
      let totalWrites = 0;
      let totalFileReads = 0;
      let paused = false;
      let lastSkipProgressMs = 0;
      let lastSkipCheckpointMs = Date.now();
      const errors = [];

      while (queue.length > 0 && !paused) {
        const elapsedSec = (Date.now() - startedMs) / 1000;
        if (elapsedSec >= safeMaxSeconds || totalWrites >= safeMaxFiles) {
          paused = true;
          break;
        }

        // Prefetch up to 6 folders in parallel. Already-indexed folders fetch only the
        // lightweight fingerprint fields; new/unscanned folders fetch full fields in 1 round-trip.
        const wave = queue.splice(0, Math.min(queue.length, METADATA_LIST_CONCURRENCY));
        const waveResults = await Promise.all(
          wave.map(async (entry) => {
            const known = folderMap[entry.id];
            const usedLightFields =
              !forceRescan &&
              Boolean(known && known.dirFingerprint && known.metaScannedAt && known.directSummary);
            const reqFields = usedLightFields ? FINGERPRINT_FILE_FIELDS : FULL_FILE_FIELDS;
            try {
              const children = await listDriveChildrenWithRetry(drive, entry.id, reqFields);
              return { entry, children, usedLightFields, error: null };
            } catch (err) {
              return { entry, children: null, usedLightFields, error: err };
            }
          })
        );

        for (let wi = 0; wi < waveResults.length; wi++) {
          const iterElapsedSec = (Date.now() - startedMs) / 1000;
          if (iterElapsedSec >= safeMaxSeconds || totalWrites >= safeMaxFiles) {
            queue.unshift(...wave.slice(wi));
            paused = true;
            break;
          }

          const { entry: current, usedLightFields, error: listErr } = waveResults[wi];
          let children = waveResults[wi].children;
          const folderNow = new Date().toISOString();

          if (listErr) {
            errors.push({
              folderId: current.id,
              relPath: current.relPath || "",
              error: listErr && listErr.message ? listErr.message : String(listErr),
            });
            foldersCompletedTotal += 1;
            continue;
          }

          // Deterministic ordering (matches kreier/bilder).
          children.sort((a, b) => {
            const na = String(a.name || "").toLowerCase();
            const nb = String(b.name || "").toLowerCase();
            if (na !== nb) return na < nb ? -1 : 1;
            return String(a.id || "").localeCompare(String(b.id || ""));
          });

          let directNonFolders = [];
          for (const raw of children) {
            if (raw.trashed) continue;
            const name = String(raw.name || "");
            const relPath = current.relPath ? `${current.relPath}/${name}` : name;
            const item = Object.assign({}, raw, { name, relPath, parentId: current.id });

            if (item.mimeType === GOOGLE_FOLDER_MIME) {
              const cls = classifyDriveItem(item, root.config);
              if (cls.kind === "excluded") {
                excluded += 1;
                continue;
              }
              const subRole = resolveEffectiveRootRole(relPath, root.role);
              if (!folderMap[item.id]) {
                folderMap[item.id] = {
                  folderId: item.id,
                  scanRootId: root.rootId,
                  rootRole: subRole,
                  name,
                  parentId: current.id,
                  relPath,
                  directFileCount: 0,
                  directBytes: 0,
                  totalFileCount: 0,
                  totalBytes: 0,
                };
              } else {
                folderMap[item.id].scanRootId = root.rootId;
                folderMap[item.id].rootRole = subRole;
                folderMap[item.id].name = name;
                folderMap[item.id].parentId = current.id;
                folderMap[item.id].relPath = relPath;
              }
              if (!visited.has(item.id)) {
                visited.add(item.id);
                queue.push({ id: item.id, relPath, parentId: current.id, name });
              }
            } else {
              directNonFolders.push(item);
            }
          }

          // 2. Folder fingerprint check: skip Firestore files/ reads & writes if unchanged!
          let dirFingerprint = computeFolderFingerprint(directNonFolders);
          const existingFolder = folderMap[current.id] || {};
          if (
            !forceRescan &&
            existingFolder.dirFingerprint === dirFingerprint &&
            existingFolder.metaScannedAt &&
            existingFolder.directSummary
          ) {
            foldersSkipped += 1;
            foldersCompletedTotal += 1;

            const remainingNow = wave.length - (wi + 1) + queue.length;
            const totalEst = Math.max(foldersCompletedTotal + remainingNow, 1);
            const pct = Math.min(96, Math.round((foldersCompletedTotal / totalEst) * 95));
            const nowMs = Date.now();
            if (nowMs - lastSkipProgressMs >= 1200 || remainingNow === 0) {
              lastSkipProgressMs = nowMs;
              await updateRun({
                status: "running",
                progress: {
                  phase: "scanning",
                  foldersScanned,
                  foldersSkipped,
                  foldersRemaining: remainingNow,
                  filesWritten: totalWrites,
                  percent: pct,
                  message: `Skipped unchanged "${current.relPath || "(root)"}" (${foldersCompletedTotal}/${totalEst} folders · ${existingStats.totalFiles ?? 0} files indexed)`,
                  updatedAt: new Date().toISOString(),
                },
              }).catch(() => {});
            }
            if (foldersSkipped % 60 === 0 || nowMs - lastSkipCheckpointMs >= 25000) {
              lastSkipCheckpointMs = nowMs;
              await syncRef.set(
                {
                  rootId: root.rootId,
                  scanQueue: wave.slice(wi + 1).concat(queue),
                  scanVisited: Array.from(visited),
                  scanFoldersDone: foldersCompletedTotal,
                  pendingStartPageToken,
                  lastRunId: runId,
                  scanLock: {
                    runId,
                    owner: trigger,
                    expiresAtMs: Date.now() + METADATA_SCAN_LEASE_MS,
                  },
                  updatedAt: new Date().toISOString(),
                },
                { merge: true }
              );
            }
            continue;
          }

          // Folder changed — if we prefetched lightweight fingerprint fields, fetch full EXIF/GPS now.
          if (usedLightFields) {
            try {
              const fullChildren = await listDriveChildrenWithRetry(drive, current.id, FULL_FILE_FIELDS);
              fullChildren.sort((a, b) => {
                const na = String(a.name || "").toLowerCase();
                const nb = String(b.name || "").toLowerCase();
                if (na !== nb) return na < nb ? -1 : 1;
                return String(a.id || "").localeCompare(String(b.id || ""));
              });
              directNonFolders = [];
              for (const raw of fullChildren) {
                if (raw.trashed || raw.mimeType === GOOGLE_FOLDER_MIME) continue;
                const name = String(raw.name || "");
                const relPath = current.relPath ? `${current.relPath}/${name}` : name;
                directNonFolders.push(Object.assign({}, raw, { name, relPath, parentId: current.id }));
              }
              dirFingerprint = computeFolderFingerprint(directNonFolders);
            } catch (err) {
              errors.push({
                folderId: current.id,
                relPath: current.relPath || "",
                error: err && err.message ? err.message : String(err),
              });
              foldersCompletedTotal += 1;
              continue;
            }
          }

        // 3. Query ONLY this folder's existing files & findings (no full collection scan!).
        const [existingFilesSnap, existingFindingsSnap] = await Promise.all([
          db.collection("files").where("parentId", "==", current.id).get(),
          db.collection("findings").where("parentId", "==", current.id).get(),
        ]);
        totalFileReads += existingFilesSnap.size + existingFindingsSnap.size;

        const existingFiles = {};
        for (const d of existingFilesSnap.docs) existingFiles[d.id] = d.data() || {};
        const existingFindings = {};
        for (const d of existingFindingsSnap.docs) existingFindings[d.id] = d.data() || {};

        const seenFileIds = new Set();
        const folderFileRecords = [];
        const writeOps = [];
        let folderFindingsCount = 0;

        for (const item of directNonFolders) {
          const cls = classifyDriveItem(item, root.config);
          if (cls.kind === "excluded") {
            excluded += 1;
            continue;
          }
          if (cls.kind === "finding") {
            folderFindingsCount += 1;
            const findingId = stableFindingId(root.rootId, item.id);
            const prevF = existingFindings[findingId];
            if (!prevF || prevF.state !== "current" || prevF.relPath !== item.relPath) {
              writeOps.push({
                path: `findings/${findingId}`,
                data: {
                  findingId,
                  scanRootId: root.rootId,
                  driveFileId: item.id,
                  parentId: current.id,
                  relPath: item.relPath,
                  name: item.name,
                  mimeType: item.mimeType,
                  ext: cls.ext,
                  sizeBytes: Number(item.size) || 0,
                  classification: cls.reason,
                  state: "current",
                  classifiedFileId: prevF ? prevF.classifiedFileId || null : null,
                  discoveredAt: prevF ? prevF.discoveredAt || folderNow : folderNow,
                  updatedAt: folderNow,
                  lastScanRunId: runId,
                },
              });
              findingsNew += 1;
            }
            continue;
          }

          seenFileIds.add(item.id);
          const meta = extractTechnicalMetadata(item, cls.ext);
          const sizeBytes = Number(item.size) || 0;
          const prev = existingFiles[item.id];
          const itemRole = resolveEffectiveRootRole(item.relPath, root.role);
          const tombMatch = resolveTombstoneMatch(item.sha256Checksum, tombstonesMap);
          if (tombMatch) previouslyDeletedMatches += 1;

          if (!prev) {
            const newDoc = Object.assign(
              {
                driveFileId: item.id,
                photoId: item.id, // Lazy 1:1 logical Photo ID; never derived from SHA-256
                scanRootId: root.rootId,
                rootRole: itemRole,
                parentId: current.id,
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
                pickStatus: "neutral",
                rating: 0,
                stackId: null,
                isStackPrimary: false,
                exportTargets: [],
                previouslyDeleted: Boolean(tombMatch),
                tombstoneMatch: tombMatch,
                manual: {},
                firstSeenAt: folderNow,
                lastSeenAt: folderNow,
                lastScanRunId: runId,
              },
              meta
            );
            writeOps.push({ path: `files/${item.id}`, data: newDoc });
            folderFileRecords.push(newDoc);
            discovered += 1;
          } else {
            const needsUpdate =
              prev.state !== "present" ||
              prev.scanRootId !== root.rootId ||
              prev.rootRole !== itemRole ||
              Boolean(prev.previouslyDeleted) !== Boolean(tombMatch) ||
              prev.relPath !== item.relPath ||
              prev.name !== item.name ||
              prev.parentId !== current.id ||
              prev.sha256 !== (item.sha256Checksum || null) ||
              prev.headRevisionId !== (item.headRevisionId || null) ||
              prev.modifiedTime !== (item.modifiedTime || null) ||
              prev.year === undefined ||
              (meta.hasGps && !prev.gps);

            const updatedDoc = Object.assign(
              {},
              prev,
              {
                scanRootId: root.rootId,
                rootRole: itemRole,
                parentId: current.id,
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
                previouslyDeleted: Boolean(tombMatch),
                tombstoneMatch: tombMatch,
                lastSeenAt: folderNow,
                lastScanRunId: runId,
              },
              meta
            );
            folderFileRecords.push(updatedDoc);

            if (needsUpdate) {
              writeOps.push({ path: `files/${item.id}`, data: updatedDoc, merge: true });
              modified += 1;
            } else {
              unchanged += 1;
            }
          }
        }

        // Per-folder missing detection (safe: only runs because this folder listed completely without error).
        for (const [fid, rec] of Object.entries(existingFiles)) {
          if (rec.state === "present" && !seenFileIds.has(fid)) {
            writeOps.push({
              path: `files/${fid}`,
              data: { state: "missing", missingSince: folderNow, lastScanRunId: runId },
              merge: true,
            });
            missing += 1;
          }
        }

        const directSummary = buildFolderDirectSummary(folderFileRecords, folderFindingsCount);
        const currentFolderRole = resolveEffectiveRootRole(current.relPath, root.role);
        const folderDoc = Object.assign({}, existingFolder, {
          folderId: current.id,
          scanRootId: root.rootId,
          rootRole: currentFolderRole,
          name: current.name || existingFolder.name || "",
          parentId: current.parentId || existingFolder.parentId || "",
          relPath: current.relPath || existingFolder.relPath || "",
          directFileCount: directSummary.files,
          directBytes: directSummary.bytes,
          directSummary,
          dirFingerprint,
          metaScannedAt: folderNow,
          lastSyncedAt: folderNow,
          lastScanRunId: runId,
        });
        folderMap[current.id] = folderDoc;
        recomputeRecursiveFolderCounts(folderMap);

        existingStats = aggregateStatsFromFolders({
          folderMap,
          existingStats,
          now: folderNow,
          scanMode: "full",
          scannerVersion: FUNCTION_SCANNER_VERSION,
        });

        writeOps.push({ path: `folders/${current.id}`, data: folderDoc, merge: true });
        writeOps.push({ path: "stats/library", data: existingStats });

        // Commit THIS folder IMMEDIATELY + save resume checkpoint!
        const written = await commitBatchedWrites(writeOps);
        totalWrites += written;
        foldersScanned += 1;
        foldersCompletedTotal += 1;

        await syncRef.set(
          {
            rootId: root.rootId,
            scanQueue: wave.slice(wi + 1).concat(queue),
            scanVisited: Array.from(visited),
            scanFoldersDone: foldersCompletedTotal,
            pendingStartPageToken,
            lastRunId: runId,
            scanLock: {
              runId,
              owner: trigger,
              expiresAtMs: Date.now() + METADATA_SCAN_LEASE_MS,
            },
            updatedAt: folderNow,
          },
          { merge: true }
        );

        const remainingAfterDirty = wave.length - (wi + 1) + queue.length;
        const totalEst = Math.max(foldersCompletedTotal + remainingAfterDirty, 1);
        const pct = Math.min(98, Math.round((foldersCompletedTotal / totalEst) * 98));
        await updateRun({
          status: "running",
          progress: {
            phase: "indexing",
            foldersScanned,
            foldersSkipped,
            foldersRemaining: remainingAfterDirty,
            filesWritten: totalWrites,
            percent: pct,
            message: `Saved "${current.relPath || "(root)"}" (${foldersCompletedTotal}/${totalEst} folders · ${existingStats.totalFiles.toLocaleString()} files total · ${Object.keys(existingStats.byYear || {}).filter((y) => y !== "unknown").length} years)`,
            updatedAt: new Date().toISOString(),
          },
        });
        } // end wave loop
      } // end while queue.length > 0

      const finalNow = new Date().toISOString();
      recomputeRecursiveFolderCounts(folderMap);

      const finalStatus = paused
        ? "paused"
        : errors.length === 0
        ? "completed"
        : "partial";

      // Update recursive totals on all folders only on completion to avoid rewriting
      // thousands of folder docs on every intermediate paused batch.
      if (finalStatus === "completed") {
        const finalOps = [];
        for (const fDoc of Object.values(folderMap)) {
          if (fDoc.scanRootId && fDoc.scanRootId !== root.rootId) continue;
          finalOps.push({
            path: `folders/${fDoc.folderId}`,
            data: {
              totalFileCount: fDoc.totalFileCount,
              totalBytes: fDoc.totalBytes,
              directFileCount: fDoc.directFileCount || 0,
              directBytes: fDoc.directBytes || 0,
            },
            merge: true,
          });
        }
        if (finalOps.length) await commitBatchedWrites(finalOps);
      }

      if (finalStatus === "completed") {
        await syncRef.set(
          {
            rootId: root.rootId,
            scanQueue: [],
            scanVisited: [],
            scanFoldersDone: 0,
            startPageToken: pendingStartPageToken || syncData.startPageToken || null,
            pendingStartPageToken: null,
            lastCompletedScanRunId: runId,
            lastFullScanAt: finalNow,
            updatedAt: finalNow,
          },
          { merge: true }
        );
        await supersedeStaleRequests(["full", "counts"], runId, finalNow);
      } else {
        await syncRef.set(
          {
            rootId: root.rootId,
            scanQueue: queue,
            scanVisited: Array.from(visited),
            scanFoldersDone: foldersCompletedTotal,
            pendingStartPageToken,
            lastRunId: runId,
            updatedAt: finalNow,
          },
          { merge: true }
        );
      }

      const yearsCount = Object.keys(existingStats.byYear || {}).filter((y) => y !== "unknown").length;
      const totalEst = Math.max(foldersCompletedTotal + queue.length, 1);
      const summary = {
        resumed,
        foldersScanned,
        foldersSkipped,
        foldersRemaining: queue.length,
        discovered,
        modified,
        unchanged,
        missing,
        excluded,
        findings: findingsNew,
        previouslyDeletedMatches,
        totalFiles: existingStats.totalFiles || 0,
        totalFolders: Object.keys(folderMap).length,
        totalBytes: existingStats.totalBytes || 0,
        years: yearsCount,
        writes: totalWrites,
        fileReads: totalFileReads,
        errors: errors.length,
        paused,
      };

      await updateRun({
        status: finalStatus,
        completedAt: finalStatus === "completed" ? finalNow : null,
        progress: {
          phase: finalStatus,
          foldersScanned,
          foldersSkipped,
          foldersRemaining: queue.length,
          filesWritten: totalWrites,
          percent: finalStatus === "completed" ? 100 : Math.min(98, Math.round((foldersCompletedTotal / totalEst) * 98)),
          message:
            finalStatus === "paused"
              ? `Paused & saved · ${foldersScanned} scanned, ${foldersSkipped} unchanged, ${queue.length} folders left · ${summary.totalFiles.toLocaleString()} files saved`
              : `Done · ${foldersScanned} scanned, ${foldersSkipped} unchanged · ${summary.totalFiles.toLocaleString()} files · ${yearsCount} years`,
          updatedAt: finalNow,
        },
        summary,
        errors,
      });

      return {
        runId,
        status: finalStatus,
        trigger,
        canResume: queue.length > 0,
        summary,
        stats: existingStats,
        elapsedMs: Date.now() - startedMs,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error("executeMetadataScan failed", { runId, trigger, error: msg });
      await updateRun({
        status: "failed",
        completedAt: new Date().toISOString(),
        progress: { phase: "failed", percent: 0, message: msg.slice(0, 300), updatedAt: new Date().toISOString() },
        errors: [{ error: msg.slice(0, 500) }],
      }).catch(() => {});
      throw new HttpsError("internal", `Metadata scan failed: ${msg.slice(0, 240)}`);
    } finally {
      await releaseMetadataScanLock(syncRef, runId);
    }
}

/**
 * Resumable, per-folder incremental metadata scan with SHA-256 folder fingerprints
 * and immediate Firestore checkpoint commits after EVERY folder.
 */
exports.runMetadataScan = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async (request) => {
    assertAuthorized(request);
    const reqData = request.data || {};
    return executeMetadataScan({
      rootId: reqData.rootId,
      maxFilesPerRun: reqData.maxFilesPerRun,
      maxSeconds: reqData.maxSeconds,
      forceRescan: Boolean(reqData.forceRescan),
      resetQueue: Boolean(reqData.resetQueue),
      trigger: "manual",
    });
  }
);

/**
 * Background Cloud Scheduler worker (every 10 minutes, us-west1).
 * Automatically continues queued metadata scans (and optional daily incremental passes)
 * for any root with `syncState/{rootId}.autoBackgroundEnabled === true` — even when the
 * browser tab is closed. When idle, performs only 1 read per root and exits in <100ms.
 */
exports.scheduledMetadataScan = onSchedule(
  {
    schedule: "every 10 minutes",
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async () => {
    const rootsSnap = await db.collection("scanRoots").limit(10).get();
    if (rootsSnap.empty) return;

    const nowMs = Date.now();
    const candidates = [];
    for (const rDoc of rootsSnap.docs) {
      const rootId = (rDoc.data() || {}).rootId || rDoc.id;
      const syncSnap = await db.collection("syncState").doc(rootId).get();
      const syncData = syncSnap.exists ? syncSnap.data() || {} : {};
      const decision = shouldRunScheduledMetadataScan({ syncData, nowMs });
      if (decision.run) {
        candidates.push({ rootId, decision });
      }
    }

    if (!candidates.length) return;

    // Prefer resuming an in-progress queue over starting a new daily incremental pass.
    candidates.sort((a, b) => {
      if (a.decision.mode === b.decision.mode) return 0;
      return a.decision.mode === "resume" ? -1 : 1;
    });

    const chosen = candidates[0];
    logger.info("scheduledMetadataScan starting batch", {
      rootId: chosen.rootId,
      mode: chosen.decision.mode,
      queueLength: chosen.decision.queueLength || 0,
    });

    try {
      const result = await executeMetadataScan({
        rootId: chosen.rootId,
        maxFilesPerRun: DEFAULT_METADATA_MAX_WRITES,
        maxSeconds: DEFAULT_METADATA_MAX_SECONDS,
        resetQueue: chosen.decision.mode === "daily",
        trigger: "scheduler",
      });
      logger.info("scheduledMetadataScan finished", {
        rootId: chosen.rootId,
        runId: result.runId,
        status: result.status,
        canResume: result.canResume,
        elapsedMs: result.elapsedMs,
      });
    } catch (err) {
      logger.error("scheduledMetadataScan failed", {
        rootId: chosen.rootId,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
);

/**
 * Resumable batch thumbnail backfill Cloud Function (2nd gen, us-west1).
 * Paginates `files/` by document ID (zero composite index needed), persists the
 * resume cursor in `syncState/thumbs`, reuses Drive `thumbnailLink` (=s800) + `sharp`
 * WebP encoding, and streams live progress to `scanRuns/{runId}` for the web UI.
 */
exports.backfillThumbnails = onCall(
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
    const reqData = request.data || {};
    const limit = Math.min(Math.max(10, Number(reqData.limit) || 500), 2000);
    const concurrency = Math.min(Math.max(1, Number(reqData.concurrency) || 6), 10);
    const maxSeconds = Math.min(Math.max(30, Number(reqData.maxSeconds) || 240), 480);
    const retryErrors = Boolean(reqData.retryErrors);
    const resetCursor = Boolean(reqData.resetCursor);

    const runId = makeRunId("thm");
    const startedAt = new Date().toISOString();
    const runRef = db.collection("scanRuns").doc(runId);
    const syncRef = db.collection("syncState").doc("thumbs");

    const updateRun = async (fields) => {
      await runRef.set(
        Object.assign(
          {
            runId,
            rootId: "primary",
            mode: "thumbnails",
            scannerVersion: FUNCTION_SCANNER_VERSION,
            startedAt,
            updatedAt: new Date().toISOString(),
          },
          fields
        ),
        { merge: true }
      );
    };

    try {
      await updateRun({
        status: "running",
        progress: {
          phase: "scanning",
          processed: 0,
          created: 0,
          cached: 0,
          errors: 0,
          percent: 2,
          message: "Finding images missing WebP thumbnails…",
          updatedAt: new Date().toISOString(),
        },
      });

      const [drive, syncSnap] = await Promise.all([getDriveClient(), syncRef.get()]);
      const bucket = storage.bucket();
      const syncData = syncSnap.exists ? syncSnap.data() || {} : {};
      let cursorId = !resetCursor && syncData.cursorId ? String(syncData.cursorId) : null;

      let scannedDocs = 0;
      let processed = 0;
      let created = 0;
      let cached = 0;
      let errors = 0;
      let reachedEnd = false;
      let paused = false;
      let lastProgressAt = 0;

      const processOne = async (docSnap) => {
        const doc = docSnap.data() || {};
        const driveFileId = doc.driveFileId || docSnap.id;
        const mimeType = String(doc.mimeType || "");
        const thumbPath = resolveThumbPath(driveFileId, doc.sha256);
        const thumbFile = bucket.file(thumbPath);

        try {
          const [exists] = await thumbFile.exists();
          if (exists) {
            await docSnap.ref.set(
              {
                thumbPath,
                thumbStatus: "ready",
                thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
              },
              { merge: true }
            );
            cached += 1;
            return;
          }

          const { buffer: inputBuffer, source: thumbSource } = await downloadSourceImage(
            drive,
            driveFileId,
            mimeType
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
            metadata: { cacheControl: "private, max-age=31536000, immutable" },
          });

          await docSnap.ref.set(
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
          created += 1;
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          await docSnap.ref
            .set(
              {
                thumbStatus: "error",
                thumbError: msg.slice(0, 300),
                thumbUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
              },
              { merge: true }
            )
            .catch(() => {});
          errors += 1;
        }
      };

      const PAGE_SIZE = 500;
      while (processed < limit) {
        const elapsedSec = (Date.now() - startedMs) / 1000;
        if (elapsedSec >= maxSeconds) {
          paused = true;
          break;
        }

        let query = db
          .collection("files")
          .orderBy(admin.firestore.FieldPath.documentId())
          .limit(PAGE_SIZE);
        if (cursorId) query = query.startAfter(cursorId);

        const pageSnap = await query.get();
        if (pageSnap.empty) {
          reachedEnd = true;
          cursorId = null;
          break;
        }

        const pending = [];
        for (const docSnap of pageSnap.docs) {
          cursorId = docSnap.id;
          scannedDocs += 1;
          const d = docSnap.data() || {};
          if (d.state !== "present") continue;
          if (!String(d.mimeType || "").startsWith("image/")) continue;
          if (d.thumbStatus === "ready" && d.thumbPath) continue;
          if (d.thumbStatus === "error" && !retryErrors) continue;
          pending.push(docSnap);
          if (processed + pending.length >= limit) break;
        }

        if (pending.length > 0) {
          let idx = 0;
          const workers = Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
            while (idx < pending.length) {
              if ((Date.now() - startedMs) / 1000 >= maxSeconds) {
                paused = true;
                return;
              }
              const currentIdx = idx++;
              await processOne(pending[currentIdx]);
              processed += 1;

              const nowMs = Date.now();
              if (nowMs - lastProgressAt >= 1200 || processed === limit) {
                lastProgressAt = nowMs;
                const pct = Math.min(98, Math.max(4, Math.round((processed / limit) * 98)));
                await updateRun({
                  status: "running",
                  progress: {
                    phase: "generating",
                    processed,
                    limit,
                    created,
                    cached,
                    errors,
                    percent: pct,
                    message: `Thumbnails ${processed}/${limit} · ${created} created, ${cached} cached, ${errors} errors`,
                    updatedAt: new Date().toISOString(),
                  },
                });
              }
            }
          });
          await Promise.all(workers);
        }

        // Save cursor after each page so progress survives interruptions.
        await syncRef.set(
          {
            cursorId: reachedEnd ? null : cursorId,
            lastRunId: runId,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );

        if (paused || processed >= limit) break;
        if (pageSnap.docs.length < PAGE_SIZE) {
          reachedEnd = true;
          cursorId = null;
          await syncRef.set({ cursorId: null, updatedAt: new Date().toISOString() }, { merge: true });
          break;
        }
      }

      const finalNow = new Date().toISOString();
      const canResume = !reachedEnd;
      const finalStatus = canResume && (paused || processed >= limit) ? "paused" : "completed";
      const summary = {
        scannedDocs,
        processed,
        created,
        cached,
        errors,
        reachedEnd,
        canResume,
        limit,
      };

      await updateRun({
        status: finalStatus,
        completedAt: finalStatus === "completed" ? finalNow : null,
        progress: {
          phase: finalStatus,
          processed,
          created,
          cached,
          errors,
          percent: finalStatus === "completed" ? 100 : Math.min(98, Math.round((processed / limit) * 98)),
          message:
            finalStatus === "paused"
              ? `Batch done · ${created} created, ${cached} cached, ${errors} errors — click Resume for next batch`
              : `Done · ${created} created, ${cached} cached, ${errors} errors`,
          updatedAt: finalNow,
        },
        summary,
      });

      return {
        runId,
        status: finalStatus,
        canResume,
        summary,
        elapsedMs: Date.now() - startedMs,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error("backfillThumbnails failed", { runId, error: msg });
      await updateRun({
        status: "failed",
        completedAt: new Date().toISOString(),
        progress: { phase: "failed", percent: 0, message: msg.slice(0, 300), updatedAt: new Date().toISOString() },
        errors: [{ error: msg.slice(0, 500) }],
      }).catch(() => {});
      throw new HttpsError("internal", `Thumbnail batch failed: ${msg.slice(0, 240)}`);
    }
  }
);

async function safeCount(query) {
  try {
    const snap = await query.count().get();
    return Number(snap.data().count) || 0;
  } catch (err) {
    logger.warn("count() query failed", { error: err && err.message ? err.message : String(err) });
    return null;
  }
}

async function measureStoragePrefix(bucket, prefix) {
  let objectCount = 0;
  let totalBytes = 0;
  let pageToken;
  do {
    const [files, nextQuery] = await bucket.getFiles({
      prefix,
      autoPaginate: false,
      maxResults: 1000,
      pageToken,
      fields: "items(size),nextPageToken",
    });
    for (const file of files || []) {
      objectCount += 1;
      const sz = Number(file.metadata && file.metadata.size) || 0;
      totalBytes += sz;
    }
    pageToken = nextQuery && nextQuery.pageToken ? nextQuery.pageToken : undefined;
  } while (pageToken);
  return {
    prefix,
    objectCount,
    totalBytes,
    avgBytes: objectCount > 0 ? Math.round(totalBytes / objectCount) : 0,
  };
}

/**
 * Measures Firebase database & Cloud Storage footprint on demand and caches the
 * snapshot in `stats/database` so the System page loads in 1 Firestore read.
 *
 * Uses Firestore `.count()` aggregations (~1 read per 1,000 index entries) and
 * paginated Cloud Storage listings of `thumbs/`.
 */
exports.getDatabaseStats = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 180,
    maxInstances: 1,
  },
  async (request) => {
    assertAuthorized(request);
    const startedMs = Date.now();
    const measuredAt = new Date().toISOString();

    const collections = [
      "files",
      "folders",
      "photos",
      "findings",
      "duplicateGroups",
      "operations",
      "quarantineItems",
      "tombstones",
      "stacks",
      "proposals",
      "collections",
      "exportProfiles",
      "exportItems",
      "scanRuns",
      "scanEvents",
      "scanRoots",
      "syncState",
      "scanRequests",
    ];

    const filesCol = db.collection("files");
    const bucket = storage.bucket();

    const [
      collectionEntries,
      filesPresent,
      filesMissing,
      filesQuarantined,
      filesPurged,
      filesWithGps,
      thumbsReady,
      thumbsError,
      thumbsStorage,
      thumbsSyncSnap,
      libraryStatsSnap,
    ] = await Promise.all([
      Promise.all(
        collections.map(async (name) => [name, await safeCount(db.collection(name))])
      ),
      safeCount(filesCol.where("state", "==", "present")),
      safeCount(filesCol.where("state", "==", "missing")),
      safeCount(filesCol.where("state", "==", "quarantined")),
      safeCount(filesCol.where("state", "==", "purged")),
      safeCount(filesCol.where("hasGps", "==", true)),
      safeCount(filesCol.where("thumbStatus", "==", "ready")),
      safeCount(filesCol.where("thumbStatus", "==", "error")),
      measureStoragePrefix(bucket, "thumbs/"),
      db.collection("syncState").doc("thumbs").get(),
      db.collection("stats").doc("library").get(),
    ]);

    const counts = Object.fromEntries(collectionEntries);
    const totalDocs = Object.values(counts).reduce(
      (sum, v) => sum + (typeof v === "number" ? v : 0),
      0
    );

    // Rough estimate of Firestore document payload size (Firestore does not expose
    // exact billed on-disk bytes via the Admin SDK).
    const avgDocBytes = {
      files: 1100,
      folders: 550,
      photos: 600,
      findings: 650,
      duplicateGroups: 450,
      operations: 700,
      scanRuns: 900,
      scanEvents: 500,
      scanRoots: 800,
      syncState: 1200,
      scanRequests: 350,
    };
    const estimatedFirestoreBytes = Object.entries(counts).reduce((sum, [k, v]) => {
      return sum + (typeof v === "number" ? v * (avgDocBytes[k] || 600) : 0);
    }, 0);

    const libStats = libraryStatsSnap.exists ? libraryStatsSnap.data() || {} : {};
    const thumbsSync = thumbsSyncSnap.exists ? thumbsSyncSnap.data() || {} : {};

    const payload = {
      measuredAt,
      elapsedMs: Date.now() - startedMs,
      scannerVersion: FUNCTION_SCANNER_VERSION,
      firestore: {
        totalDocs,
        estimatedBytes: estimatedFirestoreBytes,
        collections: counts,
        filesBreakdown: {
          present: filesPresent,
          missing: filesMissing,
          quarantined: filesQuarantined,
          purged: filesPurged,
          hasGps: filesWithGps,
          thumbsReady,
          thumbsError,
        },
        libraryStatsBytes: libStats ? Buffer.byteLength(JSON.stringify(libStats), "utf8") : 0,
      },
      storage: {
        bucket: bucket.name,
        thumbs: thumbsStorage,
      },
      backfill: {
        cursorId: thumbsSync.cursorId || null,
        lastRunId: thumbsSync.lastRunId || null,
        updatedAt: thumbsSync.updatedAt || null,
      },
    };

    await db.collection("stats").doc("database").set(payload);
    return payload;
  }
);

/**
 * Recomputes exact SHA-256 duplicate groups (preferring canonical copies as kept),
 * detects rapid same-camera burst stack proposals (ADR-0009, respecting dismissed
 * proposal dedupeKeys), and refreshes lifecycle counters on `stats/library`.
 */
exports.analyzeLibraryCuration = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "2GiB",
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async (request) => {
    assertAuthorized(request);
    const startedMs = Date.now();
    const reqData = request.data || {};
    const burstWindowSeconds = Math.min(Math.max(1, Number(reqData.burstWindowSeconds) || 3), 15);
    const burstMinSize = Math.min(Math.max(2, Number(reqData.burstMinSize) || 3), 20);
    const now = new Date().toISOString();

    try {
      const [
        foldersSnap,
        eventsDraftSnap,
        existingDupSnap,
        existingPropSnap,
        tombstonesCount,
        stacksCount,
        statsSnap,
      ] = await Promise.all([
        db.collection("folders").select("relPath", "rootRole").get(),
        db.collection("events").select("cover", "relPath").get(),
        db.collection("duplicateGroups").select("sha256").get(),
        db.collection("proposals").select("dedupeKey", "status").get(),
        safeCount(db.collection("tombstones")),
        safeCount(db.collection("stacks")),
        db.collection("stats").doc("library").get(),
      ]);

      const folderMap = {};
      for (const fDoc of foldersSnap.docs) {
        folderMap[fDoc.id] = fDoc.data() || {};
      }
      const eventDrafts = {};
      for (const eDoc of eventsDraftSnap.docs) {
        eventDrafts[eDoc.id] = eDoc.data() || {};
      }

      // Paginate `files/` in 2,000-doc chunks so large 100k+ archives never spike memory.
      const FILE_FIELDS = [
        "driveFileId",
        "photoId",
        "scanRootId",
        "rootRole",
        "parentId",
        "relPath",
        "name",
        "ext",
        "mimeType",
        "sizeBytes",
        "state",
        "sha256",
        "takenAt",
        "takenAtSource",
        "createdTime",
        "modifiedTime",
        "year",
        "hasGps",
        "gps",
        "cameraMake",
        "cameraModel",
        "rating",
        "pickStatus",
        "stackId",
        "isStackPrimary",
        "previouslyDeleted",
        "thumbPath",
        "thumbStatus",
        "width",
        "height",
        "manual",
      ];
      const PAGE_SIZE = 2000;
      const fileRecords = {};
      let canonicalFiles = 0;
      let stagingFiles = 0;
      let quarantinedFiles = 0;
      let purgedFiles = 0;
      let previouslyDeletedFiles = 0;
      const diffByStatus = emptyByStatus();
      let diffLastModified = null;
      let hasCanonicalAny = false;
      let lastId = null;

      for (;;) {
        let q = db
          .collection("files")
          .select(...FILE_FIELDS)
          .orderBy(admin.firestore.FieldPath.documentId())
          .limit(PAGE_SIZE);
        if (lastId) q = q.startAfter(lastId);
        const pageSnap = await q.get();
        if (pageSnap.empty) break;

        for (const doc of pageSnap.docs) {
          lastId = doc.id;
          const raw = doc.data() || {};
          const effectiveRole = resolveEffectiveRootRole(raw.relPath || "", raw.rootRole || "staging");
          const d = Object.assign({ driveFileId: doc.id }, raw, { rootRole: effectiveRole });
          fileRecords[doc.id] = d;
          if (effectiveRole === "canonical") hasCanonicalAny = true;
          if (d.state === "quarantined") quarantinedFiles += 1;
          else if (d.state === "purged") purgedFiles += 1;
          else if (d.state === "present") {
            if (effectiveRole === "canonical") canonicalFiles += 1;
            else if (effectiveRole === "quarantine") quarantinedFiles += 1;
            else stagingFiles += 1;
            if (d.previouslyDeleted) previouslyDeletedFiles += 1;
          }
        }
        if (pageSnap.size < PAGE_SIZE) break;
      }

      // Build exact cached `stats/diff_summary` for photo-diff's `?summary=true` fast-path.
      for (const [docId, d] of Object.entries(fileRecords)) {
        if (
          hasCanonicalAny &&
          d.rootRole !== "canonical" &&
          d.state !== "quarantined" &&
          d.state !== "purged"
        ) {
          continue;
        }
        const entry = mapFileDocToEntry(docId, d);
        if (!entry || !diffByStatus[entry.status]) continue;
        diffByStatus[entry.status].count += 1;
        diffByStatus[entry.status].size_bytes += entry.size_bytes;
        if (entry.updated_at && (!diffLastModified || entry.updated_at > diffLastModified)) {
          diffLastModified = entry.updated_at;
        }
      }

      const zoneSummary = computeZoneStatsAndOverlap({ fileRecords, folderMap, now });
      const locationClusters = computeLocationClusters({ fileRecords, now });
      const importSummary = computeImportPiles({ fileRecords, now });
      const coherenceReport = computeArchiveCoherenceReport({
        fileRecords,
        folderMap,
        eventDrafts,
        now,
      });
      const dupGroups = computeDuplicateGroups(fileRecords, now);
      const dupExtraBytes = Object.values(dupGroups).reduce(
        (sum, g) => sum + Number(g.extraBytes || 0),
        0
      );

      const dismissedKeys = new Set();
      const existingPropIds = new Set();
      for (const pDoc of existingPropSnap.docs) {
        existingPropIds.add(pDoc.id);
        const pd = pDoc.data() || {};
        if (pd.dedupeKey && (pd.status === "dismissed" || pd.status === "accepted")) {
          dismissedKeys.add(String(pd.dedupeKey));
        }
      }

      const burstProposals = detectBurstProposalsFromRecords(fileRecords, {
        windowSeconds: burstWindowSeconds,
        minSize: burstMinSize,
        dismissedKeys,
        now,
      });

      const ops = [];
      const nextDupIds = new Set(Object.keys(dupGroups));
      for (const [sha, gDoc] of Object.entries(dupGroups)) {
        ops.push({ path: `duplicateGroups/${sha}`, data: gDoc });
      }
      for (const oldDoc of existingDupSnap.docs) {
        if (!nextDupIds.has(oldDoc.id)) {
          ops.push({ path: `duplicateGroups/${oldDoc.id}`, data: null });
        }
      }

      let newProposalsCount = 0;
      for (const prop of burstProposals) {
        if (!existingPropIds.has(prop.proposalId)) {
          ops.push({ path: `proposals/${prop.proposalId}`, data: prop });
          newProposalsCount += 1;
        }
      }

      const canonMult = zoneSummary?.zones?.canonical?.multiplicity || null;
      const trueDupGroups = hasCanonicalAny && canonMult ? canonMult.duplicateGroupCount : nextDupIds.size;
      const trueDupExtraBytes = hasCanonicalAny && canonMult ? canonMult.extraBytes : dupExtraBytes;
      if (statsSnap.exists) {
        ops.push({
          path: "stats/library",
          data: {
            duplicateGroupCount: trueDupGroups,
            duplicateExtraBytes: trueDupExtraBytes,
            canonicalFiles,
            stagingFiles,
            quarantinedFiles,
            purgedFiles,
            tombstoneCount: Number(tombstonesCount || 0),
            stackCount: Number(stacksCount || 0),
            lastSyncedAt: now,
          },
          merge: true,
        });
      }

      ops.push({
        path: "stats/zones",
        data: Object.assign({}, zoneSummary, {
          quarantinedFiles,
          purgedFiles,
          tombstoneCount: Number(tombstonesCount || 0),
          stackCount: Number(stacksCount || 0),
        }),
      });

      ops.push({
        path: "stats/locations",
        data: locationClusters,
      });

      ops.push({
        path: "stats/imports",
        data: importSummary,
      });

      ops.push({
        path: "stats/coherence",
        data: coherenceReport,
      });

      ops.push({
        path: "stats/diff_summary",
        data: {
          scope: hasCanonicalAny ? "canonical" : "all",
          by_status: diffByStatus,
          digest_sha256: computeSummaryDigest(diffByStatus),
          last_modified: diffLastModified,
          updatedAt: now,
        },
      });

      const writes = ops.length ? await commitBatchedWrites(ops) : 0;
      return {
        duplicateGroupCount: nextDupIds.size,
        duplicateExtraBytes: dupExtraBytes,
        burstProposalsDetected: burstProposals.length,
        newProposalsWritten: newProposalsCount,
        canonicalFiles,
        stagingFiles,
        quarantinedFiles,
        purgedFiles,
        previouslyDeletedFiles,
        tombstoneCount: Number(tombstonesCount || 0),
        stackCount: Number(stacksCount || 0),
        zones: zoneSummary,
        locationsMeta: {
          precisionDeg: locationClusters.precisionDeg,
          canonical: {
            totalGeotagged: locationClusters.zones.canonical.totalGeotagged,
            clusterCount: locationClusters.zones.canonical.clusterCount,
          },
          staging: {
            totalGeotagged: locationClusters.zones.staging.totalGeotagged,
            clusterCount: locationClusters.zones.staging.clusterCount,
          },
        },
        writes,
        elapsedMs: Date.now() - startedMs,
      };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error("analyzeLibraryCuration failed", { error: msg, stack: err && err.stack });
      throw err instanceof HttpsError
        ? err
        : new HttpsError("internal", `Curation analysis failed: ${msg.slice(0, 240)}`);
    }
  }
);

// --- photo-diff Index API: GET /api/v1/index (spec/openapi.yaml v1.0) ---

const INDEX_API_FIELDS = [
  "driveFileId",
  "relPath",
  "name",
  "originalRelPath",
  "sizeBytes",
  "sha256",
  "state",
  "rootRole",
  "deleteReason",
  "quarantineReason",
  "tombstoneMatch",
  "mimeType",
  "firstSeenAt",
  "createdTime",
  "lastSeenAt",
  "purgedAt",
  "quarantinedAt",
  "curationUpdatedAt",
  "modifiedTime",
];

/**
 * HTTP endpoint implementing `kreier/photo-diff` `GET /api/v1/index` (`schema_version: "1.0"`).
 * Exposed via Firebase Hosting rewrite at `https://photo-gc.web.app/api/v1/index`.
 *
 * Authentication: Bearer token validated against Secret Manager secret `PHOTO_GC_API_TOKEN`.
 * Supports `?summary=true` (1-2 cached Firestore reads), `?since=<ISO8601>`, and `?cursor=<tok>&limit=<n>`.
 */
exports.indexApi = onRequest(
  {
    region: "us-west1",
    memory: "512MiB",
    timeoutSeconds: 120,
    maxInstances: 4,
    secrets: [PHOTO_GC_API_TOKEN],
    cors: false,
  },
  async (req, res) => {
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Cache-Control", "no-store");

    if (req.method !== "GET") {
      res.set("Allow", "GET");
      res.status(405).json({
        error: "method_not_allowed",
        message: "Only GET is supported on /api/v1/index.",
      });
      return;
    }

    const authCheck = verifyBearerToken(
      req.headers && req.headers.authorization,
      PHOTO_GC_API_TOKEN.value()
    );
    if (!authCheck.ok) {
      res.set("WWW-Authenticate", 'Bearer realm="photo-diff-index"');
      res.status(authCheck.statusCode).json({
        error: authCheck.error,
        message: authCheck.message,
      });
      return;
    }

    const parsed = parseIndexQuery(req.query || {});
    if (!parsed.ok) {
      res.status(parsed.statusCode).json({
        error: parsed.error,
        message: parsed.message,
      });
      return;
    }

    const generatedAt = toUtcIso(new Date());

    try {
      // Summary fast-path: reads cached `stats/diff_summary` and `stats/library` ONLY (never scans files/).
      if (parsed.isSummary) {
        const [diffSnap, libSnap] = await Promise.all([
          db.collection("stats").doc("diff_summary").get(),
          db.collection("stats").doc("library").get(),
        ]);
        const summary = buildSummaryResponse({
          diffSummary: diffSnap.exists ? diffSnap.data() || null : null,
          libraryStats: libSnap.exists ? libSnap.data() || null : null,
          generatedAt,
        });
        res.status(200).json(summary);
        return;
      }

      // Determine whether a canonical (`library`) root is active so we compare apples-to-apples with DS216+II `/photo`.
      const [canonRootSnap, diffSnap, libSnap] = await Promise.all([
        db.collection("scanRoots").where("role", "==", "canonical").limit(1).get(),
        db.collection("stats").doc("diff_summary").get(),
        db.collection("stats").doc("library").get(),
      ]);
      const scopeCanonical = !canonRootSnap.empty;
      const summaryBase = buildSummaryResponse({
        diffSummary: diffSnap.exists ? diffSnap.data() || null : null,
        libraryStats: libSnap.exists ? libSnap.data() || null : null,
        generatedAt,
      });

      const fetchLimit = parsed.limit + 1;
      let query = db.collection("files").select(...INDEX_API_FIELDS);

      if (parsed.since) {
        query = query
          .where("lastSeenAt", ">=", parsed.since)
          .orderBy("lastSeenAt", "asc")
          .orderBy(admin.firestore.FieldPath.documentId(), "asc");
        if (parsed.cursor && parsed.cursor.u) {
          query = query.startAfter(parsed.cursor.u, parsed.cursor.id);
        } else if (parsed.cursor && parsed.cursor.id) {
          query = query.startAfter(parsed.since, parsed.cursor.id);
        }
      } else {
        if (scopeCanonical) {
          query = query.where("rootRole", "==", "canonical");
        }
        query = query.orderBy(admin.firestore.FieldPath.documentId(), "asc");
        if (parsed.cursor && parsed.cursor.id) {
          query = query.startAfter(parsed.cursor.id);
        }
      }

      const snap = await query.limit(fetchLimit).get();
      const docs = snap.docs;
      const hasMore = docs.length > parsed.limit;
      const pageDocs = hasMore ? docs.slice(0, parsed.limit) : docs;

      const entries = [];
      for (const docSnap of pageDocs) {
        const d = docSnap.data() || {};
        if (
          parsed.since &&
          scopeCanonical &&
          d.rootRole !== "canonical" &&
          d.state !== "quarantined" &&
          d.state !== "purged"
        ) {
          continue;
        }
        const mapped = mapFileDocToEntry(docSnap.id, d);
        if (mapped) entries.push(mapped);
      }

      let nextCursor = null;
      if (hasMore && pageDocs.length > 0) {
        const lastDoc = pageDocs[pageDocs.length - 1];
        const lastData = lastDoc.data() || {};
        nextCursor = parsed.since
          ? encodeCursor({ u: String(lastData.lastSeenAt || parsed.since), id: lastDoc.id })
          : encodeCursor({ id: lastDoc.id });
      }

      const payload = buildFullResponse({
        entries,
        totalFiles: summaryBase.total_files,
        totalBytes: summaryBase.total_bytes,
        since: parsed.since,
        cursorRaw: parsed.cursorRaw,
        nextCursor,
        hasMore,
        limit: parsed.limit,
        generatedAt,
      });
      res.status(200).json(payload);
    } catch (err) {
      const code = err && err.code;
      const msg = err && err.message ? err.message : String(err);
      if (code === 8 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
        res.set("Retry-After", "60");
        res.status(429).json({
          error: "rate_limited",
          message: "Quota temporarily exceeded; retry after 60 seconds.",
          retry_after_seconds: 60,
        });
        return;
      }
      logger.error("indexApi failed", { code, error: msg });
      res.status(500).json({
        error: "internal_error",
        message: "Failed to serve index response.",
      });
    }
  }
);

// --- Deliberately Activated Service-Account Drive Edit Functions (ADR-0002 / ADR-0010) ---

function formatDriveEditError(err, actionLabel) {
  const status = Number(
    (err && (err.code || err.status || (err.response && err.response.status))) || 0
  );
  const msg = err && err.message ? err.message : String(err);
  if (status === 403 && /insufficient|permission|forbidden/i.test(msg)) {
    return `${actionLabel} denied: grant Editor role on this Drive folder to indexer@photo-gc.iam.gserviceaccount.com.`;
  }
  if (status === 403 && /quota/i.test(msg)) {
    return `${actionLabel} blocked by Drive quota: service accounts cannot create new files in personal My Drive.`;
  }
  return `${actionLabel} failed: ${msg.slice(0, 240)}`;
}

/**
 * Rename an existing Google Drive folder using the service account (Editor role).
 * Requires `syncState/drive_edit.enabled === true` (deliberate UI switch).
 */
exports.renameDriveFolder = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 4,
  },
  async (request) => {
    assertAuthorized(request);
    await assertDriveEditEnabled();

    const folderId =
      request.data && typeof request.data.folderId === "string"
        ? request.data.folderId.trim()
        : "";
    if (!DRIVE_ID_RE.test(folderId)) {
      throw new HttpsError("invalid-argument", "Valid folderId is required.");
    }

    const check = validateDriveFolderName(request.data && request.data.newName);
    if (!check.valid) {
      throw new HttpsError("invalid-argument", check.error);
    }
    const newName = check.name;

    try {
      const drive = await getDriveWriteClient();
      const metaResp = await drive.files.get({
        fileId: folderId,
        fields: "id,name,mimeType,parents,trashed",
        supportsAllDrives: true,
      });
      const before = metaResp && metaResp.data ? metaResp.data : {};
      if (before.mimeType !== GOOGLE_FOLDER_MIME) {
        throw new HttpsError("failed-precondition", "Target Drive ID is not a folder.");
      }
      if (before.trashed) {
        throw new HttpsError("failed-precondition", "Target folder is in Drive Trash.");
      }

      const oldName = String(before.name || "");
      const now = new Date().toISOString();
      const folderRef = db.collection("folders").doc(folderId);
      const folderSnap = await folderRef.get();
      const folderData = folderSnap.exists ? folderSnap.data() || {} : {};
      const oldRelPath = String(folderData.relPath || oldName);
      const newRelPath = computeRenamedFolderRelPath(oldRelPath, newName);

      if (oldName !== newName) {
        await drive.files.update({
          fileId: folderId,
          requestBody: { name: newName },
          fields: "id,name,parents",
          supportsAllDrives: true,
        });
      }

      const ops = [
        {
          path: `folders/${folderId}`,
          data: { name: newName, relPath: newRelPath, lastSeenAt: now },
          merge: true,
        },
        {
          path: `events/${folderId}`,
          data: { currentName: newName, relPath: newRelPath, targetFolderName: newName, updatedAt: now },
          merge: true,
        },
        {
          path: `scanEvents/edit_ren_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
          data: {
            eventId: `edit_ren_${folderId}_${Date.now()}`,
            scanRunId: `ui_edit_${now.slice(0, 10)}`,
            seq: 0,
            eventType: "op_rename_completed",
            entityType: "folder",
            entityId: folderId,
            actor: (request.auth && request.auth.token && request.auth.token.email) || "authorized_user",
            relPath: newRelPath,
            occurredAt: now,
            details: {
              via: "service_account_edit",
              previousName: oldName,
              resultName: newName,
              previousRelPath: oldRelPath,
              resultRelPath: newRelPath,
            },
          },
          merge: false,
        },
      ];

      // Update immediate child folder relPath strings in Firestore so the Events view stays consistent.
      const prefix = oldRelPath ? `${oldRelPath}/` : "";
      if (prefix && oldRelPath !== newRelPath) {
        const allFoldersSnap = await db.collection("folders").get();
        for (const d of allFoldersSnap.docs) {
          if (d.id === folderId) continue;
          const rp = String((d.data() || {}).relPath || "");
          if (rp.startsWith(prefix)) {
            ops.push({
              path: `folders/${d.id}`,
              data: { relPath: `${newRelPath}/${rp.slice(prefix.length)}`, lastSeenAt: now },
              merge: true,
            });
          }
        }
      }

      await commitBatchedWrites(ops);
      return {
        status: "completed",
        folderId,
        previousName: oldName,
        newName,
        previousRelPath: oldRelPath,
        newRelPath,
      };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error("renameDriveFolder failed", { folderId, newName, error: err && err.message });
      throw new HttpsError("failed-precondition", formatDriveEditError(err, "Folder rename"));
    }
  }
);

/**
 * Update the content of an EXISTING `README.md` file inside a Google Drive folder
 * using the service account (Editor role). Refuses creation if no `README.md` exists
 * because service accounts have 0 GB personal Drive quota.
 */
exports.updateDriveReadme = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 4,
  },
  async (request) => {
    assertAuthorized(request);
    await assertDriveEditEnabled();

    const folderId =
      request.data && typeof request.data.folderId === "string"
        ? request.data.folderId.trim()
        : "";
    if (!DRIVE_ID_RE.test(folderId)) {
      throw new HttpsError("invalid-argument", "Valid folderId is required.");
    }
    const content =
      request.data && typeof request.data.content === "string"
        ? request.data.content
        : "";
    if (!content.trim()) {
      throw new HttpsError("invalid-argument", "README.md content cannot be empty.");
    }
    if (content.length > 200000) {
      throw new HttpsError("invalid-argument", "README.md content exceeds 200 KB limit.");
    }

    try {
      const drive = await getDriveWriteClient();
      const searchResp = await drive.files.list({
        q: `'${folderId}' in parents and name = 'README.md' and trashed = false`,
        pageSize: 5,
        fields: "files(id,name,mimeType,modifiedTime)",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      const hits = (searchResp && searchResp.data && searchResp.data.files) || [];
      if (!hits.length) {
        throw new HttpsError(
          "failed-precondition",
          "No README.md exists in this folder yet. Service accounts cannot create new files in personal My Drive — create a template README.md first (Apps Script, local sync, or kreier.sync@gmail.com OAuth2), then update it here."
        );
      }

      const readmeFile = hits[0];
      await drive.files.update({
        fileId: readmeFile.id,
        media: {
          mimeType: "text/markdown",
          body: Readable.from([Buffer.from(content, "utf8")]),
        },
        fields: "id,name,modifiedTime",
        supportsAllDrives: true,
      });

      const now = new Date().toISOString();
      await commitBatchedWrites([
        {
          path: `folders/${folderId}`,
          data: { hasReadme: true, readmeFileId: readmeFile.id, readmeUpdatedAt: now },
          merge: true,
        },
        {
          path: `events/${folderId}`,
          data: { driveReadmeFileId: readmeFile.id, readmeUpdatedAt: now, updatedAt: now },
          merge: true,
        },
      ]);

      return {
        status: "completed",
        folderId,
        readmeFileId: readmeFile.id,
        updatedAt: now,
      };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error("updateDriveReadme failed", { folderId, error: err && err.message });
      throw new HttpsError("failed-precondition", formatDriveEditError(err, "README.md update"));
    }
  }
);

/**
 * Fast read-only check of all `README.md` files on Google Drive inside `library/`.
 * Lists all README.md files in 1–2 queries, downloads & parses YAML frontmatter in
 * parallel batches, and syncs `folders/{id}.hasReadme`, `events/{id}`, and `stats/events`.
 */
exports.syncEventReadmesFromDrive = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 300,
    maxInstances: 2,
  },
  async (request) => {
    assertAuthorized(request);
    const parseContent = !(request.data && request.data.parseContent === false);
    const startedMs = Date.now();
    const now = new Date().toISOString();

    try {
      const [drive, foldersSnap, existingEventsSnap] = await Promise.all([
        getDriveClient(),
        db.collection("folders").get(),
        db.collection("events").get(),
      ]);

      const libraryEventFolders = new Map();
      const librarySubfolders = new Map();
      const previouslyMarked = new Set();
      for (const d of foldersSnap.docs) {
        const fd = d.data() || {};
        const rp = String(fd.relPath || "");
        const parts = rp.split("/");
        if (parts.length === 3 && parts[0] === "library" && /^\d{4}$/.test(parts[1])) {
          libraryEventFolders.set(d.id, { id: d.id, ...fd });
        } else if (parts.length === 4 && parts[0] === "library" && /^\d{4}$/.test(parts[1])) {
          librarySubfolders.set(d.id, { id: d.id, ...fd });
        }
        if (fd.hasReadme) previouslyMarked.add(d.id);
      }

      const existingEventsById = {};
      for (const d of existingEventsSnap.docs) {
        existingEventsById[d.id] = d.data() || {};
      }

      // Single bulk Drive query for all README.md files
      const readmeFiles = await listAllByQuery(
        drive,
        "name = 'README.md' and trashed = false",
        "id,name,parents,modifiedTime,size"
      );

      const matched = [];
      const foundFolderIds = new Set();
      let subReadmeFoundCount = 0;
      for (const rf of readmeFiles) {
        const parents = Array.isArray(rf.parents) ? rf.parents : [];
        for (const pid of parents) {
          if (libraryEventFolders.has(pid) && !foundFolderIds.has(pid)) {
            foundFolderIds.add(pid);
            matched.push({ folderId: pid, file: rf, folder: libraryEventFolders.get(pid), isSubfolder: false });
          } else if (librarySubfolders.has(pid) && !foundFolderIds.has(pid)) {
            foundFolderIds.add(pid);
            subReadmeFoundCount += 1;
            matched.push({ folderId: pid, file: rf, folder: librarySubfolders.get(pid), isSubfolder: true });
          }
        }
      }

      const ops = [];
      let parsedCount = 0;
      let parseErrors = 0;
      let geotaggedCount = 0;
      let withPeopleCount = 0;

      const CONCURRENCY = 12;
      for (let i = 0; i < matched.length; i += CONCURRENCY) {
        const wave = matched.slice(i, i + CONCURRENCY);
        await Promise.all(
          wave.map(async ({ folderId, file, folder, isSubfolder }) => {
            const rp = String(folder.relPath || "");
            const parts = rp.split("/");
            const year = parts[1] || "";
            const currentName = isSubfolder ? parts[3] || folder.name || "" : parts[2] || folder.name || "";
            const parentRelPath = isSubfolder ? parts.slice(0, 3).join("/") : "";

            ops.push({
              path: `folders/${folderId}`,
              data: {
                hasReadme: true,
                readmeFileId: file.id,
                readmeModifiedAt: file.modifiedTime || now,
              },
              merge: true,
            });

            const evPatch = {
              folderId,
              relPath: rp,
              year,
              currentName,
              ...(isSubfolder ? { isSubfolder: true, parentRelPath } : {}),
              driveReadmeFileId: file.id,
              readmeModifiedAt: file.modifiedTime || now,
              readmeSyncedAt: now,
              updatedAt: now,
            };

            if (parseContent) {
              try {
                const resp = await drive.files.get(
                  { fileId: file.id, alt: "media", supportsAllDrives: true },
                  { responseType: "text" }
                );
                const rawText = typeof resp.data === "string" ? resp.data : String(resp.data || "");
                const fm = parseEventReadmeFrontmatter(rawText);
                const prev = existingEventsById[folderId] || {};

                evPatch.eventId = fm.id || prev.eventId || "";
                evPatch.title = fm.title || prev.title || "";
                evPatch.date_start = fm.date_start || prev.date_start || "";
                evPatch.date_end = fm.date_end || prev.date_end || evPatch.date_start;
                evPatch.location = fm.location !== undefined ? fm.location : prev.location || "";
                evPatch.geo = fm.geo !== undefined ? fm.geo : prev.geo || "";
                evPatch.people = Array.isArray(fm.people) ? fm.people : [];
                evPatch.tags = Array.isArray(fm.tags) ? fm.tags : [];
                evPatch.cover = fm.cover !== undefined ? fm.cover : prev.cover || "";
                evPatch.visibility = fm.visibility || "private";
                evPatch.body = fm.body || "";
                parsedCount += 1;
                if (!isSubfolder) {
                  if (evPatch.location || evPatch.geo) geotaggedCount += 1;
                  if (evPatch.people.length > 0) withPeopleCount += 1;
                }
              } catch (err) {
                parseErrors += 1;
                logger.warn("Could not parse README.md", {
                  folderId,
                  fileId: file.id,
                  error: err && err.message,
                });
              }
            }

            ops.push({ path: `events/${folderId}`, data: evPatch, merge: true });
          })
        );
      }

      // Clear stale hasReadme flags if README.md was removed from Drive
      let clearedCount = 0;
      for (const fid of previouslyMarked) {
        if (!foundFolderIds.has(fid) && (libraryEventFolders.has(fid) || librarySubfolders.has(fid))) {
          ops.push({
            path: `folders/${fid}`,
            data: { hasReadme: false, readmeFileId: null },
            merge: true,
          });
          clearedCount += 1;
        }
      }

      const topReadmeFoundCount = matched.length - subReadmeFoundCount;
      const summary = {
        totalEventFolders: libraryEventFolders.size,
        readmeFoundCount: topReadmeFoundCount,
        readmeMissingCount: Math.max(0, libraryEventFolders.size - topReadmeFoundCount),
        subfolderTotal: librarySubfolders.size,
        subfolderReadmeFoundCount: subReadmeFoundCount,
        subfolderReadmeMissingCount: Math.max(0, librarySubfolders.size - subReadmeFoundCount),
        readmeParsedCount: parsedCount,
        readmeParseErrors: parseErrors,
        clearedStaleFlags: clearedCount,
        geotaggedCount,
        withPeopleCount,
        lastReadmeSyncAt: now,
        updatedAt: now,
      };
      ops.push({ path: "stats/events", data: summary, merge: true });

      await commitBatchedWrites(ops);
      return {
        status: "completed",
        elapsedMs: Date.now() - startedMs,
        totalDriveReadmesFound: readmeFiles.length,
        summary,
      };
    } catch (err) {
      logger.error("syncEventReadmesFromDrive failed", { error: err && err.message });
      throw new HttpsError(
        "internal",
        `README.md sync failed: ${err && err.message ? err.message.slice(0, 220) : String(err)}`
      );
    }
  }
);

/**
 * Fast read-only refresh of `library/` folder names from Google Drive so
 * canonical naming status updates immediately without running a full file scan.
 */
exports.resolveMapUrl = onCall(
  {
    region: "us-west1",
    memory: "256MiB",
    timeoutSeconds: 20,
    maxInstances: 4,
  },
  async (request) => {
    assertAuthorized(request);
    const rawUrl = String((request.data && request.data.url) || "").trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      throw new HttpsError("invalid-argument", "Provide a valid http(s) Google Maps link.");
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch (_e) {
      throw new HttpsError("invalid-argument", "Invalid URL.");
    }
    const allowedHosts = /^(?:maps\.app\.goo\.gl|goo\.gl)$/i;
    if (!allowedHosts.test(parsed.hostname)) {
      throw new HttpsError("invalid-argument", "Only maps.app.goo.gl and goo.gl short links are allowed.");
    }
    try {
      const resp = await fetch(rawUrl, { method: "GET", redirect: "follow" });
      const resolvedUrl = resp && resp.url ? String(resp.url) : rawUrl;
      return { resolvedUrl };
    } catch (err) {
      throw new HttpsError(
        "unavailable",
        `Could not expand map link: ${err && err.message ? err.message.slice(0, 140) : String(err)}`
      );
    }
  }
);

exports.refreshEventFoldersFromDrive = onCall(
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
    const now = new Date().toISOString();

    try {
      const [drive, foldersSnap] = await Promise.all([
        getDriveClient(),
        db.collection("folders").get(),
      ]);

      const existing = new Map();
      for (const d of foldersSnap.docs) {
        existing.set(d.id, d.data() || {});
      }

      // List all non-trashed folders in Drive (~3-7 pages)
      const driveFolders = await listAllByQuery(
        drive,
        `mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
        "id,name,parents"
      );
      const byId = new Map();
      for (const df of driveFolders) byId.set(df.id, df);

      const ops = [];
      let renamedCount = 0;
      let removedCount = 0;
      const hasLibraryRoot = driveFolders.some(
        (df) => String(df.name || "").toLowerCase() === "library"
      );

      // Resolve updated names & relPaths for known library folders
      const resolveRelPath = (id, depth = 0) => {
        if (depth > 15) return "";
        const df = byId.get(id);
        if (!df) return "";
        const p = Array.isArray(df.parents) && df.parents[0] ? df.parents[0] : "";
        if (!p || !byId.has(p) || String(df.name || "").toLowerCase() === "photo-gc") {
          return String(df.name || "");
        }
        const parentRel = resolveRelPath(p, depth + 1);
        if (!parentRel || parentRel.toLowerCase() === "photo-gc") return String(df.name || "");
        return `${parentRel}/${df.name || ""}`;
      };

      for (const [fid, fd] of existing.entries()) {
        const df = byId.get(fid);
        const oldRel = String(fd.relPath || "");
        if (!df) {
          if (hasLibraryRoot && oldRel.startsWith("library/")) {
            removedCount += 1;
            ops.push({ path: `folders/${fid}`, data: null });
          }
          continue;
        }
        const oldName = String(fd.name || "");
        const newName = String(df.name || "");
        const computedRel = resolveRelPath(fid);
        const isLib = oldRel.startsWith("library/") || computedRel.startsWith("library/");
        if (!isLib) continue;

        const nextRel = computedRel || oldRel;
        if (oldName !== newName || oldRel !== nextRel) {
          renamedCount += 1;
          ops.push({
            path: `folders/${fid}`,
            data: { name: newName, relPath: nextRel, lastSeenAt: now },
            merge: true,
          });
        }
      }

      ops.push({
        path: "stats/events",
        data: { lastFolderCheckAt: now, updatedAt: now },
        merge: true,
      });

      await commitBatchedWrites(ops);
      return {
        status: "completed",
        elapsedMs: Date.now() - startedMs,
        renamedDetected: renamedCount,
        removedStale: removedCount,
        foldersChecked: driveFolders.length,
        checkedAt: now,
      };
    } catch (err) {
      logger.error("refreshEventFoldersFromDrive failed", { error: err && err.message });
      throw new HttpsError(
        "internal",
        `Folder refresh failed: ${err && err.message ? err.message.slice(0, 220) : String(err)}`
      );
    }
  }
);

// --- Option B: Template Folder Pool (`library/_template/event-001` .. `event-N`) ---

const TEMPLATE_SLOT_RE = /^event-(\d+)$/i;

function parseTemplateSlotNumber(name) {
  const m = String(name || "").match(TEMPLATE_SLOT_RE);
  return m ? parseInt(m[1], 10) : Number.POSITIVE_INFINITY;
}

async function resolveLibraryFolderId(drive) {
  const snap = await db.collection("folders").where("relPath", "==", "library").limit(1).get();
  if (!snap.empty) {
    return snap.docs[0].id;
  }
  const resp = await drive.files.list({
    q: `name = 'library' and mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
    pageSize: 5,
    fields: "files(id,name)",
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const hits = (resp && resp.data && resp.data.files) || [];
  return hits.length ? hits[0].id : null;
}

async function inspectTemplatePool(drive, libraryFolderId) {
  if (!libraryFolderId) {
    return {
      found: false,
      libraryFolderId: null,
      templateFolderId: null,
      templateFolderName: null,
      totalSlots: 0,
      availableCount: 0,
      readySlots: [],
      sampleNames: [],
    };
  }

  const tplResp = await drive.files.list({
    q: `'${libraryFolderId}' in parents and (name = '_template' or name = '_templates') and mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
    pageSize: 5,
    fields: "files(id,name)",
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  const tplFolders = (tplResp && tplResp.data && tplResp.data.files) || [];
  if (!tplFolders.length) {
    return {
      found: false,
      libraryFolderId,
      templateFolderId: null,
      templateFolderName: null,
      totalSlots: 0,
      availableCount: 0,
      readySlots: [],
      sampleNames: [],
    };
  }

  // Prefer `_template` if both somehow exist.
  tplFolders.sort((a, b) => (a.name === "_template" ? -1 : b.name === "_template" ? 1 : 0));
  const templateFolder = tplFolders[0];

  const slotFolders = await listAllByQuery(
    drive,
    `'${templateFolder.id}' in parents and mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
    "id,name"
  );
  const matchingSlots = slotFolders
    .filter((f) => TEMPLATE_SLOT_RE.test(String(f.name || "")))
    .sort((a, b) => parseTemplateSlotNumber(a.name) - parseTemplateSlotNumber(b.name));

  if (!matchingSlots.length) {
    return {
      found: true,
      libraryFolderId,
      templateFolderId: templateFolder.id,
      templateFolderName: templateFolder.name,
      totalSlots: 0,
      availableCount: 0,
      readySlots: [],
      sampleNames: [],
    };
  }

  const slotIds = new Set(matchingSlots.map((f) => f.id));
  const readmeBySlot = new Map();
  const readmes = await listAllByQuery(
    drive,
    "name = 'README.md' and trashed = false",
    "id,name,parents"
  );
  for (const rf of readmes) {
    const parents = Array.isArray(rf.parents) ? rf.parents : [];
    for (const pid of parents) {
      if (slotIds.has(pid) && !readmeBySlot.has(pid)) {
        readmeBySlot.set(pid, rf.id);
      }
    }
  }

  const readySlots = matchingSlots
    .filter((s) => readmeBySlot.has(s.id))
    .map((s) => ({ id: s.id, name: s.name, readmeFileId: readmeBySlot.get(s.id) }));

  return {
    found: true,
    libraryFolderId,
    templateFolderId: templateFolder.id,
    templateFolderName: templateFolder.name,
    totalSlots: matchingSlots.length,
    availableCount: readySlots.length,
    readySlots,
    sampleNames: readySlots.slice(0, 5).map((s) => s.name),
  };
}

/**
 * Read-only check of the `library/_template` (or `_templates`) slot pool.
 */
exports.getTemplatePoolStatus = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 4,
  },
  async (request) => {
    assertAuthorized(request);
    try {
      const drive = await getDriveClient();
      const libraryFolderId = await resolveLibraryFolderId(drive);
      const pool = await inspectTemplatePool(drive, libraryFolderId);
      return {
        found: pool.found,
        libraryFolderId: pool.libraryFolderId,
        templateFolderId: pool.templateFolderId,
        templateFolderName: pool.templateFolderName,
        totalSlots: pool.totalSlots,
        availableCount: pool.availableCount,
        sampleNames: pool.sampleNames,
      };
    } catch (err) {
      logger.error("getTemplatePoolStatus failed", { error: err && err.message });
      throw new HttpsError(
        "internal",
        `Template pool check failed: ${err && err.message ? err.message.slice(0, 220) : String(err)}`
      );
    }
  }
);

/**
 * Consume one pre-created `library/_template/event-NNN` folder (with its
 * user-owned `README.md`), move it to `library/YYYY/`, rename it to
 * `targetFolderName`, overwrite `README.md`, and move the specified Drive files
 * into it (0 extra quota, preserves `driveFileId`).
 *
 * Requires `syncState/drive_edit.enabled === true`.
 */
exports.consumeTemplateAndImport = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 300,
    maxInstances: 2,
  },
  async (request) => {
    assertAuthorized(request);
    await assertDriveEditEnabled();

    const data = request.data || {};
    const year = String(data.year || "").trim();
    if (!/^\d{4}$/.test(year)) {
      throw new HttpsError("invalid-argument", "Valid 4-digit year is required.");
    }
    const nameCheck = validateDriveFolderName(data.targetFolderName);
    if (!nameCheck.valid) {
      throw new HttpsError("invalid-argument", nameCheck.error);
    }
    const targetFolderName = nameCheck.name;

    const readmeContent = typeof data.readmeContent === "string" ? data.readmeContent : "";
    if (!readmeContent.trim()) {
      throw new HttpsError("invalid-argument", "readmeContent cannot be empty.");
    }
    if (readmeContent.length > 200000) {
      throw new HttpsError("invalid-argument", "readmeContent exceeds 200 KB limit.");
    }

    const rawFileIds = Array.isArray(data.driveFileIds) ? data.driveFileIds : [];
    const driveFileIds = Array.from(
      new Set(
        rawFileIds
          .map((id) => String(id || "").trim())
          .filter((id) => DRIVE_ID_RE.test(id))
      )
    );
    if (driveFileIds.length > 500) {
      throw new HttpsError("invalid-argument", "Maximum 500 files per import call.");
    }

    const source = String(data.source || "").trim();
    const dateKey = String(data.dateKey || "").trim();
    const planId = String(data.planId || "").trim();
    const transferId = String(data.transferId || "").trim() || `tr_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const expectedTotal = Math.max(driveFileIds.length, Number(data.expectedTotal || 0));
    const meta = data.meta && typeof data.meta === "object" ? data.meta : {};

    try {
      const drive = await getDriveWriteClient();
      const libraryFolderId = await resolveLibraryFolderId(drive);
      if (!libraryFolderId) {
        throw new HttpsError("failed-precondition", "Could not find `library/` folder on Google Drive.");
      }

      const pool = await inspectTemplatePool(drive, libraryFolderId);
      if (!pool.found || !pool.templateFolderId) {
        throw new HttpsError(
          "failed-precondition",
          "No `library/_template` (or `_templates`) folder found. Run the Google Apps Script generator first."
        );
      }
      if (!pool.readySlots.length) {
        throw new HttpsError(
          "failed-precondition",
          "Template pool is empty (0 unused `event-NNN` folders with `README.md`). Re-run the Google Apps Script generator to add 100 more slots."
        );
      }

      // Resolve or create `library/YYYY` (creating a folder uses 0 bytes of quota).
      let yearFolderId = null;
      const yearSnap = await db
        .collection("folders")
        .where("relPath", "==", `library/${year}`)
        .limit(1)
        .get();
      if (!yearSnap.empty) {
        yearFolderId = yearSnap.docs[0].id;
      } else {
        const yList = await drive.files.list({
          q: `'${libraryFolderId}' in parents and name = '${year}' and mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
          pageSize: 5,
          fields: "files(id,name)",
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        });
        const yHits = (yList && yList.data && yList.data.files) || [];
        if (yHits.length) {
          yearFolderId = yHits[0].id;
        } else {
          const createdYear = await drive.files.create({
            requestBody: {
              name: year,
              mimeType: GOOGLE_FOLDER_MIME,
              parents: [libraryFolderId],
            },
            fields: "id,name",
            supportsAllDrives: true,
          });
          yearFolderId = createdYear.data.id;
        }
      }

      // Refuse colliding with an existing folder of the same name under `library/YYYY`.
      const safeEsc = targetFolderName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      const dupResp = await drive.files.list({
        q: `'${yearFolderId}' in parents and name = '${safeEsc}' and mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
        pageSize: 5,
        fields: "files(id,name)",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      const dupHits = (dupResp && dupResp.data && dupResp.data.files) || [];
      if (dupHits.length) {
        throw new HttpsError(
          "already-exists",
          `Folder library/${year}/${targetFolderName} already exists (id ${dupHits[0].id}). Choose a different name.`
        );
      }

      // 1. Move & rename the chosen template slot folder into `library/YYYY/<targetFolderName>`.
      const slot = pool.readySlots[0];
      const slotBefore = await drive.files.get({
        fileId: slot.id,
        fields: "id,name,parents",
        supportsAllDrives: true,
      });
      const parentsToRemove = Array.isArray(slotBefore?.data?.parents) && slotBefore.data.parents.length
        ? slotBefore.data.parents.filter((p) => p !== yearFolderId).join(",")
        : pool.templateFolderId;
      await drive.files.update({
        fileId: slot.id,
        addParents: yearFolderId,
        removeParents: parentsToRemove || undefined,
        requestBody: { name: targetFolderName },
        fields: "id,name,parents",
        supportsAllDrives: true,
      });

      // 2. Overwrite its existing user-owned `README.md`.
      await drive.files.update({
        fileId: slot.readmeFileId,
        media: {
          mimeType: "text/markdown",
          body: Readable.from([Buffer.from(readmeContent, "utf8")]),
        },
        fields: "id,name,modifiedTime",
        supportsAllDrives: true,
      });

      const eventRelPath = `library/${year}/${targetFolderName}`;
      const now = new Date().toISOString();

      // 3. Move files from RAW into the new canonical event folder (0 extra quota).
      const movedFiles = [];
      const failedFiles = [];
      const MOVE_CONCURRENCY = 6;
      for (let i = 0; i < driveFileIds.length; i += MOVE_CONCURRENCY) {
        const wave = driveFileIds.slice(i, i + MOVE_CONCURRENCY);
        await Promise.all(
          wave.map(async (fid) => {
            try {
              const fMeta = await drive.files.get({
                fileId: fid,
                fields: "id,name,parents,trashed",
                supportsAllDrives: true,
              });
              const fd = fMeta && fMeta.data ? fMeta.data : {};
              if (fd.trashed) {
                failedFiles.push({ driveFileId: fid, error: "File is in Trash" });
                return;
              }
              const oldParents = Array.isArray(fd.parents) ? fd.parents.filter((p) => p !== slot.id) : [];
              await drive.files.update({
                fileId: fid,
                addParents: slot.id,
                removeParents: oldParents.length ? oldParents.join(",") : undefined,
                fields: "id,parents",
                supportsAllDrives: true,
              });
              movedFiles.push({
                driveFileId: fid,
                name: String(fd.name || fid),
                previousParentId: oldParents[0] || "",
              });
            } catch (err) {
              failedFiles.push({
                driveFileId: fid,
                error: err && err.message ? err.message.slice(0, 180) : String(err),
              });
            }
          })
        );
      }

      // 4. Persist Firestore folder, event, file pointers, plan status & audit log.
      const actor = (request.auth && request.auth.token && request.auth.token.email) || "authorized_user";
      const ops = [
        {
          path: `folders/${yearFolderId}`,
          data: {
            folderId: yearFolderId,
            parentId: libraryFolderId,
            name: year,
            relPath: `library/${year}`,
            rootRole: "canonical",
            scanRootId: "primary",
            lastSeenAt: now,
          },
          merge: true,
        },
        {
          path: `folders/${slot.id}`,
          data: {
            folderId: slot.id,
            parentId: yearFolderId,
            name: targetFolderName,
            relPath: eventRelPath,
            rootRole: "canonical",
            scanRootId: "primary",
            hasReadme: true,
            readmeFileId: slot.readmeFileId,
            readmeUpdatedAt: now,
            directFileCount: movedFiles.length,
            totalFileCount: movedFiles.length,
            lastSeenAt: now,
          },
          merge: true,
        },
        {
          path: `events/${slot.id}`,
          data: {
            folderId: slot.id,
            eventId: meta.id || targetFolderName,
            relPath: eventRelPath,
            year,
            currentName: targetFolderName,
            targetFolderName,
            title: meta.title || targetFolderName,
            date_start: meta.date_start || dateKey || "",
            date_end: meta.date_end || meta.date_start || dateKey || "",
            location: meta.location || "",
            geo: meta.geo || "",
            people: Array.isArray(meta.people) ? meta.people : [],
            tags: Array.isArray(meta.tags) ? meta.tags : ["imported"],
            cover: meta.cover || "",
            visibility: meta.visibility || "private",
            driveReadmeFileId: slot.readmeFileId,
            readmeUpdatedAt: now,
            importedFrom: source || "raw",
            importedTemplateSlot: slot.name,
            updatedAt: now,
          },
          merge: true,
        },
        {
          path: `scanEvents/tpl_imp_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
          data: {
            eventId: `tpl_imp_${slot.id}_${Date.now()}`,
            scanRunId: `ui_import_${now.slice(0, 10)}`,
            seq: 0,
            eventType: "op_import_completed",
            entityType: "folder",
            entityId: slot.id,
            actor,
            relPath: eventRelPath,
            occurredAt: now,
            details: {
              via: "template_pool_service_account",
              templateSlot: slot.name,
              source: source || "all",
              dateKey,
              movedCount: movedFiles.length,
              failedCount: failedFiles.length,
            },
          },
          merge: false,
        },
      ];

      for (const mf of movedFiles) {
        ops.push({
          path: `files/${mf.driveFileId}`,
          data: {
            parentId: slot.id,
            relPath: `${eventRelPath}/${mf.name}`,
            rootRole: "canonical",
            state: "present",
            previousParentId: mf.previousParentId || null,
            lastSeenAt: now,
          },
          merge: true,
        });
      }

      const initLogStatus =
        expectedTotal > 0 && driveFileIds.length === 0
          ? "in_progress"
          : failedFiles.length > 0 && movedFiles.length === 0
          ? "failed"
          : failedFiles.length > 0
          ? "partial"
          : "completed";

      ops.push({
        path: `transferLogs/${transferId}`,
        data: {
          transferId,
          type: "template_import",
          status: initLogStatus,
          eventFolderId: slot.id,
          eventRelPath,
          source: source || "all",
          dateKey,
          usedTemplateName: slot.name,
          planId: planId || null,
          requestedCount: expectedTotal,
          movedCount: movedFiles.length,
          failedCount: failedFiles.length,
          movedFiles: movedFiles.slice(0, 500),
          failedFiles: failedFiles.slice(0, 500),
          lastError: failedFiles.length ? String(failedFiles[0].error || "").slice(0, 260) : null,
          actor,
          startedAt: now,
          updatedAt: now,
        },
        merge: true,
      });

      if (planId) {
        const planStatus =
          initLogStatus === "failed"
            ? "failed"
            : initLogStatus === "partial"
            ? "partial"
            : initLogStatus === "in_progress"
            ? "in_progress"
            : "executed";
        ops.push({
          path: `events/${planId}`,
          data: {
            status: planStatus,
            executedFolderId: slot.id,
            executedRelPath: eventRelPath,
            usedTemplateName: slot.name,
            transferId,
            movedCount: movedFiles.length,
            failedCount: failedFiles.length,
            executedAt: now,
            updatedAt: now,
          },
          merge: true,
        });
      }

      await commitBatchedWrites(ops);
      return {
        status: initLogStatus,
        transferId,
        eventFolderId: slot.id,
        eventRelPath,
        yearFolderId,
        readmeFileId: slot.readmeFileId,
        usedTemplateName: slot.name,
        movedCount: movedFiles.length,
        failedCount: failedFiles.length,
        failedFiles: failedFiles.slice(0, 20),
        remainingTemplates: Math.max(0, pool.availableCount - 1),
      };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error("consumeTemplateAndImport failed", { year, targetFolderName, error: err && err.message });
      throw new HttpsError("failed-precondition", formatDriveEditError(err, "Template import"));
    }
  }
);

/**
 * Chunked file mover for Import Studio live progress (moves up to 100 files per call
 * into an already-prepared canonical event folder, updating Firestore pointers and
 * incrementing `folders/{eventFolderId}` file counts).
 */
exports.moveFilesToEventFolder = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 180,
    maxInstances: 4,
  },
  async (request) => {
    assertAuthorized(request);
    await assertDriveEditEnabled();

    const data = request.data || {};
    const eventFolderId = String(data.eventFolderId || "").trim();
    const eventRelPath = String(data.eventRelPath || "").trim().replace(/^\/+|\/+$/g, "");
    if (!DRIVE_ID_RE.test(eventFolderId)) {
      throw new HttpsError("invalid-argument", "Valid eventFolderId is required.");
    }
    if (!eventRelPath || !eventRelPath.startsWith("library/")) {
      throw new HttpsError("invalid-argument", "eventRelPath must start with library/.");
    }

    const rawFileIds = Array.isArray(data.driveFileIds) ? data.driveFileIds : [];
    const driveFileIds = Array.from(
      new Set(
        rawFileIds
          .map((id) => String(id || "").trim())
          .filter((id) => DRIVE_ID_RE.test(id))
      )
    );
    if (!driveFileIds.length) {
      return { status: "completed", movedCount: 0, failedCount: 0, failedFiles: [] };
    }
    if (driveFileIds.length > 100) {
      throw new HttpsError("invalid-argument", "Maximum 100 files per move chunk.");
    }

    const planId = String(data.planId || "").trim();
    const transferId = String(data.transferId || "").trim();
    try {
      const drive = await getDriveWriteClient();
      const movedFiles = [];
      const failedFiles = [];
      const MOVE_CONCURRENCY = 6;
      for (let i = 0; i < driveFileIds.length; i += MOVE_CONCURRENCY) {
        const wave = driveFileIds.slice(i, i + MOVE_CONCURRENCY);
        await Promise.all(
          wave.map(async (fid) => {
            let fileName = fid;
            try {
              const fMeta = await drive.files.get({
                fileId: fid,
                fields: "id,name,parents,trashed,capabilities(canMoveItemWithinDrive,canEdit)",
                supportsAllDrives: true,
              });
              const fd = fMeta && fMeta.data ? fMeta.data : {};
              fileName = String(fd.name || fid);
              if (fd.trashed) {
                failedFiles.push({ driveFileId: fid, name: fileName, error: "File is in Trash" });
                return;
              }
              const oldParents = Array.isArray(fd.parents)
                ? fd.parents.filter((p) => p !== eventFolderId)
                : [];
              if (
                oldParents.length &&
                fd.capabilities &&
                fd.capabilities.canMoveItemWithinDrive === false
              ) {
                failedFiles.push({
                  driveFileId: fid,
                  name: fileName,
                  error:
                    "Service account lacks Editor permission on the source folder (e.g. raw/iCloud, raw/sCloud, raw/S24). Grant Editor to indexer@photo-gc.iam.gserviceaccount.com on raw/.",
                });
                return;
              }
              if (oldParents.length || !(Array.isArray(fd.parents) && fd.parents.includes(eventFolderId))) {
                await drive.files.update({
                  fileId: fid,
                  addParents: eventFolderId,
                  removeParents: oldParents.length ? oldParents.join(",") : undefined,
                  fields: "id,parents",
                  supportsAllDrives: true,
                });
              }
              movedFiles.push({
                driveFileId: fid,
                name: fileName,
                fromParentId: oldParents[0] || "",
              });
            } catch (err) {
              const rawMsg = err && err.message ? err.message : String(err);
              const hint = /permission|insufficient|forbidden|403/i.test(rawMsg)
                ? " (check Editor access on source raw/ folder)"
                : "";
              failedFiles.push({
                driveFileId: fid,
                name: fileName,
                error: `${rawMsg.slice(0, 180)}${hint}`,
              });
            }
          })
        );
      }

      const now = new Date().toISOString();
      const ops = [];
      for (const mf of movedFiles) {
        ops.push({
          path: `files/${mf.driveFileId}`,
          data: {
            parentId: eventFolderId,
            relPath: `${eventRelPath}/${mf.name}`,
            rootRole: "canonical",
            state: "present",
            previousParentId: mf.fromParentId || null,
            lastSeenAt: now,
          },
          merge: true,
        });
      }
      if (ops.length) {
        await commitBatchedWrites(ops);
      }
      if (movedFiles.length > 0) {
        await db
          .collection("folders")
          .doc(eventFolderId)
          .set(
            {
              directFileCount: admin.firestore.FieldValue.increment(movedFiles.length),
              totalFileCount: admin.firestore.FieldValue.increment(movedFiles.length),
              lastSeenAt: now,
            },
            { merge: true }
          );
      }
      if (planId && (movedFiles.length > 0 || failedFiles.length > 0)) {
        const planPatch = { updatedAt: now };
        if (movedFiles.length > 0) {
          planPatch.movedCount = admin.firestore.FieldValue.increment(movedFiles.length);
        }
        if (failedFiles.length > 0) {
          planPatch.failedCount = admin.firestore.FieldValue.increment(failedFiles.length);
        }
        await db.collection("events").doc(planId).set(planPatch, { merge: true });
      }
      if (transferId) {
        const logPatch = {
          transferId,
          eventFolderId,
          eventRelPath,
          updatedAt: now,
          movedCount: admin.firestore.FieldValue.increment(movedFiles.length),
          failedCount: admin.firestore.FieldValue.increment(failedFiles.length),
        };
        if (movedFiles.length > 0) {
          logPatch.movedFiles = admin.firestore.FieldValue.arrayUnion(...movedFiles.slice(0, 100));
        }
        if (failedFiles.length > 0) {
          logPatch.failedFiles = admin.firestore.FieldValue.arrayUnion(...failedFiles.slice(0, 100));
          logPatch.lastError = String(failedFiles[0].error || "").slice(0, 260);
        }
        await db.collection("transferLogs").doc(transferId).set(logPatch, { merge: true });
      }

      return {
        status: failedFiles.length && !movedFiles.length ? "failed" : failedFiles.length ? "partial" : "completed",
        movedCount: movedFiles.length,
        failedCount: failedFiles.length,
        movedFiles: movedFiles.slice(0, 30),
        failedFiles: failedFiles.slice(0, 30),
      };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      logger.error("moveFilesToEventFolder failed", { eventFolderId, error: err && err.message });
      throw new HttpsError("failed-precondition", formatDriveEditError(err, "File move chunk"));
    }
  }
);

/**
 * Reconcile previously created template event folders (e.g. `event-001`..`event-010`)
 * whose media moves failed silently before transfer logging was added, populating
 * `transferLogs/` with their exact waiting `raw/` files for 1-click Retry.
 */
exports.reconcileEmptyTemplateImports = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "512MiB",
    timeoutSeconds: 180,
    maxInstances: 2,
  },
  async (request) => {
    assertAuthorized(request);
    try {
      const drive = await getDriveClient();
      const impEvs = await db.collection("events").where("importedTemplateSlot", "!=", "").get();
      const now = new Date().toISOString();
      const actor = (request.auth && request.auth.token && request.auth.token.email) || "authorized_user";
      const results = [];
      const ops = [];

      for (const doc of impEvs.docs) {
        const ev = doc.data() || {};
        const folderId = doc.id;
        const dateKey = String(ev.date_start || "").trim();
        const yearNum = Number(ev.year || (dateKey ? dateKey.slice(0, 4) : 0));
        const source = String(ev.importedFrom || "").trim();
        if (!dateKey || !yearNum) continue;

        // Count actual media inside Drive event folder
        let children = [];
        let pt = null;
        do {
          const r = await drive.files.list({
            q: `'${folderId}' in parents and trashed = false`,
            pageSize: 1000,
            pageToken: pt || undefined,
            fields: "nextPageToken,files(id,name)",
            supportsAllDrives: true,
            includeItemsFromAllDrives: true,
          });
          children.push(...((r.data && r.data.files) || []));
          pt = (r.data && r.data.nextPageToken) || null;
        } while (pt);
        const mediaInDrive = children.filter((c) => c.name !== "README.md").length;

        // Find matching files still in raw/ for this date & source
        const fsSnap = await db
          .collection("files")
          .where("year", "==", yearNum)
          .where("takenAt", ">=", dateKey)
          .where("takenAt", "<=", `${dateKey}\uf8ff`)
          .orderBy("takenAt", "desc")
          .get();
        const srcPrefix = source && source !== "all" ? `raw/${source.toLowerCase()}/` : "raw/";
        const waiting = [];
        for (const fd of fsSnap.docs) {
          const x = fd.data() || {};
          if (x.state !== "present") continue;
          if (x.parentId === folderId) continue;
          if (x.rootRole !== "staging") continue;
          if (!String(x.relPath || "").toLowerCase().startsWith(srcPrefix)) continue;
          if (String(x.mimeType || "").startsWith("video/")) continue;
          waiting.push({
            driveFileId: fd.id,
            name: String(x.name || fd.id),
            error: "Source folder lacked Editor permission during original import — grant Editor on raw/ and click Retry.",
          });
        }

        const transferId = `reconcile_${String(ev.importedTemplateSlot || folderId).replace(/[^a-zA-Z0-9_-]/g, "_")}_${dateKey}`;
        const status =
          waiting.length === 0 && mediaInDrive > 0
            ? "completed"
            : mediaInDrive > 0 && waiting.length > 0
            ? "partial"
            : waiting.length > 0
            ? "failed"
            : "completed";

        ops.push({
          path: `transferLogs/${transferId}`,
          data: {
            transferId,
            type: "template_import",
            status,
            eventFolderId: folderId,
            eventRelPath: ev.relPath || "",
            source: source || "all",
            dateKey,
            usedTemplateName: ev.importedTemplateSlot || "",
            requestedCount: mediaInDrive + waiting.length,
            movedCount: mediaInDrive,
            failedCount: waiting.length,
            failedFiles: waiting.slice(0, 500),
            lastError: waiting.length ? waiting[0].error : null,
            reconciledAt: now,
            actor,
            startedAt: ev.updatedAt || now,
            updatedAt: now,
          },
          merge: true,
        });

        results.push({
          transferId,
          templateSlot: ev.importedTemplateSlot,
          eventRelPath: ev.relPath,
          mediaInDrive,
          waitingInRaw: waiting.length,
          status,
        });
      }

      if (ops.length) await commitBatchedWrites(ops);
      return { status: "completed", checked: results.length, results };
    } catch (err) {
      logger.error("reconcileEmptyTemplateImports failed", { error: err && err.message });
      throw new HttpsError("internal", `Reconcile failed: ${err && err.message ? err.message.slice(0, 200) : String(err)}`);
    }
  }
);

/**
 * Read-only check of `library/data/catalog.sqlite` on Google Drive.
 */
exports.getSqliteCatalogStatus = onCall(
  {
    region: "us-west1",
    serviceAccount: "indexer@photo-gc.iam.gserviceaccount.com",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 4,
  },
  async (request) => {
    assertAuthorized(request);
    try {
      const drive = await getDriveClient();
      const libId = await resolveLibraryFolderId(drive);
      if (!libId) return { found: false, reason: "library/ folder not found" };
      const dataResp = await drive.files.list({
        q: `'${libId}' in parents and name = 'data' and mimeType = '${GOOGLE_FOLDER_MIME}' and trashed = false`,
        pageSize: 5,
        fields: "files(id,name)",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      const dataFolder = (dataResp.data && dataResp.data.files && dataResp.data.files[0]) || null;
      if (!dataFolder) return { found: false, reason: "library/data/ folder not found" };
      const sqlResp = await drive.files.list({
        q: `'${dataFolder.id}' in parents and name = 'catalog.sqlite' and trashed = false`,
        pageSize: 5,
        fields: "files(id,name,size,modifiedTime,capabilities(canEdit),owners(emailAddress))",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      const f = (sqlResp.data && sqlResp.data.files && sqlResp.data.files[0]) || null;
      if (!f) {
        return { found: false, dataFolderId: dataFolder.id, reason: "library/data/catalog.sqlite not found" };
      }
      return {
        found: true,
        dataFolderId: dataFolder.id,
        fileId: f.id,
        name: f.name,
        sizeBytes: Number(f.size || 0),
        modifiedTime: f.modifiedTime || null,
        canEdit: Boolean(f.capabilities && f.capabilities.canEdit),
        owner: (f.owners && f.owners[0] && f.owners[0].emailAddress) || "",
      };
    } catch (err) {
      logger.error("getSqliteCatalogStatus failed", { error: err && err.message });
      throw new HttpsError("internal", `SQLite status check failed: ${err && err.message ? err.message.slice(0, 200) : String(err)}`);
    }
  }
);
