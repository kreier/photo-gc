/**
 * Decoupled Firestore + Cloud Storage + Cloud Functions data layer for photo-gc.
 * Keeping all queries here makes a future React/TypeScript migration straightforward.
 *
 * Tracks session Firestore reads and writes so Blaze free-tier usage stays transparent.
 */
(function (global) {
  "use strict";

  const APP_VERSION = "1.0.15";
  const SAFE_OP_TYPES = new Set(["move", "rename", "quarantine", "revert"]);

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let val = Number(bytes);
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return i >= 2 ? val.toFixed(2) + " " + units[i] : Math.round(val) + " " + units[i];
  }

  function formatTimestamp(val) {
    if (!val) return "—";
    if (typeof val === "object" && typeof val.toDate === "function") {
      return val.toDate().toLocaleString();
    }
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
  }

  function parseTagList(raw) {
    return Array.from(
      new Set(
        String(raw || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }

  class CatalogClient {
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

    async refreshFolderCounts(rootId = "primary") {
      if (!this.functions) {
        throw new Error("Firebase Functions SDK is not loaded.");
      }
      const fn = this.functions.httpsCallable("refreshFolderCounts", { timeout: 300000 });
      const res = await fn({ rootId });
      return res && res.data ? res.data : {};
    }

    async runMetadataScan({ rootId = "primary", maxFilesPerRun = 4000, maxSeconds = 240, forceRescan = false, resetQueue = false } = {}) {
      if (!this.functions) {
        throw new Error("Firebase Functions SDK is not loaded.");
      }
      const fn = this.functions.httpsCallable("runMetadataScan", { timeout: 540000 });
      const res = await fn({ rootId, maxFilesPerRun, maxSeconds, forceRescan, resetQueue });
      return res && res.data ? res.data : {};
    }

    async backfillThumbnails({ limit = 500, concurrency = 8, maxSeconds = 300, retryErrors = false, resetCursor = false } = {}) {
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
      const batch = this.db.batch();
      for (const doc of snap.docs) {
        batch.set(
          doc.ref,
          { status: "cancelled", note: "Cleared (replaced by native Cloud Functions)", updatedAt: now },
          { merge: true }
        );
      }
      await batch.commit();
      this._recordWrites(snap.size);
      return snap.size;
    }

    async fetchFolders(limitCount = 2000) {
      const snap = await this.db.collection("folders").limit(limitCount).get();
      this._recordReads(snap.size);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (a.relPath || "").localeCompare(b.relPath || ""));
      return list;
    }

    async fetchFiles({ state = "all", parentId = "", year = "", cursor = null, pageSize = 50 } = {}) {
      let query = this.db.collection("files");

      if (parentId) {
        query = query.where("parentId", "==", parentId);
      } else if (year) {
        const y = year === "unknown" ? null : Number(year);
        if (y !== null && !Number.isNaN(y)) {
          query = query.where("year", "==", y);
        }
      } else if (state !== "all") {
        query = query.where("state", "==", state);
      }

      query = query.orderBy("takenAt", "desc").limit(pageSize);
      if (cursor) {
        query = query.startAfter(cursor);
      }

      const snap = await query.get();
      this._recordReads(snap.size);
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const nextCursor = snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null;
      return { items, nextCursor };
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

    async fetchPhotoById(photoId) {
      const snap = await this.db.collection("photos").doc(photoId).get();
      this._recordReads(1);
      return snap.exists ? { id: snap.id, ...snap.data() } : null;
    }

    async updateFileManualMetadata(driveFileId, { tags, categories, manual }) {
      const now = new Date().toISOString();
      const payload = {
        tags: Array.isArray(tags) ? tags : parseTagList(tags),
        categories: Array.isArray(categories) ? categories : parseTagList(categories),
        manual: {
          title: (manual?.title || "").trim() || null,
          notes: (manual?.notes || "").trim() || null,
          takenAt: (manual?.takenAt || "").trim() || null,
          updatedAt: now,
        },
      };
      await this.db.collection("files").doc(driveFileId).set(payload, { merge: true });
      this._recordWrites(1);
      return payload;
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
      const now = new Date().toISOString();
      const doc = {
        type,
        status: op.status === "approved" ? "approved" : "pending",
        driveFileId: String(op.driveFileId),
        fromParentId: op.fromParentId || "",
        fromRelPath: op.fromRelPath || "",
        fromName: op.fromName || "",
        expectedSha256: op.expectedSha256 || null,
        targetParentId: op.targetParentId || null,
        targetRelPath: op.targetRelPath || null,
        targetName: op.targetName || null,
        previousParentId: op.previousParentId || null,
        previousName: op.previousName || null,
        restoreState: op.restoreState || null,
        reason: op.reason || "",
        createdAt: now,
        updatedAt: now,
      };
      const ref = await this.db.collection("operations").add(doc);
      this._recordWrites(1);
      return { id: ref.id, ...doc };
    }

    async updateOperationStatus(opId, status) {
      const allowed = new Set(["pending", "approved", "cancelled"]);
      if (!allowed.has(status)) {
        throw new Error(`Invalid UI status transition: ${status}`);
      }
      await this.db.collection("operations").doc(opId).set(
        { status, updatedAt: new Date().toISOString() },
        { merge: true }
      );
      this._recordWrites(1);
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
          return { url, thumbPath: cachedPath, cached: true };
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

    /**
     * Build zero-OAuth Google Drive preview & viewer URLs.
     * Uses the user's normal Google browser session — requests NO Drive OAuth scopes.
     */
    getDriveUrls(driveFileId) {
      const encoded = encodeURIComponent(driveFileId);
      return {
        previewUrl: `https://drive.google.com/file/d/${encoded}/preview`,
        viewUrl: `https://drive.google.com/file/d/${encoded}/view`,
      };
    }
  }

  global.PhotoGcCatalog = {
    APP_VERSION,
    CatalogClient,
    formatBytes,
    formatTimestamp,
    parseTagList,
  };
})(window);
