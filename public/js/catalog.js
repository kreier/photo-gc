/**
 * Decoupled Firestore + Cloud Storage + Cloud Functions data layer for photo-gc (v1.1.0).
 * Native zero-build ES module; also attaches `window.PhotoGcCatalog` for console inspection.
 *
 * Tracks session Firestore reads and writes so Blaze free-tier usage stays transparent.
 */

import {
  APP_VERSION,
  VALID_PICK_STATUSES,
  VALID_ROOT_ROLES,
  VALID_VISIBILITIES,
  buildCurationBackupSnapshot,
  formatBytes,
  formatTimestamp,
  parseTagList,
  swapDuplicateOperationPayload,
} from "./curation.js?v=1.6.0";

const SAFE_OP_TYPES = new Set([
  "move",
  "rename",
  "promote",
  "quarantine",
  "revert",
  "purge_quarantined",
  "mark_deleted",
]);

const VALID_DELETE_REASONS = new Set([
  "exact_duplicate",
  "near_duplicate",
  "burst_reject",
  "quality_reject",
  "unwanted",
  "corrupt",
]);

const FIRESTORE_BATCH_LIMIT = 450;

export class CatalogClient {
  constructor(db, onUsage, { storage = null, functions = null } = {}) {
    this.db = db;
    this.storage = storage;
    this.functions = functions;
    this.thumbUrlCache = new Map();
    this.readCount = 0;
    this.writeCount = 0;
    this.onUsage = onUsage || function () {};
  }

  _recordReads(n) {
    this.readCount += Math.max(0, n);
    this.onUsage(this.readCount, this.writeCount);
  }

  _recordWrites(n) {
    this.writeCount += Math.max(0, n);
    this.onUsage(this.readCount, this.writeCount);
  }

  async _commitBatchItems(items) {
    let written = 0;
    for (let i = 0; i < items.length; i += FIRESTORE_BATCH_LIMIT) {
      const slice = items.slice(i, i + FIRESTORE_BATCH_LIMIT);
      const batch = this.db.batch();
      for (const it of slice) {
        if (it.delete) {
          batch.delete(it.ref);
        } else {
          batch.set(it.ref, it.data, { merge: it.merge !== false });
        }
      }
      await batch.commit();
      written += slice.length;
    }
    this._recordWrites(written);
    return written;
  }

  async fetchPublicStats() {
    const snap = await this.db.collection("stats").doc("library").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async fetchDatabaseStats() {
    const snap = await this.db.collection("stats").doc("database").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async refreshDatabaseStats() {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("getDatabaseStats", { timeout: 180000 });
    const res = await fn({});
    return res && res.data ? res.data : {};
  }

  async fetchZoneStats() {
    const snap = await this.db.collection("stats").doc("zones").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async fetchLocationStats() {
    const snap = await this.db.collection("stats").doc("locations").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async fetchImportStats() {
    const snap = await this.db.collection("stats").doc("imports").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async fetchCoherenceReport() {
    const snap = await this.db.collection("stats").doc("coherence").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async fetchGeotaggedRegionFiles({
    minLat,
    maxLat,
    minLng,
    maxLng,
    year = "",
    maxScan = 400,
    cursor = null,
    pageSize = 200,
  } = {}) {
    const matches = [];
    let scanned = 0;
    let cur = cursor;
    let done = false;
    while (scanned < maxScan && matches.length < 100 && !done) {
      let query = this.db.collection("files");
      if (year && /^\d{4}$/.test(String(year))) {
        query = query.where("year", "==", Number(year));
      } else {
        query = query.where("hasGps", "==", true);
      }
      query = query.orderBy("takenAt", "desc").limit(pageSize);
      if (cur) query = query.startAfter(cur);
      const snap = await query.get();
      this._recordReads(snap.size);
      scanned += snap.size;
      if (snap.empty) {
        done = true;
        cur = null;
        break;
      }
      for (const doc of snap.docs) {
        const d = doc.data() || {};
        const gps = d.gps;
        if (!gps || typeof gps.lat !== "number" || typeof gps.lng !== "number") continue;
        if (gps.lat >= minLat && gps.lat <= maxLat && gps.lng >= minLng && gps.lng <= maxLng) {
          matches.push({ id: doc.id, ...d });
        }
      }
      if (snap.size < pageSize) {
        done = true;
        cur = null;
      } else {
        cur = snap.docs[snap.docs.length - 1];
      }
    }
    return { items: matches, nextCursor: cur, scannedCount: scanned, done };
  }

  async analyzeLibraryCuration({ burstWindowSeconds = 3, burstMinSize = 3 } = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("analyzeLibraryCuration", { timeout: 540000 });
    const res = await fn({ burstWindowSeconds, burstMinSize });
    return res && res.data ? res.data : {};
  }

  async checkAuthorized() {
    const snap = await this.db.collection("scanRoots").limit(1).get();
    this._recordReads(Math.max(1, snap.size));
    return true;
  }

  async fetchScanRoots() {
    const snap = await this.db.collection("scanRoots").limit(20).get();
    this._recordReads(snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async upsertScanRoot({
    rootId,
    driveFolderId,
    label = "Google Drive Photo Library",
    role = "staging",
    enabled = true,
  }) {
    const cleanedId = String(rootId || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-");
    const cleanedFolderId = String(driveFolderId || "").trim();
    const cleanedRole = String(role || "staging").trim().toLowerCase();
    if (!cleanedId) throw new Error("Root ID is required (e.g. 'curated' or 'primary').");
    if (!cleanedFolderId) throw new Error("Google Drive Folder ID is required.");
    if (!VALID_ROOT_ROLES.includes(cleanedRole)) {
      throw new Error(`Invalid root role: ${cleanedRole}`);
    }

    const now = new Date().toISOString();
    const ref = this.db.collection("scanRoots").doc(cleanedId);
    const prevSnap = await ref.get();
    this._recordReads(1);
    const prev = prevSnap.exists ? prevSnap.data() || {} : {};
    const prevConfig = prev.config || {};

    const doc = {
      rootId: cleanedId,
      driveFolderId: cleanedFolderId,
      label: String(label || cleanedId).trim(),
      role: cleanedRole,
      enabled: Boolean(enabled),
      config: {
        driveFolderId: cleanedFolderId,
        recursive: prevConfig.recursive !== undefined ? prevConfig.recursive : true,
        followShortcuts: Boolean(prevConfig.followShortcuts),
        retainFindings: prevConfig.retainFindings !== undefined ? prevConfig.retainFindings : true,
        excludePatterns: Array.isArray(prevConfig.excludePatterns) && prevConfig.excludePatterns.length
          ? prevConfig.excludePatterns
          : [
              ".DS_Store",
              "Thumbs.db",
              "desktop.ini",
              "@eaDir/**",
              "#recycle/**",
              "SYNOPHOTO_*",
              "_photo-gc/**",
              "_quarantine/**",
              "_exports/**",
            ],
      },
      configVersion: Number(prev.configVersion || 1),
      updatedAt: now,
    };
    await ref.set(doc, { merge: true });
    this._recordWrites(1);
    return doc;
  }

  async setScanRootRole(rootId, role) {
    const cleanedRole = String(role || "").trim().toLowerCase();
    if (!VALID_ROOT_ROLES.includes(cleanedRole)) {
      throw new Error(`Invalid role: ${role}`);
    }
    const now = new Date().toISOString();
    await this.db
      .collection("scanRoots")
      .doc(String(rootId))
      .set({ role: cleanedRole, updatedAt: now }, { merge: true });
    this._recordWrites(1);
  }

  async fetchScanRuns(limitCount = 20) {
    const snap = await this.db
      .collection("scanRuns")
      .orderBy("startedAt", "desc")
      .limit(limitCount)
      .get();
    this._recordReads(snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async fetchScanRequests(limitCount = 15) {
    const snap = await this.db
      .collection("scanRequests")
      .orderBy("requestedAt", "desc")
      .limit(limitCount)
      .get();
    this._recordReads(snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async refreshFolderCounts(rootId = "primary", options = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("refreshFolderCounts", { timeout: 540000 });
    const payload = { rootId };
    if (options.reset) payload.reset = true;
    if (options.maxSeconds) payload.maxSeconds = options.maxSeconds;
    if (options.batchSize) payload.batchSize = options.batchSize;
    if (options.concurrency) payload.concurrency = options.concurrency;
    const res = await fn(payload);
    return res && res.data ? res.data : {};
  }

  async fetchSyncState(rootId = "primary") {
    const snap = await this.db.collection("syncState").doc(rootId).get();
    this._recordReads(1);
    return snap.exists ? { id: snap.id, ...snap.data() } : {};
  }

  async setBackgroundScanConfig(rootId = "primary", { autoBackgroundEnabled, autoDailyEnabled } = {}) {
    const patch = {
      rootId,
      updatedAt: new Date().toISOString(),
    };
    if (typeof autoBackgroundEnabled === "boolean") {
      patch.autoBackgroundEnabled = autoBackgroundEnabled;
    }
    if (typeof autoDailyEnabled === "boolean") {
      patch.autoDailyEnabled = autoDailyEnabled;
    }
    await this.db.collection("syncState").doc(rootId).set(patch, { merge: true });
    this._recordWrites(1);
    return patch;
  }

  async runMetadataScan({
    rootId = "primary",
    maxFilesPerRun = 12000,
    maxSeconds = 360,
    forceRescan = false,
    resetQueue = false,
  } = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("runMetadataScan", { timeout: 540000 });
    const res = await fn({ rootId, maxFilesPerRun, maxSeconds, forceRescan, resetQueue });
    return res && res.data ? res.data : {};
  }

  async backfillThumbnails({
    limit = 500,
    concurrency = 8,
    maxSeconds = 300,
    retryErrors = false,
    resetCursor = false,
  } = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("backfillThumbnails", { timeout: 540000 });
    const res = await fn({ limit, concurrency, maxSeconds, retryErrors, resetCursor });
    return res && res.data ? res.data : {};
  }

  subscribeActiveScanRuns(onUpdate, onError) {
    return this.db
      .collection("scanRuns")
      .where("status", "==", "running")
      .limit(5)
      .onSnapshot(
        (snap) => {
          this._recordReads(Math.max(1, snap.size));
          const runs = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
          onUpdate(runs);
        },
        (err) => {
          if (onError) onError(err);
        }
      );
  }

  async clearStaleScanRequests() {
    const snap = await this.db
      .collection("scanRequests")
      .where("status", "==", "pending")
      .limit(50)
      .get();
    this._recordReads(snap.size);
    if (snap.empty) return 0;
    const now = new Date().toISOString();
    const items = snap.docs.map((doc) => ({
      ref: doc.ref,
      data: {
        status: "cancelled",
        note: "Cleared (replaced by native Cloud Functions)",
        updatedAt: now,
      },
      merge: true,
    }));
    await this._commitBatchItems(items);
    return snap.size;
  }

  async fetchFolders(limitCount = 5000) {
    const snap = await this.db.collection("folders").limit(limitCount).get();
    this._recordReads(snap.size);
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    list.sort((a, b) => {
      const ra = a.rootRole === "canonical" ? 0 : 1;
      const rb = b.rootRole === "canonical" ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return (a.relPath || "").localeCompare(b.relPath || "");
    });
    return list;
  }

  async fetchDriveEditConfig() {
    const snap = await this.db.collection("syncState").doc("drive_edit").get();
    this._recordReads(1);
    const d = snap.exists ? snap.data() || {} : {};
    return {
      enabled: d.enabled === true,
      mode: d.mode || "service_account_edit",
      updatedAt: d.updatedAt || null,
      updatedBy: d.updatedBy || null,
    };
  }

  async setDriveEditMode(enabled, updatedBy = null) {
    const now = new Date().toISOString();
    const doc = {
      enabled: Boolean(enabled),
      mode: "service_account_edit",
      updatedAt: now,
      updatedBy: updatedBy || null,
    };
    await this.db.collection("syncState").doc("drive_edit").set(doc, { merge: true });
    this._recordWrites(1);
    return doc;
  }

  async fetchFileCreateConfig() {
    const snap = await this.db.collection("syncState").doc("file_create").get();
    this._recordReads(1);
    const d = snap.exists ? snap.data() || {} : {};
    return {
      enabled: d.enabled === true,
      mode: d.mode || "owner_oauth_or_gas",
      updatedAt: d.updatedAt || null,
      updatedBy: d.updatedBy || null,
    };
  }

  async setFileCreateMode(enabled, updatedBy = null) {
    const now = new Date().toISOString();
    const doc = {
      enabled: Boolean(enabled),
      mode: "owner_oauth_or_gas",
      updatedAt: now,
      updatedBy: updatedBy || null,
    };
    await this.db.collection("syncState").doc("file_create").set(doc, { merge: true });
    this._recordWrites(1);
    return doc;
  }

  async saveImportPlan(planId, plan = {}) {
    const now = new Date().toISOString();
    const doc = {
      ...plan,
      type: "import_plan",
      status: plan.status || "planned",
      updatedAt: now,
    };
    await this.db.collection("events").doc(String(planId)).set(doc, { merge: true });
    this._recordWrites(1);
    return { id: String(planId), ...doc };
  }

  async fetchLibraryFilesForDate(dateKey, year = "", { maxFiles = 2000, pageSize = 300 } = {}) {
    const key = String(dateKey || "").trim();
    const yNum = /^\d{4}$/.test(String(year || "")) ? Number(year) : /^\d{4}/.test(key) ? Number(key.slice(0, 4)) : null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || yNum === null) return [];
    const results = [];
    let cur = null;
    while (results.length < maxFiles) {
      let q = this.db
        .collection("files")
        .where("year", "==", yNum)
        .where("takenAt", ">=", key)
        .where("takenAt", "<=", `${key}\uf8ff`)
        .orderBy("takenAt", "desc")
        .limit(pageSize);
      if (cur) q = q.startAfter(cur);
      const snap = await q.get();
      this._recordReads(snap.size);
      if (snap.empty) break;
      for (const d of snap.docs) {
        const data = d.data() || {};
        if (data.state !== "present") continue;
        const rp = String(data.relPath || "").toLowerCase();
        if (data.rootRole === "canonical" || rp.startsWith("library/")) {
          results.push({ id: d.id, ...data });
        }
      }
      if (snap.size < pageSize) break;
      cur = snap.docs[snap.docs.length - 1];
    }
    return results;
  }

  async fetchImportPileAll({
    source = "",
    dateKey = "",
    year = "",
    maxFiles = 1500,
    pageSize = 200,
    onBatch = null,
    shouldCancel = null,
  } = {}) {
    const srcLower = String(source || "").toLowerCase();
    const prefix = srcLower && srcLower !== "(root)" ? `raw/${srcLower}/` : "raw/";
    const key = String(dateKey || "").trim();
    const yNum = /^\d{4}$/.test(String(year || "")) ? Number(year) : null;
    const isExactDay = /^\d{4}-\d{2}-\d{2}$/.test(key);
    const isExactMonth = /^\d{4}-\d{2}$/.test(key);
    const videoRe = /\.(mp4|mov|m4v|3gp|avi|mkv|webm)$/i;

    const allFiles = [];
    const images = [];
    const gpsFiles = [];
    const seen = new Set();
    let scanned = 0;
    let cur = null;
    let done = false;

    const matchesDateKey = (doc) => {
      if (!key) return true;
      const taken = String(doc.manual?.takenAt || doc.takenAt || "");
      if (taken.startsWith(key)) return true;
      const fn = String(doc.name || "");
      const m = fn.match(/(?:^|[^0-9])(19\d{2}|20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
      if (m) {
        const dStr = `${m[1]}-${m[2]}-${m[3]}`;
        if (dStr.startsWith(key)) return true;
      }
      return false;
    };

    const runQueryPass = async ({ useRange }) => {
      cur = null;
      let passDone = false;
      while (allFiles.length < maxFiles && !passDone) {
        if (shouldCancel && shouldCancel()) {
          passDone = true;
          break;
        }
        let query = this.db.collection("files");
        if (useRange && yNum !== null && (isExactDay || isExactMonth)) {
          query = query
            .where("year", "==", yNum)
            .where("takenAt", ">=", key)
            .where("takenAt", "<=", `${key}\uf8ff`);
        } else if (yNum !== null) {
          query = query.where("year", "==", yNum);
        } else {
          query = query.where("rootRole", "==", "staging");
        }
        query = query.orderBy("takenAt", "desc").limit(pageSize);
        if (cur) query = query.startAfter(cur);

        const snap = await query.get();
        this._recordReads(snap.size);
        scanned += snap.size;
        if (snap.empty) {
          passDone = true;
          break;
        }

        const newImages = [];
        const newGps = [];
        for (const dSnap of snap.docs) {
          const d = { id: dSnap.id, ...dSnap.data() };
          if (d.state !== "present") continue;
          const rp = String(d.relPath || "").toLowerCase();
          if (!rp.startsWith(prefix)) continue;
          if (!useRange && !matchesDateKey(d)) continue;
          const fid = String(d.driveFileId || dSnap.id);
          if (seen.has(fid)) continue;
          seen.add(fid);
          allFiles.push(d);

          const mime = String(d.mimeType || "");
          const isImg =
            mime.startsWith("image/") ||
            (!mime.startsWith("video/") && !videoRe.test(String(d.name || "")));
          if (isImg) {
            images.push(d);
            newImages.push(d);
          }
          if (
            d.hasGps &&
            d.gps &&
            Number.isFinite(Number(d.gps.lat)) &&
            Number.isFinite(Number(d.gps.lng))
          ) {
            gpsFiles.push(d);
            newGps.push(d);
          }
        }

        if (snap.size < pageSize) passDone = true;
        else cur = snap.docs[snap.docs.length - 1];

        if (onBatch) {
          onBatch({
            allFiles,
            images,
            gpsFiles,
            newImages,
            newGps,
            scannedCount: scanned,
            done: passDone && !(!useRange),
          });
        }
        // Prevent unbounded scans on huge fallback years when nothing is matching
        if (!useRange && scanned >= 6000) {
          passDone = true;
          break;
        }
      }
    };

    // Fast path: exact Firestore range query on `(year, takenAt)` — reads ONLY that day's docs!
    if (yNum !== null && (isExactDay || isExactMonth)) {
      try {
        await runQueryPass({ useRange: true });
      } catch (_err) {
        // Fallback cleanly if older data/index fails
        await runQueryPass({ useRange: false });
      }
      // If range query returned 0 (e.g., filename-dated photos whose takenAt is upload date),
      // fall back to scanning `year` briefly so filename-dated piles still show up.
      if (allFiles.length === 0) {
        await runQueryPass({ useRange: false });
      }
    } else {
      await runQueryPass({ useRange: false });
    }

    done = true;
    return {
      allFiles,
      images,
      gpsFiles,
      totalCount: allFiles.length,
      imageCount: images.length,
      gpsCount: gpsFiles.length,
      scannedCount: scanned,
      done,
    };
  }

  async fetchImportPilePreview({
    source = "",
    dateKey = "",
    year = "",
    maxPreview = 8,
    maxGps = 15,
    maxScan = 1200,
    cursor = null,
    pageSize = 300,
  } = {}) {
    const srcLower = String(source || "").toLowerCase();
    const prefix = srcLower && srcLower !== "(root)" ? `raw/${srcLower}/` : "raw/";
    const key = String(dateKey || "").trim();
    const yNum = /^\d{4}$/.test(String(year || "")) ? Number(year) : null;
    const previewFiles = [];
    const gpsFiles = [];
    const matchingCountObj = { count: 0 };
    let scanned = 0;
    let cur = cursor;
    let done = false;

    const matchesDateKey = (doc) => {
      if (!key) return true;
      const taken = String(doc.manual?.takenAt || doc.takenAt || "");
      if (taken.startsWith(key)) return true;
      const fn = String(doc.name || "");
      const m = fn.match(/(?:^|[^0-9])(19\d{2}|20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
      if (m) {
        const dStr = `${m[1]}-${m[2]}-${m[3]}`;
        if (dStr.startsWith(key)) return true;
      }
      return false;
    };

    while (scanned < maxScan && !done && (previewFiles.length < maxPreview || gpsFiles.length < maxGps)) {
      let query = this.db.collection("files");
      if (yNum !== null) {
        query = query.where("year", "==", yNum);
      } else {
        query = query.where("rootRole", "==", "staging");
      }
      query = query.orderBy("takenAt", "desc").limit(pageSize);
      if (cur) query = query.startAfter(cur);
      const snap = await query.get();
      this._recordReads(snap.size);
      scanned += snap.size;
      if (snap.empty) {
        done = true;
        cur = null;
        break;
      }
      for (const dSnap of snap.docs) {
        const d = { id: dSnap.id, ...dSnap.data() };
        if (d.state !== "present") continue;
        const rp = String(d.relPath || "").toLowerCase();
        if (!rp.startsWith(prefix)) continue;
        if (!matchesDateKey(d)) continue;
        matchingCountObj.count += 1;
        const isImg = String(d.mimeType || "").startsWith("image/");
        if (isImg && previewFiles.length < maxPreview) {
          previewFiles.push(d);
        }
        if (
          gpsFiles.length < maxGps &&
          d.hasGps &&
          d.gps &&
          Number.isFinite(Number(d.gps.lat)) &&
          Number.isFinite(Number(d.gps.lng))
        ) {
          gpsFiles.push(d);
        }
      }
      if (snap.size < pageSize) {
        done = true;
        cur = null;
      } else {
        cur = snap.docs[snap.docs.length - 1];
      }
    }

    return {
      previewFiles,
      gpsFiles,
      matchedCount: matchingCountObj.count,
      scannedCount: scanned,
      nextCursor: cur,
      done,
    };
  }

  async getTemplatePoolStatus() {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("getTemplatePoolStatus", { timeout: 60000 });
    const res = await fn({});
    return res && res.data ? res.data : {};
  }

  async consumeTemplateAndImport({
    year,
    targetFolderName,
    readmeContent,
    driveFileIds = [],
    source = "",
    dateKey = "",
    planId = "",
    transferId = "",
    expectedTotal = 0,
    meta = {},
  } = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("consumeTemplateAndImport", { timeout: 300000 });
    const res = await fn({
      year,
      targetFolderName,
      readmeContent,
      driveFileIds,
      source,
      dateKey,
      planId,
      transferId,
      expectedTotal,
      meta,
    });
    return res && res.data ? res.data : {};
  }

  async moveFilesToEventFolder({
    eventFolderId,
    eventRelPath,
    driveFileIds = [],
    planId = "",
    transferId = "",
  } = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("moveFilesToEventFolder", { timeout: 180000 });
    const res = await fn({ eventFolderId, eventRelPath, driveFileIds, planId, transferId });
    return res && res.data ? res.data : {};
  }

  async createOrUpdateTransferLog(transferId, fields = {}) {
    const now = new Date().toISOString();
    await this.db
      .collection("transferLogs")
      .doc(String(transferId))
      .set({ ...fields, transferId: String(transferId), updatedAt: now }, { merge: true });
    this._recordWrites(1);
  }

  async fetchTransferLogs(limitCount = 50) {
    const snap = await this.db
      .collection("transferLogs")
      .orderBy("updatedAt", "desc")
      .limit(limitCount)
      .get();
    this._recordReads(snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async reconcileEmptyTemplateImports() {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("reconcileEmptyTemplateImports", { timeout: 180000 });
    const res = await fn({});
    return res && res.data ? res.data : {};
  }

  async getSqliteCatalogStatus() {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("getSqliteCatalogStatus", { timeout: 60000 });
    const res = await fn({});
    return res && res.data ? res.data : {};
  }

  async fetchExecutedImportKeys() {
    const snap = await this.db
      .collection("events")
      .where("status", "==", "executed")
      .limit(500)
      .get();
    this._recordReads(snap.size);
    const keys = new Set();
    for (const d of snap.docs) {
      const data = d.data() || {};
      const dk = String(data.dateKey || data.date_start || "").trim();
      const src = String(data.source || "").trim().toLowerCase();
      if (dk) {
        keys.add(dk);
        if (src && src !== "all") keys.add(`${src}::${dk}`);
      }
    }
    return Array.from(keys);
  }

  async fetchImportPileFileIds({
    source = "",
    dateKey = "",
    year = "",
    excludeVideos = true,
    maxFiles = 500,
    maxScan = 5000,
    pageSize = 500,
  } = {}) {
    const srcLower = String(source || "").toLowerCase();
    const prefix = srcLower && srcLower !== "(root)" ? `raw/${srcLower}/` : "raw/";
    const key = String(dateKey || "").trim();
    const yNum = /^\d{4}$/.test(String(year || "")) ? Number(year) : null;
    const videoRe = /\.(mp4|mov|m4v|3gp|avi|mkv|webm)$/i;
    const ids = [];
    const seen = new Set();
    let scanned = 0;
    let cur = null;
    let done = false;

    const matchesDateKey = (doc) => {
      if (!key) return true;
      const taken = String(doc.manual?.takenAt || doc.takenAt || "");
      if (taken.startsWith(key)) return true;
      const fn = String(doc.name || "");
      const m = fn.match(/(?:^|[^0-9])(19\d{2}|20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
      if (m) {
        const dStr = `${m[1]}-${m[2]}-${m[3]}`;
        if (dStr.startsWith(key)) return true;
      }
      return false;
    };

    while (scanned < maxScan && !done && ids.length < maxFiles) {
      let query = this.db.collection("files");
      if (yNum !== null) {
        query = query.where("year", "==", yNum);
      } else {
        query = query.where("rootRole", "==", "staging");
      }
      query = query.orderBy("takenAt", "desc").limit(pageSize);
      if (cur) query = query.startAfter(cur);
      const snap = await query.get();
      this._recordReads(snap.size);
      scanned += snap.size;
      if (snap.empty) {
        done = true;
        break;
      }
      for (const dSnap of snap.docs) {
        const d = dSnap.data() || {};
        if (d.state !== "present") continue;
        if (d.rootRole === "canonical") continue;
        const rp = String(d.relPath || "").toLowerCase();
        if (!rp.startsWith(prefix)) continue;
        if (!matchesDateKey(d)) continue;
        const mime = String(d.mimeType || "");
        if (excludeVideos && (mime.startsWith("video/") || videoRe.test(String(d.name || "")))) {
          continue;
        }
        const fid = String(d.driveFileId || dSnap.id);
        if (!seen.has(fid)) {
          seen.add(fid);
          ids.push(fid);
          if (ids.length >= maxFiles) break;
        }
      }
      if (snap.size < pageSize) done = true;
      else cur = snap.docs[snap.docs.length - 1];
    }
    return { driveFileIds: ids, scannedCount: scanned, truncated: !done && ids.length >= maxFiles };
  }

  async renameDriveFolderLive(folderId, newName) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("renameDriveFolder", { timeout: 60000 });
    const res = await fn({ folderId, newName });
    return res && res.data ? res.data : {};
  }

  async updateDriveReadmeLive(folderId, content) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("updateDriveReadme", { timeout: 60000 });
    const res = await fn({ folderId, content });
    return res && res.data ? res.data : {};
  }

  async fetchEventStats() {
    const snap = await this.db.collection("stats").doc("events").get();
    this._recordReads(1);
    return snap.exists ? snap.data() : null;
  }

  async saveEventStats(summary = {}) {
    const now = new Date().toISOString();
    const doc = {
      ...summary,
      updatedAt: now,
    };
    await this.db.collection("stats").doc("events").set(doc, { merge: true });
    this._recordWrites(1);
    return doc;
  }

  async syncEventReadmesFromDrive({ parseContent = true } = {}) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("syncEventReadmesFromDrive", { timeout: 300000 });
    const res = await fn({ parseContent });
    return res && res.data ? res.data : {};
  }

  async refreshEventFoldersFromDrive() {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("refreshEventFoldersFromDrive", { timeout: 120000 });
    const res = await fn({});
    return res && res.data ? res.data : {};
  }

  async fetchEventDrafts(limitCount = 2000) {
    const snap = await this.db.collection("events").limit(limitCount).get();
    this._recordReads(snap.size);
    const byFolderId = {};
    for (const d of snap.docs) {
      byFolderId[d.id] = { id: d.id, ...d.data() };
    }
    return byFolderId;
  }

  async saveEventDraft(folderId, draft = {}) {
    const fid = String(folderId || "").trim();
    if (!fid) throw new Error("Valid folderId is required to save event metadata.");
    const now = new Date().toISOString();
    const vis = VALID_VISIBILITIES.includes(String(draft.visibility || "").toLowerCase())
      ? String(draft.visibility).toLowerCase()
      : "private";
    const doc = {
      folderId: fid,
      eventId: String(draft.eventId || "").trim(),
      relPath: String(draft.relPath || "").trim(),
      year: String(draft.year || "").trim(),
      currentName: String(draft.currentName || "").trim(),
      targetFolderName: String(draft.targetFolderName || "").trim(),
      title: String(draft.title || "").trim(),
      date_start: String(draft.date_start || "").trim(),
      date_end: String(draft.date_end || "").trim(),
      location: String(draft.location || "").trim(),
      geo: String(draft.geo || "").trim(),
      people: parseTagList(draft.people),
      tags: parseTagList(draft.tags),
      cover: String(draft.cover || "").trim(),
      visibility: vis,
      body: String(draft.body || "").trim(),
      updatedAt: now,
    };
    await this.db.collection("events").doc(fid).set(doc, { merge: true });
    this._recordWrites(1);
    return doc;
  }

  async queueFolderRenamesBulk(entries = [], { requestedBy = null } = {}) {
    const valid = (entries || []).filter(
      (e) => e && e.folderId && e.targetFolderName && e.targetFolderName !== e.currentName
    );
    if (!valid.length) return 0;
    const now = new Date().toISOString();
    const items = valid.map((e) => {
      const ref = this.db.collection("operations").doc();
      return {
        ref,
        merge: false,
        data: {
          type: "rename",
          status: "pending",
          targetType: "folder",
          driveFileId: String(e.folderId),
          fromRootId: e.scanRootId || "primary",
          fromRootRole: "canonical",
          fromState: "present",
          fromParentId: e.parentId || "",
          fromRelPath: e.relPath || "",
          fromName: e.currentName || "",
          originalRelPath: e.relPath || "",
          originalName: e.currentName || "",
          expectedSha256: null,
          targetName: String(e.targetFolderName),
          targetRelPath: `library/${e.year}/${e.targetFolderName}`,
          reason: `Event folder standardization (ADR-0010): ${e.currentName} -> ${e.targetFolderName}`,
          requestedBy: requestedBy || null,
          createdAt: now,
          updatedAt: now,
        },
      };
    });
    return this._commitBatchItems(items);
  }

  async fetchFiles({
    state = "all",
    parentId = "",
    year = "",
    rootRole = "",
    scanRootId = "",
    curationFilter = "",
    stackId = "",
    cursor = null,
    pageSize = 50,
  } = {}) {
    let query = this.db.collection("files");
    let orderDir = "desc";

    if (stackId) {
      query = query.where("stackId", "==", stackId);
      orderDir = "asc";
    } else if (parentId) {
      query = query.where("parentId", "==", parentId);
    } else if (curationFilter === "pick") {
      query = query.where("pickStatus", "==", "pick");
    } else if (curationFilter === "reject") {
      query = query.where("pickStatus", "==", "reject");
    } else if (curationFilter === "previously_deleted") {
      query = query.where("previouslyDeleted", "==", true);
    } else if (curationFilter === "rated3") {
      // Firestore requires inequality field to be first orderBy; use rating=5..3 or client filter on page
      query = query.where("rating", "==", 5);
    } else if (year) {
      const y = year === "unknown" ? null : Number(year);
      if (y !== null && !Number.isNaN(y)) {
        query = query.where("year", "==", y);
      }
    } else if (rootRole) {
      query = query.where("rootRole", "==", rootRole);
    } else if (scanRootId) {
      query = query.where("scanRootId", "==", scanRootId);
    } else if (state !== "all") {
      query = query.where("state", "==", state);
    }

    query = query.orderBy("takenAt", orderDir).limit(pageSize);
    if (cursor) {
      query = query.startAfter(cursor);
    }

    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async resolveMapUrl(shortUrl) {
    if (!this.functions) {
      throw new Error("Firebase Functions SDK is not loaded.");
    }
    const fn = this.functions.httpsCallable("resolveMapUrl", { timeout: 20000 });
    const res = await fn({ url: String(shortUrl || "").trim() });
    return res && res.data ? res.data : {};
  }

  async fetchFolderPreviewAndGps(folderId, { maxFiles = 500, maxPreview = 10, maxGps = 500 } = {}) {
    if (!folderId) {
      return { previewFiles: [], gpsFiles: [], totalFetched: 0, totalImages: 0, totalGps: 0 };
    }
    const docs = [];
    let cur = null;
    const pageSize = Math.min(250, Math.max(50, maxFiles));
    while (docs.length < maxFiles) {
      let query = this.db
        .collection("files")
        .where("parentId", "==", String(folderId))
        .orderBy("takenAt", "desc")
        .limit(Math.min(pageSize, maxFiles - docs.length));
      if (cur) query = query.startAfter(cur);
      const snap = await query.get();
      this._recordReads(snap.size);
      if (snap.empty) break;
      for (const d of snap.docs) {
        docs.push({ id: d.id, ...d.data() });
      }
      if (snap.size < pageSize) break;
      cur = snap.docs[snap.docs.length - 1];
    }

    const images = docs.filter((f) => String(f.mimeType || "").startsWith("image/"));
    // Prefer photos that already have ready thumbnails for instant visual preview
    const sortedPreview = images.slice().sort((a, b) => {
      const ar = a.thumbStatus === "ready" && a.thumbPath ? 0 : 1;
      const br = b.thumbStatus === "ready" && b.thumbPath ? 0 : 1;
      if (ar !== br) return ar - br;
      return String(b.takenAt || "").localeCompare(String(a.takenAt || ""));
    });
    const previewFiles = sortedPreview.slice(0, maxPreview);
    const allGps = docs.filter(
      (f) =>
        f.hasGps &&
        f.gps &&
        Number.isFinite(Number(f.gps.lat)) &&
        Number.isFinite(Number(f.gps.lng))
    );
    const gpsFiles = allGps.slice(0, maxGps);
    return {
      previewFiles,
      gpsFiles,
      totalFetched: docs.length,
      totalImages: images.length,
      totalGps: allGps.length,
    };
  }

  async fetchStackMembers(stackId) {
    if (!stackId) return [];
    const snap = await this.db
      .collection("files")
      .where("stackId", "==", String(stackId))
      .limit(50)
      .get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    items.sort((a, b) => String(a.takenAt || a.name || "").localeCompare(String(b.takenAt || b.name || "")));
    return items;
  }

  async fetchGeotaggedFiles({ cursor = null, pageSize = 100 } = {}) {
    let query = this.db
      .collection("files")
      .where("hasGps", "==", true)
      .orderBy("takenAt", "desc")
      .limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async fetchFileById(driveFileId) {
    const snap = await this.db.collection("files").doc(driveFileId).get();
    this._recordReads(1);
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  async fetchFilesByIds(driveFileIds = []) {
    const unique = Array.from(new Set((driveFileIds || []).filter(Boolean)));
    const results = await Promise.all(unique.map((id) => this.fetchFileById(id)));
    return results.filter(Boolean);
  }

  async fetchPhotoById(photoId) {
    const snap = await this.db.collection("photos").doc(photoId).get();
    this._recordReads(1);
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  async updateFileManualMetadata(driveFileId, { tags, categories, manual, pickStatus, rating, exportTargets }) {
    const now = new Date().toISOString();
    const payload = {
      tags: parseTagList(tags),
      categories: parseTagList(categories),
      manual: {
        title: (manual?.title || "").trim() || null,
        notes: (manual?.notes || "").trim() || null,
        takenAt: (manual?.takenAt || "").trim() || null,
        updatedAt: now,
      },
    };
    if (pickStatus && VALID_PICK_STATUSES.includes(pickStatus)) {
      payload.pickStatus = pickStatus;
    }
    if (rating !== undefined && rating !== null) {
      payload.rating = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
    }
    if (exportTargets !== undefined) {
      payload.exportTargets = parseTagList(exportTargets);
    }
    await this.db.collection("files").doc(driveFileId).set(payload, { merge: true });
    this._recordWrites(1);
    return payload;
  }

  async updateFileCuration(driveFileId, patch = {}) {
    const now = new Date().toISOString();
    const payload = { curationUpdatedAt: now };
    if (patch.pickStatus !== undefined) {
      if (!VALID_PICK_STATUSES.includes(patch.pickStatus)) {
        throw new Error(`Invalid pickStatus: ${patch.pickStatus}`);
      }
      payload.pickStatus = patch.pickStatus;
    }
    if (patch.rating !== undefined) {
      payload.rating = Math.max(0, Math.min(5, Math.round(Number(patch.rating) || 0)));
    }
    if (patch.tags !== undefined) {
      payload.tags = parseTagList(patch.tags);
    }
    if (patch.exportTargets !== undefined) {
      payload.exportTargets = parseTagList(patch.exportTargets);
    }
    await this.db.collection("files").doc(driveFileId).set(payload, { merge: true });
    this._recordWrites(1);
    return payload;
  }

  async bulkUpdateCuration(fileItems, { pickStatus, rating, addTag, addExportTarget } = {}) {
    const list = (fileItems || []).filter(Boolean);
    if (!list.length) return 0;
    const now = new Date().toISOString();
    const batchItems = [];

    for (const item of list) {
      const fid = item.driveFileId || item.id || String(item);
      const data = { curationUpdatedAt: now };
      if (pickStatus && VALID_PICK_STATUSES.includes(pickStatus)) {
        data.pickStatus = pickStatus;
      }
      if (rating !== undefined && rating !== null) {
        data.rating = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
      }
      if (addTag && String(addTag).trim()) {
        const curTags = Array.isArray(item.tags) ? item.tags : [];
        data.tags = Array.from(new Set([...curTags, String(addTag).trim()]));
      }
      if (addExportTarget && String(addExportTarget).trim()) {
        const curTargets = Array.isArray(item.exportTargets) ? item.exportTargets : [];
        data.exportTargets = Array.from(
          new Set([...curTargets, String(addExportTarget).trim().toLowerCase()])
        );
      }
      batchItems.push({ ref: this.db.collection("files").doc(fid), data, merge: true });
    }
    return this._commitBatchItems(batchItems);
  }

  async createBurstStack({
    fileItems,
    primaryFileId = "",
    type = "burst",
    label = "",
    proposalId = null,
  }) {
    const members = (fileItems || []).slice();
    if (members.length < 2) {
      throw new Error("Select at least 2 photos to group into a burst/series stack.");
    }
    members.sort((a, b) => String(a.takenAt || a.name || "").localeCompare(String(b.takenAt || b.name || "")));

    const winner =
      members.find((m) => (m.driveFileId || m.id) === primaryFileId) ||
      members.find((m) => m.pickStatus === "pick") ||
      members[0];
    const winnerFileId = winner.driveFileId || winner.id;
    const winnerPhotoId = winner.photoId || winnerFileId;

    const now = new Date().toISOString();
    const stackRef = this.db.collection("stacks").doc();
    const stackId = stackRef.id;
    const startAt = members[0].takenAt || null;
    const endAt = members[members.length - 1].takenAt || null;

    const stackDoc = {
      stackId,
      type,
      label:
        label ||
        `Burst — ${(startAt || now).slice(0, 19).replace("T", " ")} (${members.length} shots)`,
      primaryPhotoId: winnerPhotoId,
      primaryFileId: winnerFileId,
      memberPhotoIds: members.map((m) => m.photoId || m.driveFileId || m.id),
      memberFileIds: members.map((m) => m.driveFileId || m.id),
      cameraModel: winner.cameraModel || null,
      capturedStartAt: startAt,
      capturedEndAt: endAt,
      createdAt: now,
      updatedAt: now,
    };

    const batchItems = [{ ref: stackRef, data: stackDoc, merge: false }];
    for (const m of members) {
      const fid = m.driveFileId || m.id;
      const isPrimary = fid === winnerFileId;
      batchItems.push({
        ref: this.db.collection("files").doc(fid),
        data: {
          stackId,
          isStackPrimary: isPrimary,
          ...(isPrimary && (!m.pickStatus || m.pickStatus === "neutral") ? { pickStatus: "pick" } : {}),
          curationUpdatedAt: now,
        },
        merge: true,
      });
    }

    if (proposalId) {
      batchItems.push({
        ref: this.db.collection("proposals").doc(String(proposalId)),
        data: { status: "accepted", resultingStackId: stackId, decidedAt: now },
        merge: true,
      });
    }

    await this._commitBatchItems(batchItems);
    return stackDoc;
  }

  async setStackPrimary(stackId, primaryFile, memberFiles = []) {
    const members = memberFiles.length ? memberFiles : await this.fetchStackMembers(stackId);
    const winnerId = primaryFile.driveFileId || primaryFile.id || String(primaryFile);
    const winnerObj = members.find((m) => (m.driveFileId || m.id) === winnerId) || primaryFile;
    const winnerPhotoId = winnerObj.photoId || winnerId;
    const now = new Date().toISOString();

    const batchItems = [
      {
        ref: this.db.collection("stacks").doc(String(stackId)),
        data: { primaryFileId: winnerId, primaryPhotoId: winnerPhotoId, updatedAt: now },
        merge: true,
      },
    ];
    for (const m of members) {
      const fid = m.driveFileId || m.id;
      const isPrimary = fid === winnerId;
      batchItems.push({
        ref: this.db.collection("files").doc(fid),
        data: {
          isStackPrimary: isPrimary,
          ...(isPrimary ? { pickStatus: "pick" } : m.pickStatus === "pick" ? { pickStatus: "neutral" } : {}),
          curationUpdatedAt: now,
        },
        merge: true,
      });
    }
    await this._commitBatchItems(batchItems);
  }

  async dissolveStack(stackId, memberFiles = []) {
    const members = memberFiles.length ? memberFiles : await this.fetchStackMembers(stackId);
    const now = new Date().toISOString();
    const batchItems = [
      { ref: this.db.collection("stacks").doc(String(stackId)), delete: true },
    ];
    for (const m of members) {
      const fid = m.driveFileId || m.id;
      batchItems.push({
        ref: this.db.collection("files").doc(fid),
        data: { stackId: null, isStackPrimary: false, curationUpdatedAt: now },
        merge: true,
      });
    }
    await this._commitBatchItems(batchItems);
  }

  async fetchStacks(limitCount = 50) {
    const snap = await this.db
      .collection("stacks")
      .orderBy("createdAt", "desc")
      .limit(limitCount)
      .get();
    this._recordReads(snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async fetchProposals({ status = "pending", limitCount = 50 } = {}) {
    let query = this.db.collection("proposals");
    if (status && status !== "all") {
      query = query.where("status", "==", status).orderBy("createdAt", "desc");
    } else {
      query = query.orderBy("createdAt", "desc");
    }
    const snap = await query.limit(limitCount).get();
    this._recordReads(snap.size);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async dismissProposal(proposalId) {
    const now = new Date().toISOString();
    // Retain proposal doc with `status: "dismissed"` so `dedupeKey` prevents future nagging (ADR-0009).
    await this.db
      .collection("proposals")
      .doc(String(proposalId))
      .set({ status: "dismissed", decidedAt: now }, { merge: true });
    this._recordWrites(1);
  }

  async fetchDuplicates({ cursor = null, pageSize = 50 } = {}) {
    let query = this.db
      .collection("duplicateGroups")
      .orderBy("extraBytes", "desc")
      .limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async fetchQuarantineItems({ state = "quarantined", cursor = null, pageSize = 50 } = {}) {
    let query = this.db.collection("quarantineItems");
    if (state && state !== "all") {
      query = query.where("state", "==", state).orderBy("quarantinedAt", "desc");
    } else {
      query = query.orderBy("quarantinedAt", "desc");
    }
    query = query.limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async fetchTombstones({ cursor = null, pageSize = 50 } = {}) {
    let query = this.db
      .collection("tombstones")
      .orderBy("deletedAt", "desc")
      .limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async fetchFindings({ state = "all", cursor = null, pageSize = 50 } = {}) {
    let query = this.db.collection("findings");
    if (state !== "all") {
      query = query.where("state", "==", state);
    }
    query = query.orderBy("discoveredAt", "desc").limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async fetchEvents({ eventType = "all", scanRunId = "", cursor = null, pageSize = 50 } = {}) {
    let query = this.db.collection("scanEvents");
    if (scanRunId) {
      query = query.where("scanRunId", "==", scanRunId).orderBy("seq", "asc");
    } else if (eventType !== "all") {
      query = query.where("eventType", "==", eventType).orderBy("occurredAt", "desc");
    } else {
      query = query.orderBy("occurredAt", "desc");
    }
    query = query.limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async fetchOperations({ status = "all", cursor = null, pageSize = 50 } = {}) {
    let query = this.db.collection("operations");
    if (status !== "all") {
      query = query.where("status", "==", status).orderBy("createdAt", "asc");
    } else {
      query = query.orderBy("createdAt", "desc");
    }
    query = query.limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    this._recordReads(snap.size);
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
    return { items, nextCursor };
  }

  async queueOperation(op) {
    const type = String(op.type || "").toLowerCase();
    if (!SAFE_OP_TYPES.has(type)) {
      throw new Error(`Unsupported or unsafe operation type: ${type}`);
    }
    if (type === "purge_quarantined" || type === "mark_deleted") {
      const rc = String(op.reasonCode || "").trim().toLowerCase();
      if (!VALID_DELETE_REASONS.has(rc)) {
        throw new Error("A deletion reason is required to record a tombstone.");
      }
    }
    const now = new Date().toISOString();
    const doc = {
      type,
      status: op.status === "approved" ? "approved" : "pending",
      driveFileId: String(op.driveFileId),
      fromRootId: op.fromRootId || "",
      fromRootRole: op.fromRootRole || "",
      fromState: op.fromState || "",
      fromParentId: op.fromParentId || "",
      fromRelPath: op.fromRelPath || "",
      fromName: op.fromName || "",
      originalRelPath: op.originalRelPath || op.fromRelPath || "",
      originalName: op.originalName || op.fromName || "",
      expectedSha256: op.expectedSha256 || null,
      sizeBytes: Number(op.sizeBytes || 0) || null,
      keptDriveFileId: op.keptDriveFileId || null,
      keptParentId: op.keptParentId || null,
      keptRelPath: op.keptRelPath || null,
      keptName: op.keptName || null,
      keptRootId: op.keptRootId || null,
      quarantineItemId: op.quarantineItemId || null,
      targetRootId: op.targetRootId || null,
      targetRootFolderId: op.targetRootFolderId || null,
      targetRelDir: op.targetRelDir || null,
      targetParentId: op.targetParentId || null,
      targetRelPath: op.targetRelPath || null,
      targetName: op.targetName || null,
      targetType: op.targetType || null,
      previousParentId: op.previousParentId || null,
      previousName: op.previousName || null,
      restoreState: op.restoreState || null,
      reasonCode: op.reasonCode || null,
      reasonNote: op.reasonNote || null,
      reason: op.reason || "",
      requestedBy: op.requestedBy || null,
      createdAt: now,
      updatedAt: now,
    };
    const ref = await this.db.collection("operations").add(doc);
    this._recordWrites(1);
    return { id: ref.id, ...doc };
  }

  async swapDuplicateOperation(op) {
    const nextPayload = swapDuplicateOperationPayload(op);
    const { id, ...fields } = nextPayload;
    await this.db.collection("operations").doc(String(op.id)).set(fields, { merge: true });
    this._recordWrites(1);
    return { id: op.id, ...fields };
  }

  async updateOperationStatus(opId, status, extra = {}) {
    const allowed = new Set(["pending", "approved", "cancelled"]);
    if (!allowed.has(status)) {
      throw new Error(`Invalid UI status transition: ${status}`);
    }
    const now = new Date().toISOString();
    await this.db
      .collection("operations")
      .doc(opId)
      .set(
        {
          status,
          ...(status === "approved" ? { approvedAt: now } : {}),
          ...extra,
          updatedAt: now,
        },
        { merge: true }
      );
    this._recordWrites(1);
  }

  async bulkUpdateOperationStatus(opIds, status, approvedBy = null) {
    const allowed = new Set(["pending", "approved", "cancelled"]);
    if (!allowed.has(status)) throw new Error(`Invalid status: ${status}`);
    const ids = Array.from(new Set((opIds || []).filter(Boolean)));
    if (!ids.length) return 0;
    const now = new Date().toISOString();
    const items = ids.map((id) => ({
      ref: this.db.collection("operations").doc(String(id)),
      data: {
        status,
        ...(status === "approved" ? { approvedAt: now, approvedBy } : {}),
        updatedAt: now,
      },
      merge: true,
    }));
    return this._commitBatchItems(items);
  }

  async fetchSampleForExport({ includeStaging = false, maxDocs = 500 } = {}) {
    let query = this.db.collection("files").where("state", "==", "present");
    if (!includeStaging) {
      query = query.where("rootRole", "==", "canonical");
    }
    const [filesSnap, stacksSnap] = await Promise.all([
      query.limit(maxDocs).get(),
      this.db.collection("stacks").limit(200).get(),
    ]);
    this._recordReads(filesSnap.size + stacksSnap.size);
    const files = filesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const stacksById = {};
    for (const s of stacksSnap.docs) {
      stacksById[s.id] = { id: s.id, ...s.data() };
    }
    return { files, stacksById, truncated: filesSnap.size >= maxDocs };
  }

  async exportCurationSnapshot({ maxFiles = 2000 } = {}) {
    const [pickedSnap, rejectedSnap, stacksSnap, tombSnap] = await Promise.all([
      this.db.collection("files").where("pickStatus", "==", "pick").limit(maxFiles).get(),
      this.db.collection("files").where("pickStatus", "==", "reject").limit(maxFiles).get(),
      this.db.collection("stacks").limit(500).get(),
      this.db.collection("tombstones").limit(2000).get(),
    ]);
    this._recordReads(pickedSnap.size + rejectedSnap.size + stacksSnap.size + tombSnap.size);

    const fileMap = new Map();
    for (const d of [...pickedSnap.docs, ...rejectedSnap.docs]) {
      fileMap.set(d.id, { id: d.id, ...d.data() });
    }
    // Also include stacked members
    const stacks = stacksSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const tombstones = tombSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

    return buildCurationBackupSnapshot({
      files: Array.from(fileMap.values()),
      stacks,
      tombstones,
    });
  }

  async importCurationSnapshot(snapshot) {
    if (!snapshot || snapshot.schema !== "photo-gc-curation-v1") {
      throw new Error("Unrecognized curation backup schema (expected 'photo-gc-curation-v1').");
    }
    const now = new Date().toISOString();
    const batchItems = [];

    for (const t of snapshot.tombstones || []) {
      const sha = String(t.sha256 || t.id || "").trim().toLowerCase();
      if (!sha) continue;
      batchItems.push({
        ref: this.db.collection("tombstones").doc(sha),
        data: { ...t, sha256: sha, importedAt: now },
        merge: true,
      });
    }

    for (const st of snapshot.stacks || []) {
      const sid = String(st.stackId || st.id || "").trim();
      if (!sid) continue;
      batchItems.push({
        ref: this.db.collection("stacks").doc(sid),
        data: { ...st, stackId: sid, updatedAt: now },
        merge: true,
      });
    }

    let matchedFiles = 0;
    for (const cf of snapshot.curatedFiles || []) {
      let targetId = null;
      if (cf.driveFileId) {
        const direct = await this.db.collection("files").doc(String(cf.driveFileId)).get();
        this._recordReads(1);
        if (direct.exists) targetId = direct.id;
      }
      if (!targetId && cf.sha256) {
        const bySha = await this.db
          .collection("files")
          .where("sha256", "==", String(cf.sha256))
          .limit(1)
          .get();
        this._recordReads(Math.max(1, bySha.size));
        if (!bySha.empty) targetId = bySha.docs[0].id;
      }
      if (!targetId) continue;
      matchedFiles += 1;
      batchItems.push({
        ref: this.db.collection("files").doc(targetId),
        data: {
          pickStatus: cf.pickStatus || "neutral",
          rating: Number(cf.rating || 0),
          stackId: cf.stackId || null,
          isStackPrimary: Boolean(cf.isStackPrimary),
          tags: Array.isArray(cf.tags) ? cf.tags : [],
          categories: Array.isArray(cf.categories) ? cf.categories : [],
          exportTargets: Array.isArray(cf.exportTargets) ? cf.exportTargets : [],
          ...(cf.manual && Object.keys(cf.manual).length ? { manual: cf.manual } : {}),
          curationUpdatedAt: now,
        },
        merge: true,
      });
    }

    if (batchItems.length) {
      await this._commitBatchItems(batchItems);
    }
    return {
      matchedFiles,
      stacksRestored: (snapshot.stacks || []).length,
      tombstonesRestored: (snapshot.tombstones || []).length,
    };
  }

  async getThumbnailUrlByPath(thumbPath) {
    if (!this.storage || !thumbPath) return null;
    if (this.thumbUrlCache.has(thumbPath)) {
      return this.thumbUrlCache.get(thumbPath);
    }
    try {
      const url = await this.storage.ref(thumbPath).getDownloadURL();
      this.thumbUrlCache.set(thumbPath, url);
      return url;
    } catch (_err) {
      return null;
    }
  }

  /**
   * Resolve a private Cloud Storage thumbnail URL for an image file.
   * - Reads `thumbs/{sha256}.webp` directly when already generated (0 Function calls).
   * - When `generateIfMissing` is true, invokes `getOrCreateThumbnail` in `us-west1`.
   */
  async getThumbnailUrl(file, { generateIfMissing = false } = {}) {
    if (!this.storage || !file) return null;
    const mimeType = String(file.mimeType || "");
    if (mimeType && !mimeType.startsWith("image/")) return null;

    const driveFileId = file.driveFileId || file.id;
    const cachedPath = file.thumbStatus === "ready" && file.thumbPath ? file.thumbPath : null;
    if (cachedPath && this.thumbUrlCache.has(cachedPath)) {
      return { url: this.thumbUrlCache.get(cachedPath), thumbPath: cachedPath, cached: true };
    }

    if (cachedPath) {
      try {
        const url = await this.storage.ref(cachedPath).getDownloadURL();
        this.thumbUrlCache.set(cachedPath, url);
        return { url: url, thumbPath: cachedPath, cached: true };
      } catch (_err) {
        if (!generateIfMissing) return null;
      }
    }

    if (!generateIfMissing || !this.functions || !driveFileId) return null;

    const fn = this.functions.httpsCallable("getOrCreateThumbnail");
    const res = await fn({ driveFileId });
    const data = res && res.data ? res.data : {};
    if (!data.thumbPath) {
      throw new Error("Thumbnail function did not return a thumbPath.");
    }

    const url = await this.storage.ref(data.thumbPath).getDownloadURL();
    this.thumbUrlCache.set(data.thumbPath, url);
    return {
      url,
      thumbPath: data.thumbPath,
      width: data.width || null,
      height: data.height || null,
      cached: Boolean(data.cached),
    };
  }

  getDriveUrls(driveFileId) {
    const encoded = encodeURIComponent(driveFileId);
    return {
      previewUrl: `https://drive.google.com/file/d/${encoded}/preview`,
      viewUrl: `https://drive.google.com/file/d/${encoded}/view`,
    };
  }
}

if (typeof window !== "undefined") {
  window.PhotoGcCatalog = {
    APP_VERSION,
    CatalogClient,
    formatBytes,
    formatTimestamp,
    parseTagList,
  };
}
