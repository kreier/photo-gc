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
  "@eaDir/**",
  "#recycle/**",
  "SYNOPHOTO_*",
  "_photo-gc/**",
  "_quarantine/**",
  "_exports/**",
  "_template/**",
  "_templates/**",
  "library/_template/**",
  "library/_templates/**",
  "library/data/**",
  "*.sqlite",
  "*.sqlite3",
  "*.sqlite-wal",
  "*.sqlite-shm",
  "changes.jsonl",
];

const VALID_ROOT_ROLES = new Set(["canonical", "staging", "quarantine"]);

const PUBLIC_STATS_ALLOWED_KEYS = new Set([
  "totalPhotos",
  "totalFiles",
  "missingFiles",
  "canonicalFiles",
  "stagingFiles",
  "quarantinedFiles",
  "purgedFiles",
  "tombstoneCount",
  "stackCount",
  "exportableCount",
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

function resolveEffectiveRootRole(relPath, defaultRole = "staging") {
  const cleaned = String(relPath || "").replace(/^\/+|\/+$/g, "");
  const lower = cleaned.toLowerCase();
  // When scanning the shared parent `photo-gc/` Drive folder directly:
  // `library/` is always canonical (Curated), `raw/` is always staging (RAW),
  // and `_quarantine/` is always quarantine.
  if (lower === "library" || lower.startsWith("library/")) return "canonical";
  if (lower === "raw" || lower.startsWith("raw/")) return "staging";
  if (lower === "_quarantine" || lower.startsWith("_quarantine/")) return "quarantine";
  return VALID_ROOT_ROLES.has(defaultRole) ? defaultRole : "staging";
}

function computeFolderMap({
  rootFolderId,
  scanRootId = "",
  rootRole = "staging",
  observedFolders,
  fileEntries,
  now,
}) {
  const role = VALID_ROOT_ROLES.has(rootRole) ? rootRole : "staging";
  const folderMap = {};
  folderMap[rootFolderId] = {
    folderId: rootFolderId,
    scanRootId,
    rootRole: role,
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
    const relPath = item.relPath || item.name || "";
    folderMap[item.id] = {
      folderId: item.id,
      scanRootId,
      rootRole: resolveEffectiveRootRole(relPath, role),
      name: item.name || "",
      parentId: item.parentId || "",
      relPath,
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
  scanRootId = "",
  rootRole = "staging",
  otherRootFolders = {},
  observedItems,
  excludePatterns = DEFAULT_EXCLUDE_PATTERNS,
  existingStats = {},
  now,
  scannerVersion = "1.1.0-fn",
}) {
  const role = VALID_ROOT_ROLES.has(rootRole) ? rootRole : "staging";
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

  const folderMap = computeFolderMap({
    rootFolderId,
    scanRootId,
    rootRole: role,
    observedFolders,
    fileEntries,
    now,
  });
  const combinedFolders = Object.assign({}, otherRootFolders || {}, folderMap);

  let canonicalFiles = 0;
  let canonicalBytes = 0;
  let canonicalFolders = 0;
  let stagingFiles = 0;
  let stagingBytes = 0;
  let nonQuarantineFolders = 0;

  for (const f of Object.values(combinedFolders)) {
    const fRole = f.rootRole || "staging";
    const fDirect = Number(f.directFileCount || 0);
    const fBytes = Number(f.directBytes != null ? f.directBytes : 0);
    if (fRole === "canonical") {
      canonicalFiles += fDirect;
      canonicalBytes += fBytes;
      canonicalFolders += 1;
      nonQuarantineFolders += 1;
    } else if (fRole !== "quarantine") {
      stagingFiles += fDirect;
      stagingBytes += fBytes;
      nonQuarantineFolders += 1;
    }
  }

  const useCanonical = canonicalFiles > 0;
  const primaryFiles = useCanonical ? canonicalFiles : canonicalFiles + stagingFiles;
  const primaryBytes = useCanonical
    ? canonicalBytes || fileEntries.reduce((sum, f) => sum + f.sizeBytes, 0)
    : Object.keys(otherRootFolders || {}).length > 0
    ? canonicalBytes + stagingBytes
    : fileEntries.reduce((sum, f) => sum + f.sizeBytes, 0);
  const primaryFolders = useCanonical ? canonicalFolders : nonQuarantineFolders || Object.keys(folderMap).length;

  const rootTotalFiles = fileEntries.length;
  const rootTotalBytes = fileEntries.reduce((sum, f) => sum + f.sizeBytes, 0);
  const rootTotalFolders = Object.keys(folderMap).length;

  const prev = existingStats || {};
  const preservePhotoCount = prev.totalFiles === primaryFiles && prev.totalPhotos != null;
  const statsLibrary = {
    totalPhotos: preservePhotoCount ? Number(prev.totalPhotos) : primaryFiles,
    totalFiles: primaryFiles,
    missingFiles: Number(prev.missingFiles || 0),
    canonicalFiles,
    stagingFiles,
    quarantinedFiles: Number(prev.quarantinedFiles || 0),
    purgedFiles: Number(prev.purgedFiles || 0),
    tombstoneCount: Number(prev.tombstoneCount || 0),
    stackCount: Number(prev.stackCount || 0),
    exportableCount: Number(prev.exportableCount || 0),
    totalBytes: primaryBytes,
    totalFolders: primaryFolders,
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
      totalFiles: rootTotalFiles,
      totalFolders: rootTotalFolders,
      totalBytes: rootTotalBytes,
      canonicalFiles,
      stagingFiles,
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
    // Prefer canonical copies first so duplicate review keeps Curated and quarantines RAW.
    const ordered = recs.slice().sort((a, b) => {
      const ra = a.rootRole === "canonical" ? 0 : 1;
      const rb = b.rootRole === "canonical" ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return String(a.driveFileId).localeCompare(String(b.driveFileId));
    });
    const exifTimes = new Set(
      ordered
        .filter((r) => r.takenAtSource === "exif" && r.takenAt)
        .map((r) => r.takenAt)
    );
    const sizeBytes = Number(ordered[0].sizeBytes || 0);
    const extraBytes = ordered.slice(1).reduce((s, r) => s + Number(r.sizeBytes || 0), 0);
    const canonicalCount = ordered.filter((r) => r.rootRole === "canonical").length;
    const stagingCount = ordered.filter((r) => r.rootRole === "staging").length;
    const relation =
      canonicalCount >= 2
        ? "canonical_dup"
        : canonicalCount === 1 && stagingCount >= 1
        ? "imported_copy"
        : "staging_dup";
    const readyThumbPath =
      ordered.find((r) => r.thumbStatus === "ready" && r.thumbPath)?.thumbPath || null;
    const canonicalThumbPath =
      readyThumbPath || (/^[a-f0-9]{64}$/i.test(sha) ? `thumbs/${sha.toLowerCase()}.webp` : null);
    groups[sha] = {
      sha256: sha,
      relation,
      canonicalCount,
      stagingCount,
      thumbPath: readyThumbPath,
      thumbStatus: readyThumbPath ? "ready" : null,
      keptFileId: ordered[0].driveFileId,
      keptRelPath: ordered[0].relPath || ordered[0].name || "",
      keptRootRole: ordered[0].rootRole || "staging",
      fileIds: ordered.map((r) => r.driveFileId),
      filesMeta: ordered.map((r) => ({
        driveFileId: r.driveFileId,
        relPath: r.relPath || r.name || "",
        name: r.name || "",
        mimeType: r.mimeType || "",
        parentId: r.parentId || "",
        scanRootId: r.scanRootId || "primary",
        rootRole: r.rootRole || "staging",
        sizeBytes: Number(r.sizeBytes || 0),
        takenAt: r.takenAt || null,
        width: r.width || null,
        height: r.height || null,
        thumbPath: r.thumbPath || canonicalThumbPath || null,
        thumbStatus: r.thumbStatus === "ready" || readyThumbPath ? "ready" : r.thumbStatus || null,
      })),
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
  scannerVersion = "1.1.0-fn",
}) {
  const allFolders = Object.values(folderMap || {});
  const canonicalFolders = allFolders.filter((f) => f.rootRole === "canonical");
  const stagingFolders = allFolders.filter(
    (f) => f.rootRole !== "canonical" && f.rootRole !== "quarantine"
  );

  const countFilesIn = (list) =>
    list.reduce((sum, f) => {
      if (f.directSummary && typeof f.directSummary === "object") {
        return sum + Number(f.directSummary.files || 0);
      }
      return sum + Number(f.directFileCount || 0);
    }, 0);

  const canonicalFiles = countFilesIn(canonicalFolders);
  const stagingFiles = countFilesIn(stagingFolders);
  // ADR-0008: When canonical files exist, primary stats reflect canonical only.
  const activeFolders = canonicalFiles > 0 ? canonicalFolders : [...canonicalFolders, ...stagingFolders];

  const byYear = {};
  const byMime = {};
  const byExt = {};
  const byCamera = {};
  let totalFiles = 0;
  let totalBytes = 0;
  let hasGpsCount = 0;
  let findingsCount = 0;
  let hasAnyDirectSummary = false;

  for (const f of activeFolders) {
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
    canonicalFiles,
    stagingFiles,
    quarantinedFiles: Number(prev.quarantinedFiles || 0),
    purgedFiles: Number(prev.purgedFiles || 0),
    tombstoneCount: Number(prev.tombstoneCount || 0),
    stackCount: Number(prev.stackCount || 0),
    exportableCount: Number(prev.exportableCount || 0),
    totalBytes,
    totalFolders: activeFolders.length,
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

/**
 * Identify stale Firestore `folders/{folderId}` docs belonging to `rootId`
 * that no longer exist in a fresh Drive traversal (`activeFolderMap`).
 */
function findStaleFolderIds({ existingFoldersById = {}, activeFolderMap = {}, rootId = "" }) {
  if (!activeFolderMap || Object.keys(activeFolderMap).length === 0) return [];
  const stale = [];
  for (const [fid, fDoc] of Object.entries(existingFoldersById || {})) {
    if (activeFolderMap[fid]) continue;
    const docRoot = fDoc && fDoc.scanRootId ? String(fDoc.scanRootId) : "";
    if (rootId && docRoot && docRoot !== String(rootId)) continue;
    stale.push(fid);
  }
  stale.sort();
  return stale;
}

function resolveTombstoneMatch(sha256, tombstonesMap) {
  if (!sha256 || !tombstonesMap) return null;
  const key = String(sha256).toLowerCase();
  const tomb = tombstonesMap[key] || tombstonesMap[sha256];
  if (!tomb) return null;
  const origins = Array.isArray(tomb.origins) ? tomb.origins : [];
  const firstOrigin = origins[0] && typeof origins[0] === "object" ? origins[0] : {};
  return {
    sha256: key,
    deletedAt: tomb.deletedAt || null,
    reasonCode: tomb.reasonCode || null,
    reasonNote: tomb.reasonNote || null,
    originalRelPath: firstOrigin.relPath || tomb.originalRelPath || null,
  };
}

function detectBurstProposalsFromRecords(
  fileRecords,
  { windowSeconds = 3, minSize = 3, dismissedKeys = new Set(), now = new Date().toISOString() } = {}
) {
  const byPhoto = new Map();
  for (const rec of Object.values(fileRecords || {})) {
    if (!rec || rec.state !== "present" || rec.stackId) continue;
    if (String(rec.mimeType || "").startsWith("video/")) continue;
    const pid = String(rec.photoId || rec.driveFileId || "");
    if (!pid) continue;
    if (!byPhoto.has(pid)) {
      byPhoto.set(pid, rec);
    }
  }

  const timed = [];
  for (const [pid, rec] of byPhoto.entries()) {
    const cam = String(rec.cameraModel || "").trim();
    const takenRaw = (rec.manual && rec.manual.takenAt) || rec.takenAt || "";
    if (!cam || !takenRaw) continue;
    const ms = Date.parse(takenRaw.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(takenRaw) ? takenRaw : `${takenRaw}Z`);
    if (Number.isNaN(ms)) continue;
    timed.push({ ms, pid, takenRaw, cam, rec });
  }

  timed.sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.pid.localeCompare(b.pid)));

  const groups = [];
  let cur = [];
  for (const entry of timed) {
    if (!cur.length) {
      cur = [entry];
      continue;
    }
    const prev = cur[cur.length - 1];
    const gapSec = (entry.ms - prev.ms) / 1000;
    if (entry.cam === prev.cam && gapSec >= 0 && gapSec <= windowSeconds) {
      cur.push(entry);
    } else {
      if (cur.length >= minSize) groups.push(cur);
      cur = [entry];
    }
  }
  if (cur.length >= minSize) groups.push(cur);

  const proposals = [];
  for (const burst of groups) {
    const photoIds = burst.map((b) => b.pid);
    const fileIds = burst.map((b) => String(b.rec.driveFileId || b.pid));
    const dedupeKey = crypto
      .createHash("sha256")
      .update(`burst::${photoIds.slice().sort().join(",")}`, "utf8")
      .digest("hex")
      .slice(0, 24);
    if (dismissedKeys && dismissedKeys.has(dedupeKey)) continue;

    let bestIdx = 0;
    let bestScore = [-1, -1, 0];
    for (let i = 0; i < burst.length; i++) {
      const r = burst[i].rec;
      const sc = [r.pickStatus === "pick" ? 1 : 0, Number(r.rating || 0), Number(r.sizeBytes || 0)];
      if (
        sc[0] > bestScore[0] ||
        (sc[0] === bestScore[0] && sc[1] > bestScore[1]) ||
        (sc[0] === bestScore[0] && sc[1] === bestScore[1] && sc[2] > bestScore[2])
      ) {
        bestScore = sc;
        bestIdx = i;
      }
    }

    const startIso = burst[0].takenRaw;
    const endIso = burst[burst.length - 1].takenRaw;
    const cam = burst[0].cam;
    proposals.push({
      proposalId: `prop_burst_${dedupeKey}`,
      type: "burst_stack",
      status: "pending",
      dedupeKey,
      confidence: 0.9,
      label: `Burst — ${startIso.slice(0, 19).replace("T", " ")} (${burst.length} shots)`,
      reason: `${burst.length} rapid shots from ${cam} within ${windowSeconds}s intervals; keep all in canonical archive and pick 1 for cloud export.`,
      recommendedPrimaryPhotoId: photoIds[bestIdx],
      memberPhotoIds: photoIds,
      memberFileIds: fileIds,
      cameraModel: cam,
      capturedStartAt: startIso,
      capturedEndAt: endIso,
      createdAt: now,
    });
  }
  return proposals;
}

function buildScopedFolderTree({
  rootFolderId,
  scanRootId = "",
  rootRole = "staging",
  allFolders,
  excludePatterns = DEFAULT_EXCLUDE_PATTERNS,
  now = "",
}) {
  const role = VALID_ROOT_ROLES.has(rootRole) ? rootRole : "staging";
  const childFoldersByParent = new Map();
  for (const f of allFolders || []) {
    if (!f || f.trashed) continue;
    const parents = Array.isArray(f.parents) ? f.parents : f.parentId ? [f.parentId] : [];
    const pid = parents[0];
    if (!pid) continue;
    if (!childFoldersByParent.has(pid)) childFoldersByParent.set(pid, []);
    childFoldersByParent.get(pid).push(f);
  }

  const folderMap = {
    [rootFolderId]: {
      folderId: rootFolderId,
      scanRootId,
      rootRole: role,
      name: "root",
      parentId: "",
      relPath: "",
      directFileCount: 0,
      directBytes: 0,
      totalFileCount: 0,
      totalBytes: 0,
      lastSyncedAt: now,
    },
  };
  const relPathByFolder = new Map([[rootFolderId, ""]]);
  const descendantIds = new Set([rootFolderId]);
  const queue = [rootFolderId];
  let excludedFolders = 0;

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
        excludedFolders += 1;
        continue;
      }
      descendantIds.add(sub.id);
      relPathByFolder.set(sub.id, relPath);
      folderMap[sub.id] = {
        folderId: sub.id,
        scanRootId,
        rootRole: resolveEffectiveRootRole(relPath, role),
        name,
        parentId: pid,
        relPath,
        directFileCount: 0,
        directBytes: 0,
        totalFileCount: 0,
        totalBytes: 0,
        lastSyncedAt: now,
      };
      queue.push(sub.id);
    }
  }

  return { folderMap, excludedFolders, relPathByFolder, descendantIds };
}

function buildParentBatchQuery(folderIds) {
  const clauses = (folderIds || [])
    .filter(Boolean)
    .map((id) => `'${String(id).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' in parents`);
  if (!clauses.length) return "";
  return `(${clauses.join(" or ")}) and mimeType != '${GOOGLE_FOLDER_MIME}' and trashed = false`;
}

function accumulateBatchFileCounts({
  batchFolderIds,
  files,
  folderMap = {},
  excludePatterns = DEFAULT_EXCLUDE_PATTERNS,
}) {
  const batchSet = new Set(batchFolderIds || []);
  const counts = {};
  for (const id of batchSet) {
    counts[id] = { count: 0, bytes: 0 };
  }
  let excluded = 0;
  let fileCount = 0;

  for (const file of files || []) {
    if (!file || file.trashed) continue;
    if (file.mimeType === GOOGLE_FOLDER_MIME) continue;
    const parents = Array.isArray(file.parents) ? file.parents : file.parentId ? [file.parentId] : [];
    const pid = parents.find((p) => batchSet.has(p));
    if (!pid) continue;
    const name = String(file.name || "");
    const folder = folderMap[pid];
    const prefix = folder && folder.relPath ? folder.relPath : "";
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (isExcluded(relPath, name, excludePatterns)) {
      excluded += 1;
      continue;
    }
    const size = Math.max(0, Number(file.size) || 0);
    counts[pid].count += 1;
    counts[pid].bytes += size;
    fileCount += 1;
  }

  return { counts, excluded, fileCount };
}

function finalizeCountsFromFolderMap({
  folderMap,
  otherRootFolders = {},
  excluded = 0,
  existingStats = {},
  now,
  scannerVersion = "1.1.5-fn",
}) {
  recomputeRecursiveFolderCounts(folderMap);
  const combinedFolders = Object.assign({}, otherRootFolders || {}, folderMap);

  let canonicalFiles = 0;
  let canonicalBytes = 0;
  let canonicalFolders = 0;
  let stagingFiles = 0;
  let stagingBytes = 0;
  let nonQuarantineFolders = 0;

  for (const f of Object.values(combinedFolders)) {
    const fRole = f.rootRole || "staging";
    const fDirect = Number(f.directFileCount || 0);
    const fBytes = Number(f.directBytes != null ? f.directBytes : 0);
    if (fRole === "canonical") {
      canonicalFiles += fDirect;
      canonicalBytes += fBytes;
      canonicalFolders += 1;
      nonQuarantineFolders += 1;
    } else if (fRole !== "quarantine") {
      stagingFiles += fDirect;
      stagingBytes += fBytes;
      nonQuarantineFolders += 1;
    }
  }

  let rootTotalFiles = 0;
  let rootTotalBytes = 0;
  for (const f of Object.values(folderMap)) {
    rootTotalFiles += Number(f.directFileCount || 0);
    rootTotalBytes += Number(f.directBytes != null ? f.directBytes : 0);
  }
  const rootTotalFolders = Object.keys(folderMap).length;

  const useCanonical = canonicalFiles > 0;
  const primaryFiles = useCanonical ? canonicalFiles : canonicalFiles + stagingFiles;
  const primaryBytes = useCanonical
    ? canonicalBytes || rootTotalBytes
    : Object.keys(otherRootFolders || {}).length > 0
    ? canonicalBytes + stagingBytes
    : rootTotalBytes;
  const primaryFolders = useCanonical ? canonicalFolders : nonQuarantineFolders || rootTotalFolders;

  const prev = existingStats || {};
  const preservePhotoCount = prev.totalFiles === primaryFiles && prev.totalPhotos != null;
  const statsLibrary = {
    totalPhotos: preservePhotoCount ? Number(prev.totalPhotos) : primaryFiles,
    totalFiles: primaryFiles,
    missingFiles: Number(prev.missingFiles || 0),
    canonicalFiles,
    stagingFiles,
    quarantinedFiles: Number(prev.quarantinedFiles || 0),
    purgedFiles: Number(prev.purgedFiles || 0),
    tombstoneCount: Number(prev.tombstoneCount || 0),
    stackCount: Number(prev.stackCount || 0),
    exportableCount: Number(prev.exportableCount || 0),
    totalBytes: primaryBytes,
    totalFolders: primaryFolders,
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
      totalFiles: rootTotalFiles,
      totalFolders: rootTotalFolders,
      totalBytes: rootTotalBytes,
      canonicalFiles,
      stagingFiles,
      excluded: Number(excluded || 0),
    },
  };
}

function computeCountsFromBulkListing({
  rootFolderId,
  scanRootId = "",
  rootRole = "staging",
  otherRootFolders = {},
  allFolders,
  allFiles,
  excludePatterns = DEFAULT_EXCLUDE_PATTERNS,
  existingStats = {},
  now,
  scannerVersion = "1.1.5-fn",
}) {
  const { folderMap, excludedFolders, descendantIds } = buildScopedFolderTree({
    rootFolderId,
    scanRootId,
    rootRole,
    allFolders,
    excludePatterns,
    now,
  });

  const { counts, excluded: excludedFiles } = accumulateBatchFileCounts({
    batchFolderIds: Array.from(descendantIds),
    files: allFiles,
    folderMap,
    excludePatterns,
  });

  for (const [fid, stat] of Object.entries(counts)) {
    if (!folderMap[fid]) continue;
    folderMap[fid].directFileCount = stat.count;
    folderMap[fid].directBytes = stat.bytes;
  }

  return finalizeCountsFromFolderMap({
    folderMap,
    otherRootFolders,
    excluded: excludedFolders + excludedFiles,
    existingStats,
    now,
    scannerVersion,
  });
}

function emptyZoneSummary() {
  return {
    totalPhotos: 0,
    totalFiles: 0,
    totalBytes: 0,
    totalFolders: 0,
    hasGpsCount: 0,
    duplicateGroupCount: 0,
    duplicateExtraBytes: 0,
    byYear: {},
    byMimeType: {},
    byExtension: {},
    byCamera: {},
  };
}

/**
 * Computes per-zone statistics (`canonical` = LIBRARY, `staging` = RAW, `quarantine`)
 * plus exact SHA-256 cross-zone coverage (`inBoth`, `rawOnly`, `libraryOnly`).
 */
function computeCopyMultiplicity(countsMap, bytesMap) {
  let singleCount = 0;
  let dup2Count = 0;
  let dup3Count = 0;
  let dup4Count = 0;
  let dup5PlusCount = 0;
  let duplicateGroupCount = 0;
  let extraFiles = 0;
  let extraBytes = 0;
  let maxCopies = 0;
  for (const [sha, cnt] of countsMap.entries()) {
    if (cnt > maxCopies) maxCopies = cnt;
    if (cnt === 1) {
      singleCount += 1;
    } else {
      duplicateGroupCount += 1;
      extraFiles += cnt - 1;
      extraBytes += (cnt - 1) * (bytesMap.get(sha) || 0);
      if (cnt === 2) dup2Count += 1;
      else if (cnt === 3) dup3Count += 1;
      else if (cnt === 4) dup4Count += 1;
      else dup5PlusCount += 1;
    }
  }
  return {
    unique: countsMap.size,
    singleCount,
    dup2Count,
    dup3Count,
    dup4Count,
    dup5PlusCount,
    duplicateGroupCount,
    extraFiles,
    extraBytes,
    maxCopies,
  };
}

function computeZoneStatsAndOverlap({ fileRecords = {}, folderMap = {}, now = new Date().toISOString() }) {
  const zones = {
    canonical: emptyZoneSummary(),
    staging: emptyZoneSummary(),
    quarantine: emptyZoneSummary(),
  };
  const photoSets = { canonical: new Set(), staging: new Set(), quarantine: new Set() };
  const shaSizes = { canonical: new Map(), staging: new Map() };
  const shaYears = { canonical: new Map(), staging: new Map() };
  const shaCountsPerZone = { canonical: new Map(), staging: new Map() };
  const withoutHash = { canonical: 0, staging: 0 };
  const rawSources = new Map();

  for (const f of Object.values(folderMap || {})) {
    if (!f) continue;
    const role = resolveEffectiveRootRole(f.relPath || "", f.rootRole || "staging");
    if (zones[role]) zones[role].totalFolders += 1;
  }

  for (const rec of Object.values(fileRecords || {})) {
    if (!rec || rec.state !== "present") continue;
    const role = resolveEffectiveRootRole(rec.relPath || "", rec.rootRole || "staging");
    const z = zones[role];
    if (!z) continue;
    const sizeBytes = Math.max(0, Number(rec.sizeBytes) || 0);
    const pid = String(rec.photoId || rec.driveFileId || "");

    z.totalFiles += 1;
    if (pid) photoSets[role].add(pid);
    z.totalBytes += sizeBytes;
    if (rec.hasGps) z.hasGpsCount += 1;

    const yearKey = rec.year ? String(rec.year) : "unknown";
    z.byYear[yearKey] = (z.byYear[yearKey] || 0) + 1;

    const mimeKey = String(rec.mimeType || "unknown");
    z.byMimeType[mimeKey] = (z.byMimeType[mimeKey] || 0) + 1;

    const extKey = String(rec.ext || "none");
    z.byExtension[extKey] = (z.byExtension[extKey] || 0) + 1;

    if (rec.cameraModel) {
      const make = rec.cameraMake ? String(rec.cameraMake).trim() : "";
      const model = String(rec.cameraModel).trim();
      const label =
        make && !model.toLowerCase().startsWith(make.toLowerCase())
          ? `${make} ${model}`
          : model;
      z.byCamera[label] = (z.byCamera[label] || 0) + 1;
    }

    if (role === "canonical" || role === "staging") {
      const sha = typeof rec.sha256 === "string" && rec.sha256 ? rec.sha256.toLowerCase() : "";
      if (role === "staging") {
        const srcName = extractRawSourceName(rec.relPath || "");
        let src = rawSources.get(srcName);
        if (!src) {
          src = {
            source: srcName,
            isFrozenBaseline: srcName.toLowerCase() === "ds216",
            totalFiles: 0,
            totalBytes: 0,
            noHashCount: 0,
            shaCounts: new Map(),
          };
          rawSources.set(srcName, src);
        }
        src.totalFiles += 1;
        src.totalBytes += sizeBytes;
        if (!sha) src.noHashCount += 1;
        else src.shaCounts.set(sha, (src.shaCounts.get(sha) || 0) + 1);
      }
      if (!sha) {
        withoutHash[role] += 1;
      } else {
        if (!shaSizes[role].has(sha)) {
          shaSizes[role].set(sha, sizeBytes);
          shaYears[role].set(sha, yearKey);
        } else if (shaYears[role].get(sha) === "unknown" && yearKey !== "unknown") {
          shaYears[role].set(sha, yearKey);
        }
        shaCountsPerZone[role].set(sha, (shaCountsPerZone[role].get(sha) || 0) + 1);
      }
    }
  }

  for (const role of ["canonical", "staging", "quarantine"]) {
    const z = zones[role];
    z.totalPhotos = photoSets[role].size;
    z.byYear = sortKeys(z.byYear);
    z.byMimeType = sortKeys(z.byMimeType);
    z.byExtension = sortKeys(z.byExtension);
    z.byCamera = sortKeys(z.byCamera);
    if (role === "canonical" || role === "staging") {
      const mult = computeCopyMultiplicity(shaCountsPerZone[role], shaSizes[role]);
      z.multiplicity = mult;
      z.duplicateGroupCount = mult.duplicateGroupCount;
      z.duplicateExtraBytes = mult.extraBytes;
      z.withoutHashCount = withoutHash[role];
    }
  }

  let inBothCount = 0;
  let inBothBytes = 0;
  let rawOnlyCount = 0;
  let rawOnlyBytes = 0;
  let libraryOnlyCount = 0;
  let libraryOnlyBytes = 0;
  const overlapByYear = {};
  const bumpOverlapYear = (yr, field) => {
    const key = yr || "unknown";
    if (!overlapByYear[key]) overlapByYear[key] = { inBoth: 0, rawOnly: 0, libraryOnly: 0 };
    overlapByYear[key][field] += 1;
  };

  for (const [sha, bytes] of shaSizes.staging.entries()) {
    if (shaSizes.canonical.has(sha)) {
      inBothCount += 1;
      inBothBytes += bytes;
      const canonYr = shaYears.canonical.get(sha);
      const stageYr = shaYears.staging.get(sha);
      bumpOverlapYear(canonYr && canonYr !== "unknown" ? canonYr : stageYr, "inBoth");
    } else {
      rawOnlyCount += 1;
      rawOnlyBytes += bytes;
      bumpOverlapYear(shaYears.staging.get(sha), "rawOnly");
    }
  }
  for (const [sha, bytes] of shaSizes.canonical.entries()) {
    if (!shaSizes.staging.has(sha)) {
      libraryOnlyCount += 1;
      libraryOnlyBytes += bytes;
      bumpOverlapYear(shaYears.canonical.get(sha), "libraryOnly");
    }
  }

  const canonUnique = shaSizes.canonical.size;
  const combinedUnique = new Set([...shaSizes.canonical.keys(), ...shaSizes.staging.keys()]).size;

  const sources = Array.from(rawSources.values())
    .map((s) => {
      let importedSha = 0;
      let unimportedSha = 0;
      for (const sha of s.shaCounts.keys()) {
        if (shaSizes.canonical.has(sha)) importedSha += 1;
        else unimportedSha += 1;
      }
      const uniqueSha = s.shaCounts.size;
      return {
        source: s.source,
        isFrozenBaseline: s.isFrozenBaseline,
        totalFiles: s.totalFiles,
        totalBytes: s.totalBytes,
        noHashCount: s.noHashCount,
        uniqueSha,
        importedSha,
        unimportedSha,
        shareOfLibraryPct: canonUnique ? Math.round((importedSha / canonUnique) * 10000) / 100 : 0,
        importedOfSourcePct: uniqueSha ? Math.round((importedSha / uniqueSha) * 10000) / 100 : 0,
      };
    })
    .sort((a, b) => b.totalFiles - a.totalFiles);

  const ds216Src = rawSources.get("ds216") || null;
  let ds216Parity = null;
  if (ds216Src) {
    let libInDs = 0;
    let libNotInDs = 0;
    let dsNotInLib = 0;
    for (const sha of shaSizes.canonical.keys()) {
      if (ds216Src.shaCounts.has(sha)) libInDs += 1;
      else libNotInDs += 1;
    }
    for (const sha of ds216Src.shaCounts.keys()) {
      if (!shaSizes.canonical.has(sha)) dsNotInLib += 1;
    }
    ds216Parity = {
      libraryUniqueSha: canonUnique,
      ds216UniqueSha: ds216Src.shaCounts.size,
      inBothCount: libInDs,
      libraryOnlyCount: libNotInDs,
      ds216OnlyCount: dsNotInLib,
      matchPct: canonUnique ? Math.round((libInDs / canonUnique) * 10000) / 100 : 0,
    };
  }

  return {
    zones,
    sources,
    ds216Parity,
    overlap: {
      canonicalUniqueSha: canonUnique,
      stagingUniqueSha: shaSizes.staging.size,
      combinedUniqueSha: combinedUnique,
      inBothCount,
      inBothBytes,
      rawOnlyCount,
      rawOnlyBytes,
      libraryOnlyCount,
      libraryOnlyBytes,
      rawWithoutHashCount: withoutHash.staging,
      libraryWithoutHashCount: withoutHash.canonical,
      byYear: sortKeys(overlapByYear),
    },
    updatedAt: now,
  };
}

const LOCATION_GRID_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5];
const MAX_LOCATION_CLUSTERS_PER_ZONE = 4000;
const MAX_LOCATIONS_PAYLOAD_BYTES = 750 * 1024;

function clusterPointsForZone(points, step) {
  const decimals = step < 0.05 ? 2 : step < 0.1 ? 2 : 1;
  const factor = Math.pow(10, decimals);
  const buckets = new Map();
  for (const pt of points) {
    const rLat = Math.round(Math.round(pt.lat / step) * step * factor) / factor;
    const rLng = Math.round(Math.round(pt.lng / step) * step * factor) / factor;
    const key = `${rLat},${rLng}`;
    const yr = pt.year && /^\d{4}$/.test(String(pt.year)) ? String(pt.year) : "unknown";
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        lat: rLat,
        lng: rLng,
        count: 1,
        sampleId: pt.id,
        thumbPath: pt.thumbPath || "",
        byYear: { [yr]: 1 },
      });
    } else {
      existing.count += 1;
      existing.byYear[yr] = (existing.byYear[yr] || 0) + 1;
      if (!existing.thumbPath && pt.thumbPath) {
        existing.sampleId = pt.id;
        existing.thumbPath = pt.thumbPath;
      }
    }
  }
  const clusters = Array.from(buckets.values()).sort((a, b) => b.count - a.count);
  return clusters.map((c) => {
    const sortedYears = {};
    for (const k of Object.keys(c.byYear).sort((a, b) => b.localeCompare(a))) {
      sortedYears[k] = c.byYear[k];
    }
    return [c.lat, c.lng, c.count, c.sampleId, c.thumbPath, sortedYears];
  });
}

/**
 * Aggregates all geotagged `present` files into compact grid clusters per zone
 * (`canonical` = LIBRARY, `staging` = RAW) guaranteed to fit in a single Firestore
 * document (`stats/locations`, 1 read for the entire world map).
 * Tuple format (v2): `[lat, lng, count, sampleId, thumbPath, byYearObj]`.
 */
function computeLocationClusters({ fileRecords = {}, now = new Date().toISOString() }) {
  const pointsByZone = { canonical: [], staging: [] };
  for (const [docId, rec] of Object.entries(fileRecords || {})) {
    if (!rec || rec.state !== "present") continue;
    const gps = rec.gps;
    if (!gps || typeof gps.lat !== "number" || typeof gps.lng !== "number") continue;
    if (gps.lat < -90 || gps.lat > 90 || gps.lng < -180 || gps.lng > 180) continue;
    const role = resolveEffectiveRootRole(rec.relPath || "", rec.rootRole || "staging");
    if (role !== "canonical" && role !== "staging") continue;
    const thumbPath = rec.thumbStatus === "ready" && rec.thumbPath ? String(rec.thumbPath) : "";
    const takenStr = String(rec.takenAt || "");
    const year = rec.year
      ? String(rec.year)
      : /^\d{4}/.test(takenStr)
      ? takenStr.slice(0, 4)
      : "unknown";
    pointsByZone[role].push({
      id: String(rec.driveFileId || docId),
      lat: gps.lat,
      lng: gps.lng,
      thumbPath,
      year,
    });
  }

  let selected = null;
  for (const step of LOCATION_GRID_STEPS) {
    const zones = {};
    let maxClusters = 0;
    for (const role of ["canonical", "staging"]) {
      const pts = pointsByZone[role];
      const clusters = clusterPointsForZone(pts, step);
      maxClusters = Math.max(maxClusters, clusters.length);
      zones[role] = {
        totalGeotagged: pts.length,
        clusterCount: clusters.length,
        precisionDeg: step,
        clusters,
      };
    }
    const candidate = {
      schemaVersion: 2,
      precisionDeg: step,
      updatedAt: now,
      zones,
    };
    const byteLen = Buffer.byteLength(JSON.stringify(candidate), "utf8");
    selected = candidate;
    if (maxClusters <= MAX_LOCATION_CLUSTERS_PER_ZONE && byteLen <= MAX_LOCATIONS_PAYLOAD_BYTES) {
      break;
    }
  }

  // Final safety trim if an extreme dataset still exceeded MAX_LOCATIONS_PAYLOAD_BYTES at 0.5 deg.
  if (selected && Buffer.byteLength(JSON.stringify(selected), "utf8") > MAX_LOCATIONS_PAYLOAD_BYTES) {
    for (const role of ["canonical", "staging"]) {
      selected.zones[role].clusters = selected.zones[role].clusters
        .slice(0, 1800)
        .map(([lat, lng, count, sampleId, _tp, byYear]) => [lat, lng, count, sampleId, "", byYear || {}]);
      selected.zones[role].clusterCount = selected.zones[role].clusters.length;
      selected.zones[role].truncated = true;
    }
  }
  if (selected && Buffer.byteLength(JSON.stringify(selected), "utf8") > MAX_LOCATIONS_PAYLOAD_BYTES) {
    for (const role of ["canonical", "staging"]) {
      selected.zones[role].clusters = selected.zones[role].clusters.map(
        ([lat, lng, count, sampleId]) => [lat, lng, count, sampleId, ""]
      );
      selected.zones[role].yearsOmitted = true;
    }
  }

  return selected;
}

const MAX_IMPORT_PAYLOAD_BYTES = 750 * 1024;

function extractRawSourceName(relPath) {
  const cleaned = String(relPath || "").replace(/^\/+|\/+$/g, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length >= 3 && parts[0].toLowerCase() === "raw") {
    return parts[1];
  }
  if (parts.length === 2 && parts[0].toLowerCase() === "raw") {
    return "(root)";
  }
  return parts[0] || "unknown";
}

function extractIsoDateParts(rec) {
  const raw = String((rec && (rec.manual?.takenAt || rec.takenAt)) || "").trim();
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { year: m[1], month: `${m[1]}-${m[2]}`, day: `${m[1]}-${m[2]}-${m[3]}` };
  const y = rec && rec.year && /^\d{4}$/.test(String(rec.year)) ? String(rec.year) : "unknown";
  return { year: y, month: y === "unknown" ? "unknown" : `${y}-00`, day: y === "unknown" ? "unknown" : `${y}-00-00` };
}

const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "3gp", "avi", "mkv", "webm"]);
const CLUE_STOPWORDS = new Set([
  "img", "dsc", "dscn", "dsci", "pxl", "sam", "wp", "vid", "mov", "mp4", "jpg", "jpeg", "heic", "heif", "png",
  "dng", "raw", "webp", "gif", "copy", "edit", "edited", "final", "image", "photo", "pic", "picture",
  "dcim", "camera", "export", "icloud", "original", "burst", "live", "hdr", "full", "size", "new", "the", "and",
]);

function extractDateFromFilename(name) {
  const s = String(name || "");
  if (!s) return null;
  let m = s.match(/(?:^|[^0-9])(19\d{2}|20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/);
  if (!m) return null;
  const yr = m[1];
  const mo = m[2];
  const da = m[3];
  const maxByMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (Number(da) > maxByMonth[Number(mo) - 1]) return null;
  return { year: yr, month: `${yr}-${mo}`, day: `${yr}-${mo}-${da}` };
}

function extractFilenameClueTokens(name) {
  const base = String(name || "").replace(/\.[a-z0-9]{1,5}$/i, "");
  const out = [];
  if (/whatsapp/i.test(base)) out.push("whatsapp");
  if (/screenshot|bildschirmfoto/i.test(base)) out.push("screenshot");
  if (/signal/i.test(base)) out.push("signal");
  if (/^dji[_-]/i.test(base)) out.push("drone");
  if (/pano|panorama/i.test(base)) out.push("panorama");
  const words = base.split(/[^A-Za-zÀ-ɏ]+/).map((w) => w.toLowerCase());
  for (const w of words) {
    if (w.length < 3 || w.length > 24) continue;
    if (CLUE_STOPWORDS.has(w)) continue;
    if (/^[a-z]+$/.test(w)) out.push(w);
  }
  return out;
}

function classifyImportDate(rec) {
  const src = String(rec?.takenAtSource || "").toLowerCase();
  const rawTaken = String((rec && (rec.manual?.takenAt || rec.takenAt)) || "").trim();
  if (src === "exif" || rec?.manual?.takenAt) {
    const m = rawTaken.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return { year: m[1], month: `${m[1]}-${m[2]}`, day: `${m[1]}-${m[2]}-${m[3]}`, dateQuality: "exif" };
  }
  const fnDate = extractDateFromFilename(rec?.name || "");
  if (fnDate) {
    return { ...fnDate, dateQuality: "filename" };
  }
  const m = rawTaken.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { year: m[1], month: `${m[1]}-${m[2]}`, day: `${m[1]}-${m[2]}-${m[3]}`, dateQuality: "fallback" };
  const y = rec && rec.year && /^\d{4}$/.test(String(rec.year)) ? String(rec.year) : "unknown";
  return {
    year: y,
    month: y === "unknown" ? "unknown" : `${y}-00`,
    day: y === "unknown" ? "unknown" : `${y}-00-00`,
    dateQuality: "fallback",
  };
}

/**
 * Computes 1-read `stats/imports` document summarizing `raw/<source>` files
 * as already imported (SHA-256 present in `library/`) vs not yet imported,
 * grouped by source, year, and date pile (day/month) with EXIF vs fallback-date
 * separation and filename/folder clue extraction.
 */
function computeImportPiles({
  fileRecords = {},
  now = new Date().toISOString(),
  maxDayPilesPerSource = 220,
  maxMonthPilesPerSource = 120,
}) {
  const canonicalShas = new Set();
  let canonicalTotalFiles = 0;

  for (const rec of Object.values(fileRecords || {})) {
    if (!rec || rec.state !== "present") continue;
    const role = resolveEffectiveRootRole(rec.relPath || "", rec.rootRole || "staging");
    if (role !== "canonical") continue;
    canonicalTotalFiles += 1;
    const sha = typeof rec.sha256 === "string" && rec.sha256 ? rec.sha256.toLowerCase() : "";
    if (sha) canonicalShas.add(sha);
  }

  const sourcesMap = new Map();
  let totalRawFiles = 0;
  let totalImported = 0;
  let totalUnimported = 0;
  let totalNoHash = 0;

  for (const [docId, rec] of Object.entries(fileRecords || {})) {
    if (!rec || rec.state !== "present") continue;
    const role = resolveEffectiveRootRole(rec.relPath || "", rec.rootRole || "staging");
    if (role !== "staging") continue;

    const source = extractRawSourceName(rec.relPath || "");
    const { year, month, day, dateQuality } = classifyImportDate(rec);
    const sha = typeof rec.sha256 === "string" && rec.sha256 ? rec.sha256.toLowerCase() : "";
    const hasHash = Boolean(sha);
    const isImported = hasHash && canonicalShas.has(sha);
    const bytes = Math.max(0, Number(rec.sizeBytes) || 0);
    const ext = String(rec.ext || normalizeExtension(rec.name || "") || "none").toLowerCase();
    const isVideo = VIDEO_EXTENSIONS.has(ext) || String(rec.mimeType || "").startsWith("video/");
    const hasGps = Boolean(
      rec.gps &&
        typeof rec.gps.lat === "number" &&
        typeof rec.gps.lng === "number" &&
        rec.gps.lat >= -90 &&
        rec.gps.lat <= 90 &&
        rec.gps.lng >= -180 &&
        rec.gps.lng <= 180
    );
    const parts = String(rec.relPath || "").replace(/^\/+|\/+$/g, "").split("/");
    const subHint = parts.length >= 4 ? parts[2] : "";
    const clues = extractFilenameClueTokens(rec.name || "");

    let src = sourcesMap.get(source);
    if (!src) {
      src = {
        source,
        isFrozenBaseline: source.toLowerCase() === "ds216",
        totalFiles: 0,
        importedCount: 0,
        unimportedCount: 0,
        noHashCount: 0,
        exifCount: 0,
        fallbackDateCount: 0,
        videoCount: 0,
        totalBytes: 0,
        unimportedBytes: 0,
        byYear: {},
        dayBuckets: new Map(),
        monthBuckets: new Map(),
      };
      sourcesMap.set(source, src);
    }

    totalRawFiles += 1;
    src.totalFiles += 1;
    src.totalBytes += bytes;
    if (dateQuality === "fallback") src.fallbackDateCount += 1;
    else src.exifCount += 1;
    if (isVideo) src.videoCount += 1;
    if (!src.byYear[year]) src.byYear[year] = { total: 0, imported: 0, unimported: 0, noHash: 0 };
    src.byYear[year].total += 1;

    if (!hasHash) {
      totalNoHash += 1;
      src.noHashCount += 1;
      src.byYear[year].noHash += 1;
    } else if (isImported) {
      totalImported += 1;
      src.importedCount += 1;
      src.byYear[year].imported += 1;
    } else {
      totalUnimported += 1;
      src.unimportedCount += 1;
      src.unimportedBytes += bytes;
      src.byYear[year].unimported += 1;
    }

    // Separate real dated piles from upload-date fallback piles so e.g. 13k Dec-2026 JPG exports
    // never mix into genuine EXIF event piles.
    const qualityTag = dateQuality === "fallback" ? "fallback" : "dated";
    const dayKey = qualityTag === "fallback" ? `${day}#fallback` : day;
    const monthKey = qualityTag === "fallback" ? `${month}#fallback` : month;

    const updateBucket = (map, mapKey, displayKey) => {
      let b = map.get(mapKey);
      if (!b) {
        b = {
          key: displayKey,
          year,
          dateQuality: qualityTag,
          exifCount: 0,
          filenameDateCount: 0,
          fallbackCount: 0,
          videoCount: 0,
          total: 0,
          imported: 0,
          unimported: 0,
          noHash: 0,
          bytes: 0,
          unimportedBytes: 0,
          gpsCount: 0,
          latSum: 0,
          lngSum: 0,
          sampleId: String(rec.driveFileId || docId),
          thumbPath: rec.thumbStatus === "ready" && rec.thumbPath ? String(rec.thumbPath) : "",
          parentId: String(rec.parentId || ""),
          subCounts: {},
          extCounts: {},
          clueCounts: {},
        };
        map.set(mapKey, b);
      }
      b.total += 1;
      b.bytes += bytes;
      if (dateQuality === "exif") b.exifCount += 1;
      else if (dateQuality === "filename") b.filenameDateCount += 1;
      else b.fallbackCount += 1;
      if (isVideo) b.videoCount += 1;
      b.extCounts[ext] = (b.extCounts[ext] || 0) + 1;
      if (!hasHash) b.noHash += 1;
      else if (isImported) b.imported += 1;
      else {
        b.unimported += 1;
        b.unimportedBytes += bytes;
      }
      if (hasGps) {
        b.gpsCount += 1;
        b.latSum += rec.gps.lat;
        b.lngSum += rec.gps.lng;
      }
      if (subHint) b.subCounts[subHint] = (b.subCounts[subHint] || 0) + 1;
      for (const tok of clues) {
        b.clueCounts[tok] = (b.clueCounts[tok] || 0) + 1;
      }
      if (!b.thumbPath && rec.thumbStatus === "ready" && rec.thumbPath) {
        b.sampleId = String(rec.driveFileId || docId);
        b.thumbPath = String(rec.thumbPath);
      }
    };

    updateBucket(src.dayBuckets, dayKey, day);
    updateBucket(src.monthBuckets, monthKey, month);
  }

  const finalizeBuckets = (map, limit) => {
    const arr = Array.from(map.values())
      .map((b) => {
        let topSub = "";
        let topSubCount = 0;
        for (const [k, v] of Object.entries(b.subCounts)) {
          if (v > topSubCount) {
            topSubCount = v;
            topSub = k;
          }
        }
        const topClues = Object.entries(b.clueCounts)
          .filter(([, cnt]) => cnt >= 2 || b.total <= 5)
          .sort((a, b2) => b2[1] - a[1])
          .slice(0, 3)
          .map(([tok]) => tok);
        const topExts = Object.entries(b.extCounts)
          .sort((a, b2) => b2[1] - a[1])
          .slice(0, 4);
        const extMap = {};
        for (const [k, v] of topExts) extMap[k] = v;
        return {
          key: b.key,
          year: b.year,
          dateQuality: b.dateQuality,
          exifCount: b.exifCount,
          filenameDateCount: b.filenameDateCount,
          fallbackCount: b.fallbackCount,
          videoCount: b.videoCount,
          extCounts: extMap,
          clues: topClues,
          total: b.total,
          imported: b.imported,
          unimported: b.unimported,
          noHash: b.noHash,
          bytes: b.bytes,
          unimportedBytes: b.unimportedBytes,
          sampleId: b.sampleId,
          thumbPath: b.thumbPath,
          parentId: b.parentId,
          folderHint: topSub,
          centerLat: b.gpsCount ? Math.round((b.latSum / b.gpsCount) * 1000) / 1000 : null,
          centerLng: b.gpsCount ? Math.round((b.lngSum / b.gpsCount) * 1000) / 1000 : null,
          gpsCount: b.gpsCount,
        };
      })
      .sort((a, b) => {
        // Keep genuine EXIF/filename piles ahead of upload-date fallback dumps.
        if (a.dateQuality !== b.dateQuality) return a.dateQuality === "dated" ? -1 : 1;
        if (b.unimported !== a.unimported) return b.unimported - a.unimported;
        if (b.total !== a.total) return b.total - a.total;
        return b.key.localeCompare(a.key);
      });
    return arr.slice(0, limit);
  };

  const sources = Array.from(sourcesMap.values())
    .map((src) => ({
      source: src.source,
      isFrozenBaseline: src.isFrozenBaseline,
      totalFiles: src.totalFiles,
      importedCount: src.importedCount,
      unimportedCount: src.unimportedCount,
      noHashCount: src.noHashCount,
      exifCount: src.exifCount,
      fallbackDateCount: src.fallbackDateCount,
      videoCount: src.videoCount,
      totalBytes: src.totalBytes,
      unimportedBytes: src.unimportedBytes,
      byYear: sortKeys(src.byYear),
      dayPileCount: src.dayBuckets.size,
      monthPileCount: src.monthBuckets.size,
      dayPiles: finalizeBuckets(src.dayBuckets, maxDayPilesPerSource),
      monthPiles: finalizeBuckets(src.monthBuckets, maxMonthPilesPerSource),
    }))
    .sort((a, b) => {
      if (b.unimportedCount !== a.unimportedCount) return b.unimportedCount - a.unimportedCount;
      return b.totalFiles - a.totalFiles;
    });

  let result = {
    schemaVersion: 2,
    updatedAt: now,
    canonicalTotalFiles,
    canonicalUniqueSha: canonicalShas.size,
    totalRawFiles,
    totalImported,
    totalUnimported,
    totalNoHash,
    sources,
  };

  // Ensure the document stays safely below Firestore's 1 MiB limit.
  const caps = [120, 60, 25];
  for (const cap of caps) {
    if (Buffer.byteLength(JSON.stringify(result), "utf8") <= MAX_IMPORT_PAYLOAD_BYTES) break;
    result.sources = result.sources.map((s) => ({
      ...s,
      dayPiles: s.dayPiles.slice(0, cap),
      monthPiles: s.monthPiles.slice(0, Math.min(cap, s.monthPiles.length)),
      truncated: true,
    }));
  }

  return result;
}

function shouldRunScheduledMetadataScan({
  syncData = {},
  nowMs = Date.now(),
  dailyIntervalMs = 24 * 60 * 60 * 1000,
}) {
  const data = syncData || {};
  if (data.autoBackgroundEnabled !== true) {
    return { run: false, reason: "disabled" };
  }
  const lock = data.scanLock;
  if (lock && Number(lock.expiresAtMs || 0) > nowMs) {
    return { run: false, reason: "locked", lockedBy: lock.owner || lock.runId || "unknown" };
  }
  const queueLen = Array.isArray(data.scanQueue) ? data.scanQueue.length : 0;
  if (queueLen > 0) {
    return { run: true, mode: "resume", reason: "queued_folders", queueLength: queueLen };
  }
  if (data.autoDailyEnabled === true) {
    const lastMs = Date.parse(data.lastFullScanAt || "");
    if (Number.isNaN(lastMs) || nowMs - lastMs >= dailyIntervalMs) {
      return { run: true, mode: "daily", reason: "daily_due", queueLength: 0 };
    }
  }
  return { run: false, reason: "idle" };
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

function validateDriveFolderName(name) {
  const s = String(name || "").trim();
  if (!s) return { valid: false, error: "Folder name cannot be empty." };
  if (s === "." || s === "..") return { valid: false, error: "Folder name cannot be '.' or '..'." };
  if (/[\\/\x00-\x1F\x7F]/.test(s)) {
    return { valid: false, error: "Folder name cannot contain '/', '\\', or control characters." };
  }
  if (s.length > 200) return { valid: false, error: "Folder name is too long (max 200 chars)." };
  return { valid: true, name: s };
}

function computeRenamedFolderRelPath(oldRelPath, newName) {
  const cleaned = String(oldRelPath || "").replace(/^\/+|\/+$/g, "");
  const parts = cleaned ? cleaned.split("/") : [];
  if (!parts.length) return String(newName || "").trim();
  parts[parts.length - 1] = String(newName || "").trim();
  return parts.join("/");
}

function parseYamlScalarInline(raw) {
  const s = String(raw || "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : inner;
  }
  return s;
}

function parseYamlArrayInline(raw) {
  const s = String(raw || "").trim();
  if (!s || s === "[]") return [];
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const out = [];
    let cur = "";
    let quote = "";
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
          cur += inner[i + 1];
          i += 1;
        } else if (ch === quote) {
          quote = "";
        } else {
          cur += ch;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ",") {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * Pure YAML frontmatter parser for event `README.md` files (ADR-0010).
 */
function parseEventReadmeFrontmatter(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const result = {
    id: "",
    title: "",
    date_start: "",
    date_end: "",
    location: "",
    geo: "",
    people: [],
    tags: [],
    cover: "",
    visibility: "private",
    body: text.trim(),
  };
  if (!match) return result;
  const [, frontmatter, rest] = match;
  result.body = rest.trim();
  for (const line of frontmatter.split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key === "people" || key === "tags") {
      result[key] = parseYamlArrayInline(val);
    } else if (key === "visibility") {
      const v = parseYamlScalarInline(val).toLowerCase();
      result.visibility = v === "public" || v === "shared" || v === "private" ? v : "private";
    } else if (key in result) {
      result[key] = parseYamlScalarInline(val);
    }
  }
  return result;
}

/**
 * Evaluate archive coherence across `files/`, `folders/`, and `events/` (checks 1–6):
 *  - Check 2: Broken `cover:` references inside event README drafts
 *  - Check 4: EXIF `takenAt` year vs parent `library/YYYY/` folder year mismatch
 *  - Check 6: Missing WebP thumbnails on present image files & invalid `rootRole`
 * Returns compact summary + capped samples guaranteed to fit in `stats/coherence`.
 */
function computeArchiveCoherenceReport({
  fileRecords = {},
  folderMap = {},
  eventDrafts = {},
  now = new Date().toISOString(),
  maxSamples = 50,
}) {
  let exifYearMismatchCount = 0;
  const exifYearMismatchSamples = [];
  let missingExifDateCount = 0;
  const missingExifDateSamples = [];
  let missingThumbCount = 0;
  let invalidRootRoleCount = 0;
  const invalidRootRoleSamples = [];
  let validImageCount = 0;
  let brokenCoverCount = 0;
  const brokenCoverSamples = [];
  const filesByParentName = new Map(); // folderId -> Set<lowercase name>

  for (const [docId, rec] of Object.entries(fileRecords || {})) {
    if (!rec || rec.state !== "present") continue;
    const rp = String(rec.relPath || "").replace(/^\/+|\/+$/g, "");
    const fid = String(rec.parentId || "");
    const fname = String(rec.name || "").trim().toLowerCase();
    if (fid && fname) {
      if (!filesByParentName.has(fid)) filesByParentName.set(fid, new Set());
      filesByParentName.get(fid).add(fname);
    }

    const expectedRole = resolveEffectiveRootRole(rp, rec.rootRole || "staging");
    if (rec.rootRole !== expectedRole && (rp.toLowerCase().startsWith("library/") || rp.toLowerCase().startsWith("raw/"))) {
      invalidRootRoleCount += 1;
      if (invalidRootRoleSamples.length < maxSamples) {
        invalidRootRoleSamples.push({ id: docId, relPath: rp, actual: rec.rootRole || "", expected: expectedRole });
      }
    }

    if (String(rec.mimeType || "").startsWith("image/")) {
      validImageCount += 1;
      if (rec.thumbStatus !== "ready" || !rec.thumbPath) {
        missingThumbCount += 1;
      }
    }

    // Check EXIF takenAt year vs `library/YYYY/...` folder year
    const parts = rp.split("/");
    if (parts[0]?.toLowerCase() === "library" && /^\d{4}$/.test(parts[1] || "")) {
      const folderYear = parts[1];
      const taken = String(rec.manual?.takenAt || rec.takenAt || "").trim();
      const takenYearMatch = taken.match(/^(\d{4})/);
      if (!takenYearMatch) {
        missingExifDateCount += 1;
        if (missingExifDateSamples.length < maxSamples) {
          missingExifDateSamples.push({
            id: docId,
            relPath: rp,
            folderYear,
            createdTime: rec.createdTime || null,
            modifiedTime: rec.modifiedTime || null,
          });
        }
      } else if (takenYearMatch[1] !== folderYear) {
        exifYearMismatchCount += 1;
        if (exifYearMismatchSamples.length < maxSamples) {
          exifYearMismatchSamples.push({
            id: docId,
            relPath: rp,
            folderYear,
            takenYear: takenYearMatch[1],
            takenAt: taken,
            takenAtSource: rec.takenAtSource || "",
            createdTime: rec.createdTime || null,
            modifiedTime: rec.modifiedTime || null,
          });
        }
      }
    }
  }

  for (const [folderId, draft] of Object.entries(eventDrafts || {})) {
    const cover = String(draft?.cover || "").trim();
    if (!cover) continue;
    const set = filesByParentName.get(folderId);
    if (!set || !set.has(cover.toLowerCase())) {
      brokenCoverCount += 1;
      if (brokenCoverSamples.length < maxSamples) {
        brokenCoverSamples.push({
          folderId,
          relPath: folderMap[folderId]?.relPath || draft.relPath || folderId,
          cover,
        });
      }
    }
  }

  return {
    schemaVersion: 1,
    updatedAt: now,
    brokenCoverCount,
    brokenCoverSamples,
    exifYearMismatchCount,
    exifYearMismatchSamples,
    missingExifDateCount,
    missingExifDateSamples,
    missingThumbCount,
    validImageCount,
    invalidRootRoleCount,
    invalidRootRoleSamples,
  };
}

module.exports = {
  GOOGLE_FOLDER_MIME,
  GOOGLE_SHORTCUT_MIME,
  GOOGLE_NATIVE_MIME_PREFIX,
  DEFAULT_SUPPORTED_EXTENSIONS,
  DEFAULT_EXCLUDE_PATTERNS,
  VALID_ROOT_ROLES,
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
  buildScopedFolderTree,
  buildParentBatchQuery,
  accumulateBatchFileCounts,
  finalizeCountsFromFolderMap,
  computeCountsResult,
  computeCountsFromBulkListing,
  computeDuplicateGroups,
  computeZoneStatsAndOverlap,
  computeLocationClusters,
  computeImportPiles,
  computeArchiveCoherenceReport,
  findStaleFolderIds,
  computeFullPublicStats,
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
};
