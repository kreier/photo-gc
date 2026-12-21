/**
 * Decoupled Firestore data-access & formatting layer for photo-gc.
 * Keeping all queries here makes a future React/TypeScript migration straightforward.
 *
 * Tracks session Firestore reads so Spark quota usage stays transparent.
 */
(function (global) {
  "use strict";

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

  class CatalogClient {
    constructor(db, onReadCount) {
      this.db = db;
      this.readCount = 0;
      this.onReadCount = onReadCount || function () {};
    }

    _recordReads(n) {
      this.readCount += Math.max(0, n);
      this.onReadCount(this.readCount);
    }

    async fetchPublicStats() {
      const snap = await this.db.collection("stats").doc("library").get();
      this._recordReads(1);
      return snap.exists ? snap.data() : null;
    }

    async checkAuthorized() {
      // Lightweight allowlist check against private scanRoots (max 1 read).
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

    async fetchFolders(limitCount = 200) {
      const snap = await this.db.collection("folders").limit(limitCount).get();
      this._recordReads(snap.size);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (a.relPath || "").localeCompare(b.relPath || ""));
      return list;
    }

    async fetchFiles({ state = "all", parentId = "", year = "", cursor = null, pageSize = 50 } = {}) {
      let query = this.db.collection("files");

      // Match composite indexes defined in firestore.indexes.json.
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
  }

  global.PhotoGcCatalog = {
    CatalogClient,
    formatBytes,
    formatTimestamp,
  };
})(window);
