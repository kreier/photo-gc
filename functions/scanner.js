"use strict";

/**
 * Pure Drive scanning, classification, metadata extraction, and rollup logic
 * for photo-gc Cloud Functions (mirrors src/photo_gc/classifier.py & planner.py).
 *
 * Zero Firebase / Google SDK imports so this module can be unit-tested directly
 * with `node --test`.
 */

const crypto = require("crypto");

const GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder";
const GOOGLE_SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
const GOOGLE_NATIVE_MIME_PREFIX = "application/vnd.google-apps.";

const DEFAULT_SUPPORTED_EXTENSIONS = new Set([
  // Images
  "jpg", "jpeg", "heic", "heif", "png", "webp", "gif", "tif", "tiff", "bmp",
  "dng", "raw", "cr2", "cr3", "nef", "arw", "orf", "rw2",
  // Video
  "mp4", "mov", "m4v", "avi", "mkv", "3gp", "webm",
]);

const DEFAULT_EXCLUDE_PATTERNS = [
  ".DS_Store",
  "Thumbs.db",
  "desktop.ini",
  "_photo-gc/**",
  "_quarantine/**",
];

const PUBLIC_STATS_ALLOWED_KEYS = new Set([
  "totalPhotos",
  "totalFiles",
  "missingFiles",
  "totalBytes",
  "totalFolders",
  "duplicateGroupCount",
  "duplicateExtraBytes",
  "findingsCount",
  "hasGpsCount",
  "byYear",
  "byMimeType",
  "byExtension",
  "byCamera",
  "byCategory",
  "lastSyncedAt",
  "lastScanMode",
  "lastCountsScanAt",
  "lastFullScanAt",
  "scannerVersion",
]);

const COUNTS_FILE_FIELDS = "id,name,parents,mimeType,size,trashed";

const FULL_FILE_FIELDS =
  "id,name,parents,mimeType,fileExtension,size,sha256Checksum,md5Checksum," +
  "headRevisionId,createdTime,modifiedTime,trashed," +
  "imageMediaMetadata(width,height,rotation,time,cameraMake,cameraModel," +
  "location(latitude,longitude,altitude))," +
  "videoMediaMetadata(width,height,durationMillis)";

const EXIF_DT_RE = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;

function globToRegExp(pattern) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

function isExcluded(relPath, name, patterns = DEFAULT_EXCLUDE_PATTERNS) {
  const normalized = String(relPath || "").replace(/^\/+|\/+$/g, "");
  const baseName = String(name || "");
  for (const pattern of patterns) {
    if (pattern.endsWith("/**")) {
      const prefix = pattern.slice(0, -3).replace(/^\/+|\/+$/g, "");
      if (normalized === prefix || normalized.startsWith(prefix + "/")) {
        return true;
      }
      continue;
    }
    const re = globToRegExp(pattern);
    if (re.test(baseName) || re.test(normalized)) {
      return true;
    }
  }
  return false;
}

function normalizeExtension(name, apiExtension) {
  if (apiExtension && String(apiExtension).trim()) {
    return String(apiExtension).trim().toLowerCase().replace(/^\.+/, "");
  }
  const base = String(name || "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function classifyDriveItem(item, config = {}) {
  const supportedExtensions = config.supportedExtensions
    ? new Set(Array.from(config.supportedExtensions, (e) => String(e).toLowerCase().replace(/^\.+/, "")))
    : DEFAULT_SUPPORTED_EXTENSIONS;
  const excludePatterns = Array.isArray(config.excludePatterns) && config.excludePatterns.length
    ? config.excludePatterns
    : DEFAULT_EXCLUDE_PATTERNS;

  const mimeType = String(item.mimeType || "application/octet-stream");
  const ext = normalizeExtension(item.name, item.fileExtension);

  if (isExcluded(item.relPath, item.name, excludePatterns)) {
    return { kind: "excluded", reason: "exclude_pattern", ext };
  }
  if (mimeType === GOOGLE_FOLDER_MIME) {
    return { kind: "folder", reason: "google_folder", ext: "" };
  }
  if (mimeType === GOOGLE_SHORTCUT_MIME) {
    return { kind: "finding", reason: "shortcut", ext };
  }
  if (mimeType.startsWith(GOOGLE_NATIVE_MIME_PREFIX)) {
    return { kind: "finding", reason: "google_native", ext };
  }

  const isSupported = supportedExtensions.has(ext);
  const isMediaMime = mimeType.startsWith("image/") || mimeType.startsWith("video/");
  if (!isSupported) {
    return {
      kind: "finding",
      reason: isMediaMime ? "unconfigured_media_extension" : "unsupported_format",
      ext,
    };
  }
  if (!item.sha256Checksum) {
    return { kind: "finding", reason: "missing_checksum", ext };
  }
  return { kind: "file", reason: "supported_media", ext };
}

function parseExifDatetime(raw) {
  if (!raw) return null;
  const text = String(raw).trim();
  const m = text.match(EXIF_DT_RE);
  if (m) {
    return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text;
  }
  return null;
}

function extractTakenAt(item) {
  const exif = parseExifDatetime(item.imageMediaMetadata && item.imageMediaMetadata.time);
  if (exif) return { takenAt: exif, takenAtSource: "exif" };
  if (item.createdTime) return { takenAt: item.createdTime, takenAtSource: "createdTime" };
  if (item.modifiedTime) return { takenAt: item.modifiedTime, takenAtSource: "modifiedTime" };
  return { takenAt: null, takenAtSource: "unknown" };
}

function extractYear(takenAt) {
  if (!takenAt || String(takenAt).length < 4) return null;
  const prefix = String(takenAt).slice(0, 4);
  if (!/^\d{4}$/.test(prefix)) return null;
  const y = Number(prefix);
  return y >= 1900 && y <= 2200 ? y : null;
}

function extractGps(item) {
  const loc = item.imageMediaMetadata && item.imageMediaMetadata.location;
  if (!loc || typeof loc !== "object") return null;
  if (typeof loc.latitude !== "number" || typeof loc.longitude !== "number") return null;
  const gps = { lat: loc.latitude, lng: loc.longitude };
  if (typeof loc.altitude === "number") gps.alt = loc.altitude;
  return gps;
}

function extractTechnicalMetadata(item, ext) {
  const img = item.imageMediaMetadata || {};
  const vid = item.videoMediaMetadata || {};
  const { takenAt, takenAtSource } = extractTakenAt(item);
  const gps = extractGps(item);

  const width = img.width != null ? Number(img.width) : vid.width != null ? Number(vid.width) : null;
  const height = img.height != null ? Number(img.height) : vid.height != null ? Number(vid.height) : null;
  const cameraMake = img.cameraMake ? String(img.cameraMake).trim() || null : null;
  const cameraModel = img.cameraModel ? String(img.cameraModel).trim() || null : null;

  const meta = {
    takenAt,
    takenAtSource,
    year: extractYear(takenAt),
    width,
    height,
    rotation: img.rotation != null ? Number(img.rotation) : null,
    durationMillis: vid.durationMillis != null ? Number(vid.durationMillis) : null,
    cameraMake,
    cameraModel,
    hasGps: gps !== null,
    ext,
  };
  if (gps !== null) {
    meta.gps = gps;
  }
  return meta;
}

function assertPublicStatsSafe(doc) {
  const unexpected = Object.keys(doc || {}).filter((k) => !PUBLIC_STATS_ALLOWED_KEYS.has(k));
  if (unexpected.length) {
    throw new Error(`Refusing to write non-allowlisted keys to stats/library: ${unexpected.sort().join(", ")}`);
  }
}

function sortKeys(obj) {
  return Object.fromEntries(
    Object.entries(obj || {}).sort((a, b) => a[0].localeCompare(b[0]))
  );
}

function computeFolderMap({ rootFolderId, observedFolders, fileEntries, now }) {
  const folderMap = {};
  folderMap[rootFolderId] = {
    folderId: rootFolderId,
    name: "root",
    parentId: "",
    relPath: "",
    directFileCount: 0,
    directBytes: 0,
    totalFileCount: 0,
    totalBytes: 0,
    lastSyncedAt: now,
  };

  for (const item of observedFolders) {
    folderMap[item.id] = {
      folderId: item.id,
      name: item.name || "",
      parentId: item.parentId || "",
      relPath: item.relPath || item.name || "",
      directFileCount: 0,
      directBytes: 0,
      totalFileCount: 0,
      totalBytes: 0,
      lastSyncedAt: now,
    };
  }

  for (const f of fileEntries) {
    if (f.state && f.state !== "present") continue;
    const pid = String(f.parentId || "");
    const size = Math.max(0, Number(f.sizeBytes != null ? f.sizeBytes : f.size) || 0);
    if (folderMap[pid]) {
      folderMap[pid].directFileCount += 1;
      folderMap[pid].directBytes += size;
    }
    const seen = new Set();
    let cursor = pid;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const node = folderMap[cursor];
      if (!node) break;
      node.totalFileCount += 1;
      node.totalBytes += size;
      cursor = String(node.parentId || "");
    }
  }

  return folderMap;
}

function computeCountsResult({
  rootFolderId,
  observedItems,
  excludePatterns = DEFAULT_EXCLUDE_PATTERNS,
  existingStats = {},
  now,
  scannerVersion = "0.8.0-fn",
}) {
  const observedFolders = [];
  const fileEntries = [];
  let excluded = 0;

  for (const item of observedItems) {
    if (item.trashed) continue;
    if (isExcluded(item.relPath, item.name, excludePatterns)) {
      excluded += 1;
      continue;
    }
    if (item.mimeType === GOOGLE_FOLDER_MIME) {
      observedFolders.push(item);
    } else {
      fileEntries.push({
        parentId: item.parentId || "",
        sizeBytes: Number(item.size) || 0,
        state: "present",
      });
    }
  }

  const folderMap = computeFolderMap({ rootFolderId, observedFolders, fileEntries, now });
  const totalFiles = fileEntries.length;
  const totalBytes = fileEntries.reduce((sum, f) => sum + f.sizeBytes, 0);
  const totalFolders = Object.keys(folderMap).length;

  const prev = existingStats || {};
  const preservePhotoCount = prev.totalFiles === totalFiles && prev.totalPhotos != null;
  const statsLibrary = {
    totalPhotos: preservePhotoCount ? Number(prev.totalPhotos) : totalFiles,
    totalFiles,
    missingFiles: Number(prev.missingFiles || 0),
    totalBytes,
    totalFolders,
    duplicateGroupCount: Number(prev.duplicateGroupCount || 0),
    duplicateExtraBytes: Number(prev.duplicateExtraBytes || 0),
    findingsCount: Number(prev.findingsCount || 0),
    hasGpsCount: Number(prev.hasGpsCount || 0),
    byYear: Object.assign({}, prev.byYear || {}),
    byMimeType: Object.assign({}, prev.byMimeType || {}),
    byExtension: Object.assign({}, prev.byExtension || {}),
    byCamera: Object.assign({}, prev.byCamera || {}),
    byCategory: Object.assign({}, prev.byCategory || {}),
    lastSyncedAt: now,
    lastScanMode: "counts",
    lastCountsScanAt: now,
    lastFullScanAt: prev.lastFullScanAt || null,
    scannerVersion,
  };
  assertPublicStatsSafe(statsLibrary);

  return {
    folderMap,
    statsLibrary,
    summary: {
      totalFiles,
      totalFolders,
      totalBytes,
      excluded,
    },
  };
}

function computeDuplicateGroups(fileRecords, now) {
  const byHash = new Map();
  for (const rec of Object.values(fileRecords)) {
    if (rec.state !== "present" || !rec.sha256) continue;
    if (!byHash.has(rec.sha256)) byHash.set(rec.sha256, []);
    byHash.get(rec.sha256).push(rec);
  }

  const groups = {};
  for (const [sha, recs] of Array.from(byHash.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (recs.length < 2) continue;
    const ordered = recs.slice().sort((a, b) => String(a.driveFileId).localeCompare(String(b.driveFileId)));
    const exifTimes = new Set(
      ordered
        .filter((r) => r.takenAtSource === "exif" && r.takenAt)
        .map((r) => r.takenAt)
    );
    const sizeBytes = Number(ordered[0].sizeBytes || 0);
    const extraBytes = ordered.slice(1).reduce((s, r) => s + Number(r.sizeBytes || 0), 0);
    groups[sha] = {
      sha256: sha,
      fileIds: ordered.map((r) => r.driveFileId),
      photoIds: Array.from(new Set(ordered.map((r) => String(r.photoId || r.driveFileId)))).sort(),
      count: ordered.length,
      sizeBytes,
      extraBytes,
      hasConflict: exifTimes.size > 1,
      updatedAt: now,
    };
  }
  return groups;
}

function computeFullPublicStats({
  fileRecords,
  folderMap,
  activeFindingsCount,
  duplicateGroups,
  existingStats = {},
  now,
  scannerVersion = "0.8.0-fn",
}) {
  const byYear = {};
  const byMime = {};
  const byExt = {};
  const byCamera = {};
  const byCategory = {};
  const photoIds = new Set();

  let totalFiles = 0;
  let missingFiles = 0;
  let totalBytes = 0;
  let hasGpsCount = 0;

  for (const rec of Object.values(fileRecords)) {
    if (rec.state === "missing") {
      missingFiles += 1;
      continue;
    }
    if (rec.state !== "present") continue;

    totalFiles += 1;
    photoIds.add(String(rec.photoId || rec.driveFileId));
    totalBytes += Number(rec.sizeBytes || 0);
    if (rec.hasGps) hasGpsCount += 1;

    const yearKey = rec.year ? String(rec.year) : "unknown";
    byYear[yearKey] = (byYear[yearKey] || 0) + 1;

    const mimeKey = String(rec.mimeType || "unknown");
    byMime[mimeKey] = (byMime[mimeKey] || 0) + 1;

    const extKey = String(rec.ext || "none");
    byExt[extKey] = (byExt[extKey] || 0) + 1;

    if (rec.cameraModel) {
      const make = rec.cameraMake ? String(rec.cameraMake).trim() : "";
      const model = String(rec.cameraModel).trim();
      const label =
        make && !model.toLowerCase().startsWith(make.toLowerCase())
          ? `${make} ${model}`
          : model;
      byCamera[label] = (byCamera[label] || 0) + 1;
    }

    for (const cat of Array.isArray(rec.categories) ? rec.categories : []) {
      const k = String(cat);
      byCategory[k] = (byCategory[k] || 0) + 1;
    }
  }

  const dupExtraBytes = Object.values(duplicateGroups).reduce(
    (s, g) => s + Number(g.extraBytes || 0),
    0
  );

  const prev = existingStats || {};
  const doc = {
    totalPhotos: photoIds.size,
    totalFiles,
    missingFiles,
    totalBytes,
    totalFolders: Object.keys(folderMap).length,
    duplicateGroupCount: Object.keys(duplicateGroups).length,
    duplicateExtraBytes: dupExtraBytes,
    findingsCount: activeFindingsCount,
    hasGpsCount,
    byYear: sortKeys(byYear),
    byMimeType: sortKeys(byMime),
    byExtension: sortKeys(byExt),
    byCamera: sortKeys(byCamera),
    byCategory: sortKeys(byCategory),
    lastSyncedAt: now,
    lastScanMode: "full",
    lastCountsScanAt: prev.lastCountsScanAt || null,
    lastFullScanAt: now,
    scannerVersion,
  };
  assertPublicStatsSafe(doc);
  return doc;
}

function computeFolderFingerprint(directNonFolderItems) {
  const lines = (directNonFolderItems || [])
    .filter((item) => !item.trashed)
    .slice()
    .sort((a, b) => String(a.id || "").localeCompare(String(b.id || "")))
    .map((item) =>
      [
        item.id || "",
        item.name || "",
        item.size != null ? String(item.size) : "",
        item.modifiedTime || "",
        item.headRevisionId || "",
        item.sha256Checksum || "",
      ].join("|")
    );
  return crypto.createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}

function buildFolderDirectSummary(fileRecords, findingsCount = 0) {
  const byYear = {};
  const byMime = {};
  const byExt = {};
  const byCamera = {};
  let files = 0;
  let bytes = 0;
  let hasGpsCount = 0;

  for (const rec of fileRecords || []) {
    if (rec.state && rec.state !== "present") continue;
    files += 1;
    bytes += Number(rec.sizeBytes || 0);
    if (rec.hasGps) hasGpsCount += 1;

    const yearKey = rec.year ? String(rec.year) : "unknown";
    byYear[yearKey] = (byYear[yearKey] || 0) + 1;

    const mimeKey = String(rec.mimeType || "unknown");
    byMime[mimeKey] = (byMime[mimeKey] || 0) + 1;

    const extKey = String(rec.ext || "none");
    byExt[extKey] = (byExt[extKey] || 0) + 1;

    if (rec.cameraModel) {
      const make = rec.cameraMake ? String(rec.cameraMake).trim() : "";
      const model = String(rec.cameraModel).trim();
      const label =
        make && !model.toLowerCase().startsWith(make.toLowerCase())
          ? `${make} ${model}`
          : model;
      byCamera[label] = (byCamera[label] || 0) + 1;
    }
  }

  return {
    files,
    bytes,
    hasGpsCount,
    findingsCount: Number(findingsCount || 0),
    byYear: sortKeys(byYear),
    byMimeType: sortKeys(byMime),
    byExtension: sortKeys(byExt),
    byCamera: sortKeys(byCamera),
  };
}

function mergeCountMaps(target, source) {
  for (const [k, v] of Object.entries(source || {})) {
    target[k] = (target[k] || 0) + Number(v || 0);
  }
}

function aggregateStatsFromFolders({
  folderMap,
  existingStats = {},
  now,
  scanMode = "full",
  scannerVersion = "0.9.0-fn",
}) {
  const byYear = {};
  const byMime = {};
  const byExt = {};
  const byCamera = {};
  let totalFiles = 0;
  let totalBytes = 0;
  let hasGpsCount = 0;
  let findingsCount = 0;
  let hasAnyDirectSummary = false;

  const folders = Object.values(folderMap || {});
  for (const f of folders) {
    const ds = f.directSummary;
    if (ds && typeof ds === "object") {
      hasAnyDirectSummary = true;
      totalFiles += Number(ds.files || 0);
      totalBytes += Number(ds.bytes || 0);
      hasGpsCount += Number(ds.hasGpsCount || 0);
      findingsCount += Number(ds.findingsCount || 0);
      mergeCountMaps(byYear, ds.byYear);
      mergeCountMaps(byMime, ds.byMimeType);
      mergeCountMaps(byExt, ds.byExtension);
      mergeCountMaps(byCamera, ds.byCamera);
    } else if (f.directFileCount) {
      totalFiles += Number(f.directFileCount || 0);
      totalBytes += Number(f.directBytes || 0);
    }
  }

  const prev = existingStats || {};
  const doc = {
    totalPhotos: totalFiles,
    totalFiles,
    missingFiles: Number(prev.missingFiles || 0),
    totalBytes,
    totalFolders: folders.length,
    duplicateGroupCount: Number(prev.duplicateGroupCount || 0),
    duplicateExtraBytes: Number(prev.duplicateExtraBytes || 0),
    findingsCount: hasAnyDirectSummary ? findingsCount : Number(prev.findingsCount || 0),
    hasGpsCount: hasAnyDirectSummary ? hasGpsCount : Number(prev.hasGpsCount || 0),
    byYear: hasAnyDirectSummary ? sortKeys(byYear) : Object.assign({}, prev.byYear || {}),
    byMimeType: hasAnyDirectSummary ? sortKeys(byMime) : Object.assign({}, prev.byMimeType || {}),
    byExtension: hasAnyDirectSummary ? sortKeys(byExt) : Object.assign({}, prev.byExtension || {}),
    byCamera: hasAnyDirectSummary ? sortKeys(byCamera) : Object.assign({}, prev.byCamera || {}),
    byCategory: Object.assign({}, prev.byCategory || {}),
    lastSyncedAt: now,
    lastScanMode: scanMode,
    lastCountsScanAt: prev.lastCountsScanAt || null,
    lastFullScanAt: scanMode === "full" ? now : prev.lastFullScanAt || null,
    scannerVersion,
  };
  assertPublicStatsSafe(doc);
  return doc;
}

function computeCountsFromBulkListing({
  rootFolderId,
  allFolders,
  allFiles,
  excludePatterns = DEFAULT_EXCLUDE_PATTERNS,
  existingStats = {},
  now,
  scannerVersion = "0.9.1-fn",
}) {
  // Index children folders by parentId so we can strictly BFS from rootFolderId.
  const childFoldersByParent = new Map();
  for (const f of allFolders || []) {
    if (!f || f.trashed) continue;
    const parents = Array.isArray(f.parents) ? f.parents : f.parentId ? [f.parentId] : [];
    const pid = parents[0];
    if (!pid) continue;
    if (!childFoldersByParent.has(pid)) childFoldersByParent.set(pid, []);
    childFoldersByParent.get(pid).push(f);
  }

  const observedItems = [];
  const relPathByFolder = new Map([[rootFolderId, ""]]);
  const descendantIds = new Set([rootFolderId]);
  const queue = [rootFolderId];
  let excluded = 0;

  while (queue.length > 0) {
    const pid = queue.shift();
    const prefix = relPathByFolder.get(pid) || "";
    const subs = (childFoldersByParent.get(pid) || []).slice().sort((a, b) => {
      const na = String(a.name || "").toLowerCase();
      const nb = String(b.name || "").toLowerCase();
      if (na !== nb) return na < nb ? -1 : 1;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });
    for (const sub of subs) {
      if (descendantIds.has(sub.id)) continue;
      const name = String(sub.name || "");
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (isExcluded(relPath, name, excludePatterns)) {
        excluded += 1;
        continue;
      }
      descendantIds.add(sub.id);
      relPathByFolder.set(sub.id, relPath);
      observedItems.push({
        id: sub.id,
        name,
        parentId: pid,
        relPath,
        mimeType: GOOGLE_FOLDER_MIME,
        trashed: false,
      });
      queue.push(sub.id);
    }
  }

  for (const file of allFiles || []) {
    if (!file || file.trashed) continue;
    const parents = Array.isArray(file.parents) ? file.parents : file.parentId ? [file.parentId] : [];
    const pid = parents[0];
    if (!pid || !descendantIds.has(pid)) continue;
    const name = String(file.name || "");
    const prefix = relPathByFolder.get(pid) || "";
    const relPath = prefix ? `${prefix}/${name}` : name;
    observedItems.push({
      id: file.id,
      name,
      parentId: pid,
      relPath,
      mimeType: file.mimeType || "application/octet-stream",
      size: file.size,
      trashed: false,
    });
  }

  const res = computeCountsResult({
    rootFolderId,
    observedItems,
    excludePatterns,
    existingStats,
    now,
    scannerVersion,
  });
  res.summary.excluded += excluded;
  return res;
}

function recomputeRecursiveFolderCounts(folderMap) {
  for (const node of Object.values(folderMap)) {
    node.totalFileCount = 0;
    node.totalBytes = 0;
  }
  for (const node of Object.values(folderMap)) {
    const directCount = Number(node.directFileCount || 0);
    const directBytes = Number(node.directBytes || 0);
    if (!directCount && !directBytes) continue;
    const seen = new Set();
    let cursor = node.folderId;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const ancestor = folderMap[cursor];
      if (!ancestor) break;
      ancestor.totalFileCount += directCount;
      ancestor.totalBytes += directBytes;
      cursor = String(ancestor.parentId || "");
    }
  }
  return folderMap;
}

module.exports = {
  GOOGLE_FOLDER_MIME,
  GOOGLE_SHORTCUT_MIME,
  GOOGLE_NATIVE_MIME_PREFIX,
  DEFAULT_SUPPORTED_EXTENSIONS,
  DEFAULT_EXCLUDE_PATTERNS,
  PUBLIC_STATS_ALLOWED_KEYS,
  COUNTS_FILE_FIELDS,
  FULL_FILE_FIELDS,
  isExcluded,
  normalizeExtension,
  classifyDriveItem,
  parseExifDatetime,
  extractTakenAt,
  extractYear,
  extractGps,
  extractTechnicalMetadata,
  assertPublicStatsSafe,
  computeFolderMap,
  computeCountsResult,
  computeCountsFromBulkListing,
  computeDuplicateGroups,
  computeFullPublicStats,
  computeFolderFingerprint,
  buildFolderDirectSummary,
  aggregateStatsFromFolders,
  recomputeRecursiveFolderCounts,
};
