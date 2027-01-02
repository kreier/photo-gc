/**
 * Pure curation, camera-normalization, duplicate-swap, burst-collapse,
 * export-subset evaluation, and curation-backup helpers (ADR-0008 & ADR-0009).
 *
 * Zero DOM or Firebase imports so this ES module runs identically in browsers
 * and in Node.js unit tests (`node --test`).
 */

export const APP_VERSION = "1.6.0";
export const SHELL_CACHE_NAME = "photo-gc-shell-v48";

export const VALID_ROOT_ROLES = ["canonical", "staging", "quarantine"];

/**
 * Determine effective zone role from folder/file `relPath`.
 * When `photo-gc/` is scanned as a single parent root, `library/` is always
 * `canonical` (Curated) and `raw/` is always `staging` (RAW).
 */
export function resolveEffectiveRootRole(relPath, defaultRole = "staging") {
  const cleaned = String(relPath || "").replace(/^\/+|\/+$/g, "");
  const lower = cleaned.toLowerCase();
  if (lower === "library" || lower.startsWith("library/")) return "canonical";
  if (lower === "raw" || lower.startsWith("raw/")) return "staging";
  if (lower === "_quarantine" || lower.startsWith("_quarantine/")) return "quarantine";
  return VALID_ROOT_ROLES.includes(defaultRole) ? defaultRole : "staging";
}

export const VALID_PICK_STATUSES = ["pick", "neutral", "reject"];

export const DELETE_REASONS = [
  { code: "exact_duplicate", label: "Exact SHA-256 duplicate" },
  { code: "near_duplicate", label: "Near / visual duplicate" },
  { code: "burst_reject", label: "Unpicked burst / series shot" },
  { code: "quality_reject", label: "Blurry / exposure / pocket shot" },
  { code: "unwanted", label: "Unwanted / screenshot / clutter" },
  { code: "corrupt", label: "Corrupt or unreadable file" },
];

export const RAW_EXTENSIONS = new Set([
  "dng",
  "raw",
  "cr2",
  "cr3",
  "nef",
  "arw",
  "orf",
  "rw2",
]);

const DELIVERY_EXT_PRIORITY = {
  jpg: 1,
  jpeg: 1,
  heic: 2,
  heif: 2,
  webp: 3,
  png: 4,
  tif: 5,
  tiff: 5,
  mp4: 6,
  mov: 7,
  m4v: 7,
};

export const DEFAULT_EXPORT_TAGS = [
  "export",
  "icloud",
  "gphotos",
  "google-photos",
  "highlights",
  "share",
];

export function esc(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = Number(bytes);
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return i >= 2 ? `${val.toFixed(2)} ${units[i]}` : `${Math.round(val)} ${units[i]}`;
}

export function formatTimestamp(val) {
  if (!val) return "—";
  if (typeof val === "object" && typeof val.toDate === "function") {
    return val.toDate().toLocaleString();
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleString();
}

export function parseTagList(raw) {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map((s) => String(s || "").trim()).filter(Boolean)));
  }
  return Array.from(
    new Set(
      String(raw || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

export function shortenCameraName(name) {
  let s = String(name || "");
  const badIdx = s.search(/[\uFFFD\x00-\x1F\x7F]/);
  if (badIdx >= 0) {
    s = s.slice(0, badIdx);
  }
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return "unknown";

  s = s.replace(/^CASIO\s+COMPUTER(?:\s+CO\.?,?\s*L(?:T(?:D\.?)?)?)?\s*/i, "CASIO ");
  s = s.replace(/^PENTAX\s+Corporation\s*/i, "PENTAX ");
  s = s.replace(
    /^OLYMPUS\s+(?:IMAGING\s+CORP\.?|OPTICAL\s+CO\.?,?\s*L(?:T(?:D\.?)?)?|CORPORATION)\s*/i,
    "OLYMPUS "
  );
  s = s.replace(/^EASTMAN\s+KODAK\s+COMPANY\s*/i, "KODAK ");
  s = s.replace(/^NIKON\s+CORPORATION\s*/i, "NIKON ");
  s = s.replace(/^SANYO\s+Electric\s+Co\.?,?\s*Ltd\.?\s*/i, "SANYO ");
  s = s.replace(/^samsung\b/i, "Samsung");
  s = s.replace(/\s+/g, " ").trim();

  // Collapse duplicated leading brand token (e.g., "PENTAX PENTAX Optio S").
  s = s.replace(/^([A-Za-z0-9-]+)\s+\1\b\s*/i, "$1 ");

  return s.replace(/\s+/g, " ").trim() || "unknown";
}

export function sortMapDesc(obj) {
  return Object.fromEntries(
    Object.entries(obj || {}).sort((a, b) => Number(b[1]) - Number(a[1]))
  );
}

export function sortYearAsc(obj) {
  return Object.fromEntries(
    Object.entries(obj || {}).sort((a, b) => {
      if (a[0] === "unknown") return 1;
      if (b[0] === "unknown") return -1;
      return a[0].localeCompare(b[0]);
    })
  );
}

export function normalizeCameraMap(obj) {
  const totals = {};
  const displayNames = {};
  const titles = {};
  for (const [rawKey, rawVal] of Object.entries(obj || {})) {
    const shortKey = shortenCameraName(rawKey) || rawKey;
    const canonKey = shortKey.toLowerCase();
    const val = Number(rawVal) || 0;
    if (!displayNames[canonKey]) displayNames[canonKey] = shortKey;
    totals[canonKey] = (totals[canonKey] || 0) + val;
    if (!titles[canonKey]) titles[canonKey] = [];
    if (!titles[canonKey].includes(rawKey)) titles[canonKey].push(rawKey);
  }
  const mergedMap = {};
  const mergedTitles = {};
  for (const [canonKey, val] of Object.entries(totals)) {
    const label = displayNames[canonKey];
    mergedMap[label] = val;
    mergedTitles[label] = titles[canonKey];
  }
  return { map: sortMapDesc(mergedMap), titles: mergedTitles };
}

export function swapDuplicateOperationPayload(op, now = new Date().toISOString()) {
  if (!op || String(op.type || "").toLowerCase() !== "quarantine") {
    throw new Error("Only 'quarantine' operations can swap kept and quarantine copies.");
  }
  if (String(op.status || "").toLowerCase() !== "pending") {
    throw new Error("Only 'pending' operations can be swapped.");
  }
  const keptId = String(op.keptDriveFileId || "").trim();
  const candId = String(op.driveFileId || "").trim();
  if (!keptId || !candId) {
    throw new Error("Operation has no paired keptDriveFileId to swap with.");
  }
  return {
    ...op,
    driveFileId: keptId,
    fromParentId: op.keptParentId || "",
    fromRelPath: op.keptRelPath || "",
    fromName: op.keptName || "",
    fromRootId: op.keptRootId || "",
    keptDriveFileId: candId,
    keptParentId: op.fromParentId || "",
    keptRelPath: op.fromRelPath || "",
    keptName: op.fromName || "",
    keptRootId: op.fromRootId || "",
    updatedAt: now,
  };
}

export function selectBestDeliveryFile(photoFiles, { allowRawFallback = false } = {}) {
  const present = (photoFiles || []).filter((f) => f && f.state === "present");
  if (!present.length) return null;

  const nonRaw = present.filter((f) => !RAW_EXTENSIONS.has(String(f.ext || "").toLowerCase()));
  const candidates = nonRaw.length ? nonRaw : allowRawFallback ? present : [];
  if (!candidates.length) return null;

  return candidates.slice().sort((a, b) => {
    const ca = a.rootRole === "canonical" ? 0 : 1;
    const cb = b.rootRole === "canonical" ? 0 : 1;
    if (ca !== cb) return ca - cb;
    const ea = DELIVERY_EXT_PRIORITY[String(a.ext || "").toLowerCase()] || 50;
    const eb = DELIVERY_EXT_PRIORITY[String(b.ext || "").toLowerCase()] || 50;
    if (ea !== eb) return ea - eb;
    const pa = Number(a.width || 0) * Number(a.height || 0) || Number(a.sizeBytes || 0);
    const pb = Number(b.width || 0) * Number(b.height || 0) || Number(b.sizeBytes || 0);
    if (pa !== pb) return pb - pa;
    return String(a.driveFileId || a.id || "").localeCompare(String(b.driveFileId || b.id || ""));
  })[0];
}

/**
 * Collapse burst stacks for visual gallery browsing when `collapseStacks` is enabled.
 * Returns `{ visibleItems, stackCountsById }` where each stack shows only its primary/picked frame.
 */
export function collapseBurstStacksForGrid(items, { collapseStacks = true } = {}) {
  const list = Array.isArray(items) ? items : [];
  const stackMembers = new Map();
  for (const it of list) {
    if (it && it.stackId) {
      if (!stackMembers.has(it.stackId)) stackMembers.set(it.stackId, []);
      stackMembers.get(it.stackId).push(it);
    }
  }

  const stackCountsById = {};
  const chosenFileIdByStack = {};
  for (const [sid, members] of stackMembers.entries()) {
    stackCountsById[sid] = members.length;
    const sorted = members.slice().sort((a, b) => {
      const pa = a.pickStatus === "pick" ? 2 : a.isStackPrimary ? 1 : 0;
      const pb = b.pickStatus === "pick" ? 2 : b.isStackPrimary ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ra = Number(a.rating || 0);
      const rb = Number(b.rating || 0);
      if (ra !== rb) return rb - ra;
      return String(a.takenAt || "").localeCompare(String(b.takenAt || ""));
    });
    chosenFileIdByStack[sid] = sorted[0].driveFileId || sorted[0].id;
  }

  if (!collapseStacks) {
    return { visibleItems: list, stackCountsById };
  }

  const seenStacks = new Set();
  const visibleItems = [];
  for (const it of list) {
    if (!it || !it.stackId || (stackCountsById[it.stackId] || 0) <= 1) {
      visibleItems.push(it);
      continue;
    }
    if (seenStacks.has(it.stackId)) continue;
    seenStacks.add(it.stackId);
    const winnerId = chosenFileIdByStack[it.stackId];
    const winner =
      (stackMembers.get(it.stackId) || []).find((m) => (m.driveFileId || m.id) === winnerId) || it;
    visibleItems.push(winner);
  }

  return { visibleItems, stackCountsById };
}

/**
 * Evaluate ADR-0009 export subset for iCloud Photos / Google Photos.
 */
export function evaluateExportSubset(
  filesList,
  {
    stacksById = {},
    profileId = "icloud",
    target = "icloud",
    requireCanonical = true,
    minRating = 3,
    includeTags = DEFAULT_EXPORT_TAGS,
    collapseStacks = true,
    allowRawFallback = false,
    now = new Date().toISOString(),
  } = {}
) {
  const tagSet = new Set((includeTags || []).map((t) => String(t || "").trim().toLowerCase()).filter(Boolean));
  const targetNorm = String(target || profileId || "icloud").trim().toLowerCase();

  const filesByPhoto = new Map();
  for (const rec of filesList || []) {
    if (!rec || rec.state !== "present") continue;
    if (requireCanonical && (rec.rootRole || "staging") !== "canonical") continue;
    const pid = String(rec.photoId || rec.driveFileId || rec.id || "");
    if (!pid) continue;
    if (!filesByPhoto.has(pid)) filesByPhoto.set(pid, []);
    filesByPhoto.get(pid).push(rec);
  }

  const stackHasExplicitPick = new Map();
  const stackMembersSeen = new Map();
  for (const [pid, pfiles] of filesByPhoto.entries()) {
    const sid = pfiles.map((f) => f.stackId).find(Boolean) || "";
    if (!sid) continue;
    if (!stackMembersSeen.has(sid)) stackMembersSeen.set(sid, []);
    stackMembersSeen.get(sid).push(pid);
    if (pfiles.some((f) => f.pickStatus === "pick")) {
      stackHasExplicitPick.set(sid, true);
    }
  }

  const items = [];
  let suppressedBurstFrames = 0;
  let rejectedPhotos = 0;
  let unpickedSkipped = 0;
  let rawOnlySkipped = 0;

  const sortedPids = Array.from(filesByPhoto.keys()).sort();
  for (const pid of sortedPids) {
    const pfiles = filesByPhoto.get(pid);
    if (pfiles.some((f) => f.pickStatus === "reject")) {
      rejectedPhotos += 1;
      continue;
    }

    const isPick = pfiles.some((f) => f.pickStatus === "pick");
    const rating = Math.max(0, ...pfiles.map((f) => Number(f.rating || 0)));
    const stackId = pfiles.map((f) => f.stackId).find(Boolean) || null;
    let isStackPrimary = pfiles.some((f) => Boolean(f.isStackPrimary));
    if (stackId && stacksById[stackId] && stacksById[stackId].primaryPhotoId === pid) {
      isStackPrimary = true;
    }

    if (collapseStacks && stackId) {
      if (stackHasExplicitPick.get(stackId)) {
        if (!isPick) {
          suppressedBurstFrames += 1;
          continue;
        }
      } else if (!isStackPrimary) {
        const members = (stackMembersSeen.get(stackId) || [pid]).slice().sort();
        if (pid !== members[0]) {
          suppressedBurstFrames += 1;
          continue;
        }
      }
    }

    const allTags = new Set();
    const allTargets = new Set();
    for (const f of pfiles) {
      for (const t of f.tags || []) allTags.add(String(t).trim().toLowerCase());
      for (const c of f.categories || []) allTags.add(String(c).trim().toLowerCase());
      for (const et of f.exportTargets || []) allTargets.add(String(et).trim().toLowerCase());
    }

    let tagMatches = allTargets.has(targetNorm) || allTags.has(targetNorm);
    if (!tagMatches) {
      for (const t of allTags) {
        if (tagSet.has(t)) {
          tagMatches = true;
          break;
        }
      }
    }

    const qualifies = isPick || (minRating > 0 && rating >= minRating) || tagMatches;
    if (!qualifies) {
      unpickedSkipped += 1;
      continue;
    }

    const delivery = selectBestDeliveryFile(pfiles, { allowRawFallback });
    if (!delivery) {
      rawOnlySkipped += 1;
      continue;
    }

    items.push({
      exportItemId: `${profileId}_${pid}`,
      profileId,
      target: targetNorm,
      photoId: pid,
      selectedDriveFileId: delivery.driveFileId || delivery.id,
      relPath: delivery.relPath || delivery.name || "",
      name: delivery.name || "",
      ext: delivery.ext || "",
      mimeType: delivery.mimeType || "",
      sha256: delivery.sha256 || null,
      sizeBytes: Number(delivery.sizeBytes || 0),
      takenAt: (delivery.manual && delivery.manual.takenAt) || delivery.takenAt || null,
      rating,
      pickStatus: isPick ? "pick" : "neutral",
      stackId,
      thumbPath: delivery.thumbPath || null,
      thumbStatus: delivery.thumbStatus || null,
      desiredState: "present",
      evaluatedAt: now,
    });
  }

  const exportedBytes = items.reduce((sum, it) => sum + it.sizeBytes, 0);
  return {
    profileId,
    target: targetNorm,
    evaluatedAt: now,
    criteria: {
      requireCanonical,
      minRating,
      includeTags: Array.from(tagSet).sort(),
      collapseStacks,
    },
    summary: {
      candidatePhotos: filesByPhoto.size,
      exportedPhotos: items.length,
      exportedBytes,
      suppressedBurstFrames,
      rejectedPhotos,
      unpickedSkipped,
      rawOnlySkipped,
    },
    items,
  };
}

/**
 * Build a portable disaster-recovery JSON snapshot of all human curation & tombstones
 * (inspired by kreier/bilder v0.9.0 curation JSON export).
 */
export function buildCurationBackupSnapshot({
  files = [],
  stacks = [],
  tombstones = [],
  now = new Date().toISOString(),
} = {}) {
  const curatedFiles = [];
  for (const f of files) {
    if (!f) continue;
    const hasManual =
      f.manual && (f.manual.title || f.manual.notes || f.manual.takenAt);
    const hasCuration =
      (f.pickStatus && f.pickStatus !== "neutral") ||
      Number(f.rating || 0) > 0 ||
      Boolean(f.stackId) ||
      (Array.isArray(f.tags) && f.tags.length > 0) ||
      (Array.isArray(f.categories) && f.categories.length > 0) ||
      (Array.isArray(f.exportTargets) && f.exportTargets.length > 0) ||
      hasManual;
    if (!hasCuration) continue;
    curatedFiles.push({
      driveFileId: f.driveFileId || f.id,
      photoId: f.photoId || f.driveFileId || f.id,
      sha256: f.sha256 || null,
      relPath: f.relPath || "",
      pickStatus: f.pickStatus || "neutral",
      rating: Number(f.rating || 0),
      stackId: f.stackId || null,
      isStackPrimary: Boolean(f.isStackPrimary),
      tags: f.tags || [],
      categories: f.categories || [],
      exportTargets: f.exportTargets || [],
      manual: f.manual || {},
    });
  }

  return {
    schema: "photo-gc-curation-v1",
    appVersion: APP_VERSION,
    exportedAt: now,
    counts: {
      curatedFiles: curatedFiles.length,
      stacks: stacks.length,
      tombstones: tombstones.length,
    },
    curatedFiles,
    stacks,
    tombstones,
  };
}

/**
 * Build a hierarchical folder tree grouped by storage zone (`LIBRARY` / `RAW` / `Quarantine`).
 * Computes exact recursive sums (`sumFileCount`, `sumBytes`, `descendantFolderCount`)
 * bottom-up so collapsed rows always display totals including all subfolders.
 */
export function buildFolderTree(folders = [], roots = []) {
  const rootById = new Map();
  for (const r of roots || []) {
    const rid = r.rootId || r.id;
    if (rid) rootById.set(String(rid), r);
  }

  const groups = {
    canonical: {
      id: "__zone__:canonical",
      name: "LIBRARY",
      label: "LIBRARY (Curated)",
      relPath: "",
      rootRole: "canonical",
      isZoneRoot: true,
      folderId: null,
      directFileCount: 0,
      directBytes: 0,
      children: [],
    },
    staging: {
      id: "__zone__:staging",
      name: "RAW",
      label: "RAW (Staging)",
      relPath: "",
      rootRole: "staging",
      isZoneRoot: true,
      folderId: null,
      directFileCount: 0,
      directBytes: 0,
      children: [],
    },
    quarantine: {
      id: "__zone__:quarantine",
      name: "QUARANTINE",
      label: "Quarantine",
      relPath: "",
      rootRole: "quarantine",
      isZoneRoot: true,
      folderId: null,
      directFileCount: 0,
      directBytes: 0,
      children: [],
    },
  };

  const buckets = { canonical: [], staging: [], quarantine: [] };
  for (const raw of folders || []) {
    if (!raw) continue;
    const id = String(raw.folderId || raw.id || "");
    if (!id) continue;
    const rootInfo = raw.scanRootId ? rootById.get(String(raw.scanRootId)) : null;
    const fallbackRole = String(raw.rootRole || (rootInfo && rootInfo.role) || "staging").toLowerCase();
    const role = resolveEffectiveRootRole(raw.relPath || "", fallbackRole);
    buckets[role].push({ raw, id, role });
  }

  const sortNodes = (list) =>
    list.sort((a, b) =>
      String(a.name || "").localeCompare(String(b.name || ""), undefined, {
        sensitivity: "base",
        numeric: true,
      })
    );

  const computeSums = (node, visiting) => {
    if (visiting.has(node.id)) {
      return {
        files: 0,
        bytes: 0,
        folders: 0,
      };
    }
    visiting.add(node.id);
    sortNodes(node.children);

    let sumFiles = Number(node.directFileCount || 0);
    let sumBytes = Number(node.directBytes || 0);
    let descFolders = 0;

    for (const child of node.children) {
      const sub = computeSums(child, visiting);
      sumFiles += sub.files;
      sumBytes += sub.bytes;
      descFolders += 1 + sub.folders;
    }

    // Legacy fallback if directBytes wasn't stored on a leaf folder document.
    if (
      !node.isZoneRoot &&
      node.children.length === 0 &&
      node.directBytes === null &&
      typeof node.legacyTotalBytes === "number"
    ) {
      sumBytes = node.legacyTotalBytes;
    }

    node.sumFileCount = sumFiles;
    node.sumBytes = sumBytes;
    node.childFolderCount = node.children.length;
    node.descendantFolderCount = descFolders;
    visiting.delete(node.id);
    return { files: sumFiles, bytes: sumBytes, folders: descFolders };
  };

  const zoneRoots = [];
  for (const role of ["canonical", "staging", "quarantine"]) {
    const entries = buckets[role];
    const zoneNode = groups[role];
    if (!entries.length) {
      // Always show LIBRARY / RAW zone headers when registered in scanRoots even if not yet scanned.
      if (
        role === "canonical" &&
        (roots || []).some((r) => String(r.role || "").toLowerCase() === "canonical")
      ) {
        zoneNode.sumFileCount = 0;
        zoneNode.sumBytes = 0;
        zoneNode.childFolderCount = 0;
        zoneNode.descendantFolderCount = 0;
        zoneRoots.push(zoneNode);
      }
      continue;
    }

    const nodeById = new Map();
    for (const { raw, id } of entries) {
      const relPath = String(raw.relPath || "");
      const isDriveRoot = relPath === "" && (!raw.parentId || raw.name === "root");
      const rawName = String(raw.name || "").trim();
      const displayName =
        rawName && rawName !== "root"
          ? rawName
          : relPath
          ? relPath.split("/").filter(Boolean).pop()
          : "(root)";
      nodeById.set(id, {
        id,
        folderId: id,
        name: displayName,
        relPath,
        parentId: raw.parentId ? String(raw.parentId) : "",
        scanRootId: raw.scanRootId || "",
        rootRole: role,
        isZoneRoot: false,
        isDriveRoot,
        directFileCount: Math.max(0, Number(raw.directFileCount) || 0),
        directBytes:
          raw.directBytes !== undefined && raw.directBytes !== null
            ? Math.max(0, Number(raw.directBytes) || 0)
            : null,
        legacyTotalBytes: Math.max(0, Number(raw.totalBytes) || 0),
        children: [],
      });
    }

    const topNodes = [];
    for (const node of nodeById.values()) {
      const parent = node.parentId ? nodeById.get(node.parentId) : null;
      if (parent && parent.id !== node.id) {
        parent.children.push(node);
      } else {
        topNodes.push(node);
      }
    }

    // Hoist synthetic Drive `root` folders first, then unwrap top-level zone wrapper
    // folders (`library`, `raw`, `_quarantine`) so expanding LIBRARY or RAW opens its
    // contents immediately without a redundant click.
    const zoneWrapperName =
      role === "canonical" ? "library" : role === "staging" ? "raw" : "_quarantine";
    const hoistIntoZone = (node) => {
      const isWrapper =
        node.isDriveRoot ||
        String(node.relPath || "").replace(/^\/+|\/+$/g, "").toLowerCase() === zoneWrapperName;
      if (!isWrapper) {
        zoneNode.children.push(node);
        return;
      }
      if (!zoneNode.folderId || !node.isDriveRoot) {
        zoneNode.folderId = node.folderId;
      }
      zoneNode.directFileCount += node.directFileCount;
      zoneNode.directBytes = (zoneNode.directBytes || 0) + (node.directBytes || 0);
      for (const child of node.children) {
        if (
          node.isDriveRoot &&
          String(child.relPath || "").replace(/^\/+|\/+$/g, "").toLowerCase() === zoneWrapperName
        ) {
          hoistIntoZone(child);
        } else {
          zoneNode.children.push(child);
        }
      }
    };
    for (const top of topNodes) {
      hoistIntoZone(top);
    }

    computeSums(zoneNode, new Set());
    zoneRoots.push(zoneNode);
  }

  return zoneRoots;
}

/**
 * Flatten only the currently visible nodes of a folder tree, expanding strictly
 * one layer at a time for IDs contained in `expandedIds`.
 */
export function flattenVisibleFolderTree(zoneRoots = [], expandedIds = new Set()) {
  const rows = [];
  const walk = (node, depth) => {
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const isExpanded = hasChildren && expandedIds.has(node.id);
    rows.push({ node, depth, hasChildren, isExpanded });
    if (isExpanded) {
      for (const child of node.children) {
        walk(child, depth + 1);
      }
    }
  };
  for (const root of zoneRoots || []) {
    walk(root, 0);
  }
  return rows;
}

// --- Event Curation, Standardized Folder Schema & README.md Frontmatter (ADR-0010) ---

export const VALID_VISIBILITIES = ["private", "shared", "public"];

export const EVENT_CANONICAL_SINGLE_RE = /^\d{4}-\d{2}-\d{2}_[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const EVENT_CANONICAL_RANGE_RE = /^\d{4}-\d{2}-\d{2}_to_\d{2}-\d{2}_[a-z0-9]+(?:-[a-z0-9]+)*$/;

const GERMAN_MAP = {
  ä: "ae",
  ö: "oe",
  ü: "ue",
  ß: "ss",
  Ä: "Ae",
  Ö: "Oe",
  Ü: "Ue",
};

function isValidMonthDay(mm, dd) {
  const m = Number(mm);
  const d = Number(dd);
  if (!Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const maxByMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= maxByMonth[m - 1];
}

function isValidEventFolderMonthDay(mm, dd) {
  if (String(mm) === "00" && String(dd) === "00") return true;
  return isValidMonthDay(mm, dd);
}

function pad2(val) {
  return String(val).padStart(2, "0");
}

function splitCamelTokens(text) {
  const placeholders = [];
  let s = String(text || "").replace(
    /(^|[^A-Za-z])(WhatsApp|iPhone|iPad|iCloud|YouTube|GitHub|MacBook|AirDrop|OneDrive|PowerPoint|WordPress|LinkedIn|JavaScript|TypeScript)(?=$|[^A-Za-z])/gi,
    (_, prefix, word) => {
      const idx = placeholders.length;
      placeholders.push(word);
      return `${prefix}__KEEPWORD${idx}__`;
    }
  );
  s = s
    .replace(/([a-z\u00C0-\u024F\u1E00-\u1EFF])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, (m, d, ch, offset, full) => {
      // Keep ordinals like 1st, 2nd, 3rd, 4th, 5E intact.
      const tail = full.slice(offset + 1);
      if (/^(?:st|nd|rd|th|[A-Z])(?:\b|[_ -]|$)/.test(tail)) return m;
      return `${d} ${ch}`;
    });
  return s.replace(/__KEEPWORD(\d+)__/g, (_, i) => placeholders[Number(i)]);
}

/**
 * Convert an event name segment into a lowercase ASCII kebab-case slug.
 * Transliterates German umlauts (ä→ae, ö→oe, ü→ue, ß→ss) and Vietnamese/Latin
 * diacritics (đ→d, NFD combining marks removed).
 */
export function slugifyEventSegment(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = splitCamelTokens(s);
  s = s.replace(/[äöüßÄÖÜ]/g, (ch) => GERMAN_MAP[ch] || ch);
  s = s.replace(/[đĐ]/g, "d");
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  s = s.toLowerCase();
  s = s.replace(/[^a-z0-9]+/g, "-");
  s = s.replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  return s;
}

/**
 * Turn a raw folder event segment into a readable title preserving Unicode diacritics.
 */
export function humanizeEventTitle(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/[_]+/g, " ");
  s = splitCamelTokens(s);
  s = s.replace(/\s*-\s*/g, (m, off, full) => {
    // Preserve compact hyphenated codes like "S-21" or "2014-15".
    const prev = full[off - 1] || "";
    const next = full[off + m.length] || "";
    if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next) && (prev.length === 1 && /\d/.test(next))) {
      return "-";
    }
    return " ";
  });
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

export function isCanonicalEventFolderName(name) {
  const s = String(name || "").trim();
  if (EVENT_CANONICAL_SINGLE_RE.test(s)) {
    return isValidEventFolderMonthDay(s.slice(5, 7), s.slice(8, 10));
  }
  if (EVENT_CANONICAL_RANGE_RE.test(s)) {
    return (
      isValidMonthDay(s.slice(5, 7), s.slice(8, 10)) &&
      isValidMonthDay(s.slice(14, 16), s.slice(17, 19))
    );
  }
  return false;
}

/**
 * Analyze a folder name inside `library/YYYY/` against the canonical schema
 * `YYYY-MM-DD_event-slug` or `YYYY-MM-DD_to_MM-DD_event-slug`.
 */
export function parseEventFolderName(folderName, yearStr = "") {
  const currentName = String(folderName || "").trim();
  const year = /^\d{4}$/.test(String(yearStr || "")) ? String(yearStr) : "";
  const yearPrefix = year ? `${year}-` : "";

  const base = {
    currentName,
    year,
    category: "manual", // canonical | easy_single | easy_range | month_only | special_yearwide | manual
    autoTransferable: false,
    needsRename: true,
    startMonth: "",
    startDay: "",
    endMonth: "",
    endDay: "",
    dateStart: "",
    dateEnd: "",
    rawTitlePart: currentName,
    suggestedSlug: slugifyEventSegment(currentName) || "event",
    suggestedTitle: humanizeEventTitle(currentName) || currentName,
    suggestedFolderName: currentName,
    eventId: year ? `${year}_${slugifyEventSegment(currentName) || "event"}` : slugifyEventSegment(currentName),
    note: "",
  };

  if (!currentName) return base;

  // 1. Already canonical single or range (YYYY-MM-DD_slug or YYYY-MM-DD_to_MM-DD_slug)
  let m;
  if (isCanonicalEventFolderName(currentName)) {
    if ((m = currentName.match(/^(\d{4})-(\d{2})-(\d{2})_to_(\d{2})-(\d{2})_(.+)$/))) {
      const [, fy, sm, sd, em, ed, slug] = m;
      return {
        ...base,
        category: "canonical",
        autoTransferable: false,
        needsRename: false,
        startMonth: sm,
        startDay: sd,
        endMonth: em,
        endDay: ed,
        dateStart: `${fy}-${sm}-${sd}`,
        dateEnd: `${fy}-${em}-${ed}`,
        rawTitlePart: slug,
        suggestedSlug: slug,
        suggestedTitle: humanizeEventTitle(slug),
        suggestedFolderName: currentName,
        eventId: currentName,
        note: "Matches canonical range format",
      };
    }
    m = currentName.match(/^(\d{4})-(\d{2})-(\d{2})_(.+)$/);
    const [, fy, sm, sd, slug] = m;
    const isGenericYearBucket = sm === "00" && sd === "00";
    return {
      ...base,
      category: "canonical",
      autoTransferable: false,
      needsRename: false,
      isGenericYearBucket,
      startMonth: sm,
      startDay: sd,
      endMonth: sm,
      endDay: sd,
      dateStart: `${fy}-${sm}-${sd}`,
      dateEnd: `${fy}-${sm}-${sd}`,
      rawTitlePart: slug,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(slug),
      suggestedFolderName: currentName,
      eventId: currentName,
      note: isGenericYearBucket
        ? "Matches canonical generic year-bucket format (YYYY-00-00)"
        : "Matches canonical format",
    };
  }

  // 1b. Non-canonical YYYY-MM-DD_to_MM-DD_... or YYYY-MM-DD_... (including YYYY-00-00_) slug cleanup
  if ((m = currentName.match(/^(\d{4})-(\d{2})-(\d{2})[_ -]+to[_ -]+(\d{2})-(\d{2})[_ -]+(.+)$/i)) &&
      isValidMonthDay(m[2], m[3]) && isValidMonthDay(m[4], m[5])) {
    const [, fy, sm, sd, em, ed, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${fy}-${sm}-${sd}_to_${em}-${ed}_${slug}`;
    return {
      ...base,
      category: "easy_range",
      autoTransferable: true,
      needsRename: currentName !== suggested,
      startMonth: sm,
      startDay: sd,
      endMonth: em,
      endDay: ed,
      dateStart: `${fy}-${sm}-${sd}`,
      dateEnd: `${fy}-${em}-${ed}`,
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Normalize slug to lowercase kebab-case",
    };
  }

  if ((m = currentName.match(/^(\d{4})-(\d{2})-(\d{2})[_ -]+(.+)$/)) && isValidEventFolderMonthDay(m[2], m[3])) {
    const [, fy, sm, sd, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${fy}-${sm}-${sd}_${slug}`;
    return {
      ...base,
      category: "easy_single",
      autoTransferable: true,
      needsRename: currentName !== suggested,
      isGenericYearBucket: sm === "00" && sd === "00",
      startMonth: sm,
      startDay: sd,
      endMonth: sm,
      endDay: sd,
      dateStart: `${fy}-${sm}-${sd}`,
      dateEnd: `${fy}-${sm}-${sd}`,
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: sm === "00" && sd === "00"
        ? "Normalize generic year-bucket slug to kebab-case"
        : "Normalize slug to lowercase kebab-case",
    };
  }

  // 2. Legacy MM-DD_to_MM-DD_... or MM-DD_... (add YYYY- prefix & normalize slug)
  if ((m = currentName.match(/^(\d{2})-(\d{2})[_ -]+to[_ -]+(\d{2})-(\d{2})[_ -]+(.+)$/i)) &&
      isValidMonthDay(m[1], m[2]) && isValidMonthDay(m[3], m[4])) {
    const [, sm, sd, em, ed, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-${sd}_to_${em}-${ed}_${slug}`;
    return {
      ...base,
      category: "easy_range",
      autoTransferable: Boolean(year),
      needsRename: currentName !== suggested,
      startMonth: sm,
      startDay: sd,
      endMonth: em,
      endDay: ed,
      dateStart: year ? `${year}-${sm}-${sd}` : "",
      dateEnd: year ? `${year}-${em}-${ed}` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Prepend YYYY- and normalize slug to kebab-case",
    };
  }

  if ((m = currentName.match(/^(\d{2})-(\d{2})[_ -]+(.+)$/)) && isValidMonthDay(m[1], m[2])) {
    const [, sm, sd, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-${sd}_${slug}`;
    return {
      ...base,
      category: "easy_single",
      autoTransferable: Boolean(year),
      needsRename: currentName !== suggested,
      startMonth: sm,
      startDay: sd,
      endMonth: sm,
      endDay: sd,
      dateStart: year ? `${year}-${sm}-${sd}` : "",
      dateEnd: year ? `${year}-${sm}-${sd}` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Prepend YYYY- and normalize slug to kebab-case",
    };
  }

  // 3. MMDD_Title_MMDD (trailing end month+day, e.g. 0228_afrika_0416)
  if ((m = currentName.match(/^(\d{2})(\d{2})[_ -]+(.+?)[_ ](\d{2})(\d{2})$/)) &&
      isValidMonthDay(m[1], m[2]) && isValidMonthDay(m[4], m[5])) {
    const [, sm, sd, rest, em, ed] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-${sd}_to_${em}-${ed}_${slug}`;
    return {
      ...base,
      category: "easy_range",
      autoTransferable: Boolean(year),
      needsRename: true,
      startMonth: sm,
      startDay: sd,
      endMonth: em,
      endDay: ed,
      dateStart: year ? `${year}-${sm}-${sd}` : "",
      dateEnd: year ? `${year}-${em}-${ed}` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Trailing MMDD interpreted as end date",
    };
  }

  // 4. MMDD-MMDD_Title (explicit range prefix)
  if ((m = currentName.match(/^(\d{2})(\d{2})-(\d{2})(\d{2})[_ -]+(.+)$/)) &&
      isValidMonthDay(m[1], m[2]) && isValidMonthDay(m[3], m[4])) {
    const [, sm, sd, em, ed, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-${sd}_to_${em}-${ed}_${slug}`;
    return {
      ...base,
      category: "easy_range",
      autoTransferable: Boolean(year),
      needsRename: true,
      startMonth: sm,
      startDay: sd,
      endMonth: em,
      endDay: ed,
      dateStart: year ? `${year}-${sm}-${sd}` : "",
      dateEnd: year ? `${year}-${em}-${ed}` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Range prefix converted to YYYY-MM-DD_to_MM-DD",
    };
  }

  // 5. MMDD_Title_DD (trailing end day within same month, excluding hyphenated codes like S-21 / 2014-15)
  if ((m = currentName.match(/^(\d{2})(\d{2})[_ -]+(.+?)[_ ](\d{2})$/)) &&
      isValidMonthDay(m[1], m[2]) &&
      Number(m[4]) > Number(m[2]) &&
      isValidMonthDay(m[1], m[4])) {
    const [, sm, sd, rest, ed] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-${sd}_to_${sm}-${ed}_${slug}`;
    return {
      ...base,
      category: "easy_range",
      autoTransferable: Boolean(year),
      needsRename: true,
      startMonth: sm,
      startDay: sd,
      endMonth: sm,
      endDay: ed,
      dateStart: year ? `${year}-${sm}-${sd}` : "",
      dateEnd: year ? `${year}-${sm}-${ed}` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Trailing _DD interpreted as same-month end day",
    };
  }

  // 6. Special year-wide placeholder prefixes used for sorting (1232_, 1233_, 1234_)
  if ((m = currentName.match(/^(123[2-9])[_ -]+(.+)$/))) {
    const [, code, rest] = m;
    const slug = slugifyEventSegment(rest) || "misc";
    const suggested = `${yearPrefix}00-00_${slug}`;
    return {
      ...base,
      category: "special_yearwide",
      autoTransferable: false,
      needsRename: true,
      isGenericYearBucket: true,
      startMonth: "00",
      startDay: "00",
      endMonth: "00",
      endDay: "00",
      dateStart: year ? `${year}-00-00` : "",
      dateEnd: year ? `${year}-00-00` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: `Year-wide bucket (${code}_ prefix) — suggest ${suggested} at beginning of year`,
    };
  }

  // 7. Standard legacy single-day: MMDD_EventSlug / MMDD Event Slug
  if ((m = currentName.match(/^(\d{2})(\d{2})[_ -]+(.+)$/)) && isValidMonthDay(m[1], m[2])) {
    const [, sm, sd, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-${sd}_${slug}`;
    return {
      ...base,
      category: "easy_single",
      autoTransferable: Boolean(year),
      needsRename: true,
      startMonth: sm,
      startDay: sd,
      endMonth: sm,
      endDay: sd,
      dateStart: year ? `${year}-${sm}-${sd}` : "",
      dateEnd: year ? `${year}-${sm}-${sd}` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "MMDD prefix converted to YYYY-MM-DD_event-slug",
    };
  }

  // 8. Month-only prefix: MM_event
  if ((m = currentName.match(/^(\d{2})[_ -]+(.+)$/)) && Number(m[1]) >= 1 && Number(m[1]) <= 12) {
    const [, sm, rest] = m;
    const slug = slugifyEventSegment(rest) || "event";
    const suggested = `${yearPrefix}${sm}-01_${slug}`;
    return {
      ...base,
      category: "month_only",
      autoTransferable: false,
      needsRename: true,
      startMonth: sm,
      startDay: "01",
      endMonth: sm,
      endDay: "01",
      dateStart: year ? `${year}-${sm}-01` : "",
      dateEnd: year ? `${year}-${sm}-01` : "",
      rawTitlePart: rest,
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: "Month-only folder — confirm exact day (or date range)",
    };
  }

  // 9. Embedded ISO date prefix: _2006-08-01
  if ((m = currentName.match(/^_?(\d{4})-(\d{2})-(\d{2})(?:[_ -]+(.*))?$/)) &&
      isValidMonthDay(m[2], m[3])) {
    const [, iy, sm, sd, rest] = m;
    const slug = slugifyEventSegment(rest || "event") || "event";
    const suggested = `${iy}-${sm}-${sd}_${slug}`;
    return {
      ...base,
      category: "manual",
      autoTransferable: false,
      needsRename: true,
      startMonth: sm,
      startDay: sd,
      endMonth: sm,
      endDay: sd,
      dateStart: `${iy}-${sm}-${sd}`,
      dateEnd: `${iy}-${sm}-${sd}`,
      rawTitlePart: rest || "",
      suggestedSlug: slug,
      suggestedTitle: humanizeEventTitle(rest || `Event ${iy}-${sm}-${sd}`),
      suggestedFolderName: suggested,
      eventId: suggested,
      note: iy && year && iy !== year ? `Embedded year ${iy} differs from parent ${year}` : "Embedded ISO date — confirm event slug",
    };
  }

  return {
    ...base,
    category: "manual",
    autoTransferable: false,
    needsRename: true,
    note: "No recognizable date prefix — set date and slug manually",
  };
}

function yamlQuote(val) {
  const s = String(val ?? "");
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function yamlStringArray(list) {
  const arr = parseTagList(list);
  if (!arr.length) return "[]";
  return `[${arr.map((x) => yamlQuote(x)).join(", ")}]`;
}

/**
 * Format an event README.md file with standardized YAML frontmatter.
 */
export function formatEventReadme(meta = {}, body = "") {
  const visibility = VALID_VISIBILITIES.includes(String(meta.visibility || "").toLowerCase())
    ? String(meta.visibility).toLowerCase()
    : "private";
  const title = String(meta.title || "").trim();
  const id = String(meta.id || "").trim();
  const dateStart = String(meta.date_start || "").trim();
  const dateEnd = String(meta.date_end || dateStart || "").trim();
  const location = String(meta.location || "").trim();
  const geo = String(meta.geo || "").trim();
  const cover = String(meta.cover || "").trim();

  const lines = [
    "---",
    `id: ${id}`,
    `title: ${yamlQuote(title)}`,
    `date_start: ${dateStart}`,
    `date_end: ${dateEnd}`,
    `location: ${yamlQuote(location)}`,
    ...(geo ? [`geo: ${yamlQuote(geo)}`] : []),
    `people: ${yamlStringArray(meta.people)}`,
    `tags: ${yamlStringArray(meta.tags)}`,
    `cover: ${yamlQuote(cover)}`,
    `visibility: ${visibility}`,
    "---",
  ];

  const cleanBody = String(body || "").trim();
  if (cleanBody) {
    lines.push("", cleanBody);
  } else {
    lines.push("", `# ${title || id || "Event"}`, "");
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

function parseYamlScalar(raw) {
  const s = String(raw || "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : inner;
  }
  return s;
}

function parseYamlArray(raw) {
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
  return parseTagList(s);
}

/**
 * Parse a README.md with YAML frontmatter back into structured event metadata + body.
 */
export function parseEventReadme(markdown) {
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
      result[key] = parseYamlArray(val);
    } else if (key === "visibility") {
      const v = parseYamlScalar(val).toLowerCase();
      result.visibility = VALID_VISIBILITIES.includes(v) ? v : "private";
    } else if (key in result) {
      result[key] = parseYamlScalar(val);
    }
  }
  return result;
}

/**
 * Build a blank template README.md matching the ADR-0010 schema.
 */
export function buildBlankReadmeTemplate() {
  return formatEventReadme(
    {
      id: "YYYY-MM-DD_event-slug",
      title: "Event Title",
      date_start: "YYYY-MM-DD",
      date_end: "YYYY-MM-DD",
      location: "",
      people: [],
      tags: [],
      cover: "",
      visibility: "private",
    },
    "# Event Title\n\nShort summary of the event, highlights, or context."
  );
}

/**
 * Analyze all folders inside `library/` and merge optional Firestore `events/` drafts.
 */
export function classifyLibraryEventFolders(folders = [], eventDraftsByFolderId = {}) {
  const libFolders = [];
  for (const raw of folders || []) {
    if (!raw) continue;
    const rp = String(raw.relPath || "").replace(/^\/+|\/+$/g, "");
    const low = rp.toLowerCase();
    if (low === "library" || low.startsWith("library/")) {
      libFolders.push({ ...raw, id: String(raw.folderId || raw.id || ""), relPath: rp });
    }
  }

  const yearsMap = new Map();
  const nonYearTop = [];
  const events = [];
  const nested = [];

  for (const f of libFolders) {
    const parts = f.relPath.split("/");
    if (parts.length === 2) {
      const name = parts[1];
      const files = Number(f.totalFileCount ?? f.directFileCount ?? 0);
      if (/^\d{4}$/.test(name)) {
        yearsMap.set(name, {
          year: name,
          folderId: f.id,
          relPath: f.relPath,
          totalFiles: files,
          eventCount: 0,
          canonicalCount: 0,
          easySingleCount: 0,
          easyRangeCount: 0,
          monthOnlyCount: 0,
          specialYearwideCount: 0,
          manualCount: 0,
          readmeReadyCount: 0,
          readmeDraftCount: 0,
          readmeMissingCount: 0,
        });
      } else {
        nonYearTop.push({
          folderId: f.id,
          name,
          relPath: f.relPath,
          totalFiles: files,
        });
      }
    }
  }

  for (const f of libFolders) {
    const parts = f.relPath.split("/");
    if (parts.length === 3 && /^\d{4}$/.test(parts[1])) {
      const year = parts[1];
      const folderName = parts[2];
      const parsed = parseEventFolderName(folderName, year);
      const draft = eventDraftsByFolderId[f.id] || null;
      const totalFiles = Number(f.totalFileCount ?? f.directFileCount ?? 0);
      const directFiles = Number(f.directFileCount ?? 0);
      const totalBytes = Number(f.totalBytes ?? f.directBytes ?? 0);
      const hasReadmeOnDrive = Boolean(f.hasReadme || (draft && draft.driveReadmeFileId));
      const hasDraft = Boolean(draft);
      const readmeStatus = hasReadmeOnDrive ? "ready" : hasDraft ? "draft" : "missing";

      const targetName =
        draft && draft.targetFolderName ? String(draft.targetFolderName).trim() : parsed.suggestedFolderName;
      const targetIsCanonical = isCanonicalEventFolderName(targetName);
      const visibility =
        draft && VALID_VISIBILITIES.includes(String(draft.visibility || "").toLowerCase())
          ? String(draft.visibility).toLowerCase()
          : "private";

      const dateStart = (draft && draft.date_start) || parsed.dateStart;
      const dateEnd = (draft && draft.date_end) || parsed.dateEnd || dateStart;
      const location = (draft && draft.location) || "";
      const geo = (draft && draft.geo) || "";
      const people = draft && Array.isArray(draft.people) ? draft.people : [];
      const tags = draft && Array.isArray(draft.tags) ? draft.tags : [];
      const durationDays = computeEventDurationDays(dateStart, dateEnd);
      const isYearCollection = Boolean(
        parsed.isGenericYearBucket ||
          parsed.category === "special_yearwide" ||
          (typeof dateStart === "string" && dateStart.endsWith("-00-00")) ||
          /^\d{4}-00-00_/.test(targetName) ||
          /^\d{4}-00-00_/.test(folderName)
      );
      const isMultiDay =
        !isYearCollection &&
        Boolean(
          parsed.category === "easy_range" ||
            (dateStart && dateEnd && /^\d{4}-\d{2}-\d{2}$/.test(dateStart) && /^\d{4}-\d{2}-\d{2}$/.test(dateEnd) && dateEnd > dateStart) ||
            (durationDays && durationDays > 1)
        );
      const eventKind = isYearCollection ? "year_collection" : isMultiDay ? "multi_day" : "single_day";

      const entry = {
        folderId: f.id,
        parentId: f.parentId || "",
        relPath: f.relPath,
        year,
        currentName: folderName,
        totalFiles,
        directFiles,
        totalBytes,
        parsed,
        draft,
        readmeStatus,
        targetFolderName: targetName,
        targetIsCanonical,
        title: (draft && draft.title) || parsed.suggestedTitle,
        eventId: (draft && draft.eventId) || parsed.eventId,
        dateStart,
        dateEnd,
        durationDays,
        eventKind,
        isYearCollection,
        location,
        geo,
        hasGeo: Boolean(geo.trim() || location.trim()),
        people,
        hasPeople: people.length > 0,
        tags,
        cover: (draft && draft.cover) || "",
        visibility,
        body: (draft && draft.body) || "",
      };
      events.push(entry);

      const yr = yearsMap.get(year) || {
        year,
        folderId: f.parentId || "",
        relPath: `library/${year}`,
        totalFiles: 0,
        totalFolderCount: 0,
        eventCount: 0,
        singleDayCount: 0,
        multiDayCount: 0,
        yearCollectionCount: 0,
        canonicalCount: 0,
        easySingleCount: 0,
        easyRangeCount: 0,
        monthOnlyCount: 0,
        specialYearwideCount: 0,
        manualCount: 0,
        readmeReadyCount: 0,
        readmeDraftCount: 0,
        readmeMissingCount: 0,
      };
      yr.totalFolderCount = (yr.totalFolderCount || 0) + 1;
      if (eventKind === "year_collection") {
        yr.yearCollectionCount = (yr.yearCollectionCount || 0) + 1;
      } else {
        yr.eventCount += 1;
        if (eventKind === "multi_day") yr.multiDayCount = (yr.multiDayCount || 0) + 1;
        else yr.singleDayCount = (yr.singleDayCount || 0) + 1;
      }
      if (parsed.category === "canonical") yr.canonicalCount += 1;
      else if (parsed.category === "easy_single") yr.easySingleCount += 1;
      else if (parsed.category === "easy_range") yr.easyRangeCount += 1;
      else if (parsed.category === "month_only") yr.monthOnlyCount += 1;
      else if (parsed.category === "special_yearwide") yr.specialYearwideCount += 1;
      else yr.manualCount += 1;

      if (readmeStatus === "ready") yr.readmeReadyCount += 1;
      else if (readmeStatus === "draft") yr.readmeDraftCount += 1;
      else yr.readmeMissingCount += 1;
      yearsMap.set(year, yr);
    } else if (parts.length >= 4) {
      nested.push({
        folderId: f.id,
        parentId: f.parentId || "",
        relPath: f.relPath,
        year: /^\d{4}$/.test(parts[1]) ? parts[1] : parts[1],
        name: parts[parts.length - 1],
        depth: parts.length - 1,
        totalFiles: Number(f.totalFileCount ?? f.directFileCount ?? 0),
        directFileCount: Number(f.directFileCount ?? 0),
        hasReadme: Boolean(f.hasReadme),
        readmeFileId: f.readmeFileId || null,
      });
    }
  }

  events.sort((a, b) => {
    if (a.year !== b.year) return b.year.localeCompare(a.year);
    return a.currentName.localeCompare(b.currentName, undefined, { numeric: true, sensitivity: "base" });
  });
  nested.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: "base" }));
  nonYearTop.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

  const years = Array.from(yearsMap.values()).sort((a, b) => a.year.localeCompare(b.year));
  const realEvents = events.filter((e) => !e.isYearCollection);
  const singleDayEventCount = realEvents.filter((e) => e.eventKind === "single_day").length;
  const multiDayEventCount = realEvents.filter((e) => e.eventKind === "multi_day").length;
  const yearCollectionCount = events.filter((e) => e.isYearCollection).length;
  const summary = {
    totalYears: years.length,
    nonEmptyYears: years.filter((y) => y.totalFiles > 0 || y.eventCount > 0 || y.yearCollectionCount > 0).length,
    emptyYears: years.filter((y) => y.totalFiles === 0 && y.eventCount === 0 && (y.yearCollectionCount || 0) === 0).map((y) => y.year),
    nonYearTopCount: nonYearTop.length,
    totalFolders: events.length,
    totalEvents: realEvents.length,
    singleDayEventCount,
    multiDayEventCount,
    yearCollectionCount,
    nestedSubfolderCount: nested.length,
    canonicalCount: events.filter((e) => e.parsed.category === "canonical").length,
    autoTransferableCount: events.filter((e) => e.parsed.autoTransferable).length,
    easySingleCount: events.filter((e) => e.parsed.category === "easy_single").length,
    easyRangeCount: events.filter((e) => e.parsed.category === "easy_range").length,
    monthOnlyCount: events.filter((e) => e.parsed.category === "month_only").length,
    specialYearwideCount: events.filter((e) => e.parsed.category === "special_yearwide").length,
    manualCount: events.filter((e) => e.parsed.category === "manual").length,
    needsRenameCount: events.filter((e) => e.parsed.needsRename).length,
    readmeReadyCount: events.filter((e) => e.readmeStatus === "ready").length,
    readmeDraftCount: events.filter((e) => e.readmeStatus === "draft").length,
    readmeMissingCount: events.filter((e) => e.readmeStatus === "missing").length,
    geotaggedCount: events.filter((e) => e.hasGeo).length,
    missingGeoCount: events.filter((e) => !e.hasGeo).length,
    withPeopleCount: events.filter((e) => e.hasPeople).length,
    missingPeopleCount: events.filter((e) => !e.hasPeople).length,
    maxDurationDays: events.reduce((m, e) => Math.max(m, Number(e.durationDays || 0)), 0),
    maxFiles: events.reduce((m, e) => Math.max(m, Number(e.totalFiles || 0)), 0),
    maxPeople: events.reduce((m, e) => Math.max(m, Array.isArray(e.people) ? e.people.length : 0), 0),
  };
  summary.needsManualReviewCount =
    summary.monthOnlyCount + summary.specialYearwideCount + summary.manualCount;

  return { summary, years, nonYearTop, events, nested };
}

/**
 * Build the portable `data/catalog.json` snapshot representing the curated event tree.
 */
export function buildEventCatalogJson(eventEntries = [], { now = new Date().toISOString() } = {}) {
  const byVisibility = { public: 0, shared: 0, private: 0 };
  const byStatus = { canonical: 0, auto_transferable: 0, manual_review: 0 };
  const byReadme = { ready: 0, draft: 0, missing: 0 };

  const events = (eventEntries || []).map((e) => {
    const vis = VALID_VISIBILITIES.includes(e.visibility) ? e.visibility : "private";
    byVisibility[vis] += 1;
    if (e.parsed?.category === "canonical") byStatus.canonical += 1;
    else if (e.parsed?.autoTransferable) byStatus.auto_transferable += 1;
    else byStatus.manual_review += 1;
    byReadme[e.readmeStatus || "missing"] = (byReadme[e.readmeStatus || "missing"] || 0) + 1;

    return {
      id: e.eventId,
      folderId: e.folderId,
      year: e.year,
      currentPath: e.relPath,
      targetPath: `library/${e.year}/${e.targetFolderName}`,
      folderStatus: e.parsed?.category || "manual",
      readmeStatus: e.readmeStatus || "missing",
      fileCount: Number(e.totalFiles || 0),
      totalBytes: Number(e.totalBytes || 0),
      title: e.title || "",
      date_start: e.dateStart || "",
      date_end: e.dateEnd || "",
      durationDays: e.durationDays || null,
      location: e.location || "",
      ...(e.geo ? { geo: e.geo } : {}),
      people: Array.isArray(e.people) ? e.people : [],
      tags: Array.isArray(e.tags) ? e.tags : [],
      cover: e.cover || "",
      visibility: vis,
    };
  });

  const geotaggedCount = (eventEntries || []).filter((e) => e.hasGeo || e.geo || e.location).length;
  const withPeopleCount = (eventEntries || []).filter((e) => Array.isArray(e.people) && e.people.length > 0).length;

  return {
    schema: "photo-gc-event-catalog-v1",
    generatedAt: now,
    appVersion: APP_VERSION,
    summary: {
      totalEvents: events.length,
      geotaggedCount,
      missingGeoCount: events.length - geotaggedCount,
      withPeopleCount,
      missingPeopleCount: events.length - withPeopleCount,
      byFolderStatus: byStatus,
      byReadmeStatus: byReadme,
      byVisibility,
    },
    events,
  };
}

/**
 * Inclusive duration in days between two ISO YYYY-MM-DD dates.
 */
export function computeEventDurationDays(dateStart, dateEnd) {
  const s = String(dateStart || "").trim();
  const e = String(dateEnd || dateStart || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) return null;
  const t0 = Date.parse(`${s}T00:00:00Z`);
  const t1 = Date.parse(`${e}T00:00:00Z`);
  if (Number.isNaN(t0) || Number.isNaN(t1) || t1 < t0) return null;
  return Math.round((t1 - t0) / 86400000) + 1;
}

/**
 * Sort curated event entries for Stats leaderboards & Insights tables.
 */
export function sortEventsForLeaderboard(events = [], sortBy = "files") {
  const list = (events || []).slice();
  list.sort((a, b) => {
    if (sortBy === "people") {
      const d = (b.people?.length || 0) - (a.people?.length || 0);
      if (d !== 0) return d;
    } else if (sortBy === "duration") {
      const d = Number(b.durationDays || 0) - Number(a.durationDays || 0);
      if (d !== 0) return d;
    } else if (sortBy === "bytes") {
      const d = Number(b.totalBytes || 0) - Number(a.totalBytes || 0);
      if (d !== 0) return d;
    } else if (sortBy === "newest") {
      const d = String(b.dateStart || b.year || "").localeCompare(String(a.dateStart || a.year || ""));
      if (d !== 0) return d;
    } else if (sortBy === "oldest") {
      const d = String(a.dateStart || a.year || "9999").localeCompare(String(b.dateStart || b.year || "9999"));
      if (d !== 0) return d;
    }
    const f = Number(b.totalFiles || 0) - Number(a.totalFiles || 0);
    if (f !== 0) return f;
    return String(a.relPath || "").localeCompare(String(b.relPath || ""));
  });
  return list;
}

/**
 * Find events matching today's MM-DD across any year (for "On This Day" landing strip).
 */
export function findOnThisDayEvents(events = [], dateObj = new Date()) {
  const mm = String(dateObj.getMonth() + 1).padStart(2, "0");
  const dd = String(dateObj.getDate()).padStart(2, "0");
  const target = `${mm}-${dd}`;
  return (events || [])
    .filter((e) => {
      const s = String(e.dateStart || "");
      const end = String(e.dateEnd || s);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
      const smd = s.slice(5, 10);
      const emd = /^\d{4}-\d{2}-\d{2}$/.test(end) ? end.slice(5, 10) : smd;
      return smd === target || (smd <= target && target <= emd);
    })
    .sort((a, b) => String(b.year || "").localeCompare(String(a.year || "")));
}

/**
 * Parse `"lat, lng"` string into validated coordinates.
 */
export function parseGeoCoords(raw) {
  const s = String(raw || "").trim();
  if (!s) return { valid: true, empty: true, lat: null, lng: null };
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) {
    return { valid: false, empty: false, error: "Expected 'lat, lng' (e.g. 10.7769, 106.7009)" };
  }
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { valid: false, empty: false, error: "Latitude must be between -90 and 90" };
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { valid: false, empty: false, error: "Longitude must be between -180 and 180" };
  }
  return { valid: true, empty: false, lat, lng };
}

/**
 * Build canonical event folder name from ISO dates + existing slug/title.
 */
export function buildEventFolderNameFromDates(dateStart, dateEnd, slugOrName) {
  const ds = String(dateStart || "").trim();
  const de = String(dateEnd || ds).trim();
  const rawTail = String(slugOrName || "")
    .replace(/^\d{4}-\d{2}-\d{2}_(?:to_\d{2}-\d{2}_)?/, "")
    .replace(/^\d{2}-\d{2}_(?:to_\d{2}-\d{2}_)?/, "")
    .replace(/^\d{4}[_ -]+/, "");
  const slug = slugifyEventSegment(rawTail || slugOrName || "event") || "event";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return slug;
  if (ds.endsWith("-00-00")) {
    return `${ds}_${slug}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(de) && !de.endsWith("-00-00") && de > ds) {
    if (de.slice(0, 4) === ds.slice(0, 4)) {
      return `${ds}_to_${de.slice(5, 10)}_${slug}`;
    }
    return `${ds}_to_${de}_${slug}`;
  }
  return `${ds}_${slug}`;
}

/**
 * Validate event frontmatter & folder name consistency (ADR-0010).
 */
export function validateEventFrontmatter(meta = {}, targetFolderName = "", parentYear = "") {
  const folder = String(targetFolderName || "").trim();
  const id = String(meta.id || "").trim();
  const title = String(meta.title || "").trim();
  const ds = String(meta.date_start || "").trim();
  const de = String(meta.date_end || "").trim();
  const vis = String(meta.visibility || "").trim().toLowerCase();
  const issues = [];
  const byField = {};

  const push = (field, level, message) => {
    const it = { field, level, message };
    issues.push(it);
    if (!byField[field] || level === "err") byField[field] = it;
  };

  if (!folder) {
    push("folder", "err", "Folder name is required");
  } else if (/[\\/\x00-\x1F\x7F]/.test(folder) || folder === "." || folder === "..") {
    push("folder", "err", "Invalid characters in folder name");
  } else if (!isCanonicalEventFolderName(folder)) {
    push("folder", "warn", "Use YYYY-MM-DD_slug, YYYY-00-00_slug, or YYYY-MM-DD_to_MM-DD_slug");
  } else if (parentYear && /^\d{4}$/.test(parentYear) && !folder.startsWith(`${parentYear}-`)) {
    push("folder", "warn", `Year prefix differs from parent folder (${parentYear})`);
  }

  if (!id) {
    push("id", "err", "Frontmatter id is required");
  } else if (folder && isCanonicalEventFolderName(folder) && id !== folder) {
    push("id", "warn", "Frontmatter id differs from folder name");
  }

  if (!title) {
    push("title", "err", "Title is required");
  }

  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  const dsValid = isoRe.test(ds) && isValidEventFolderMonthDay(ds.slice(5, 7), ds.slice(8, 10));
  if (!ds) {
    push("date_start", "err", "date_start is required");
  } else if (!dsValid) {
    push("date_start", "err", "Use YYYY-MM-DD (or YYYY-00-00 for generic year bucket)");
  }

  if (de) {
    const deValid = isoRe.test(de) && isValidEventFolderMonthDay(de.slice(5, 7), de.slice(8, 10));
    if (!deValid) {
      push("date_end", "err", "Use YYYY-MM-DD (or YYYY-00-00 for generic year bucket)");
    } else if (dsValid && de < ds) {
      push("date_end", "err", "date_end cannot be before date_start");
    }
  }

  if (dsValid && folder && isCanonicalEventFolderName(folder)) {
    const folderStart = folder.slice(0, 10);
    if (folderStart !== ds) {
      push("date_start", "warn", `Differs from folder date (${folderStart})`);
    }
  }

  const geoCheck = parseGeoCoords(meta.geo);
  if (!geoCheck.valid) {
    push("geo", "err", geoCheck.error);
  }

  if (!VALID_VISIBILITIES.includes(vis)) {
    push("visibility", "err", "Must be private, shared, or public");
  }

  const errCount = issues.filter((i) => i.level === "err").length;
  const warnCount = issues.filter((i) => i.level === "warn").length;
  return {
    valid: errCount === 0,
    clean: errCount === 0 && warnCount === 0,
    errCount,
    warnCount,
    issues,
    byField,
  };
}

/**
 * Great-circle Haversine distance in kilometers between two {lat, lng} points.
 */
export function haversineDistanceKm(a, b) {
  if (!a || !b) return 0;
  const lat1 = Number(a.lat);
  const lng1 = Number(a.lng);
  const lat2 = Number(b.lat);
  const lng2 = Number(b.lng);
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return 0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(Math.max(0, 1 - s)));
}

export function formatDistance(km) {
  const n = Number(km);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 0.01) return "0 m";
  if (n < 1) return `${Math.round(n * 1000)} m`;
  if (n < 10) return `${n.toFixed(1)} km`;
  return `${Math.round(n)} km`;
}

/**
 * Compute centroid, maximum pairwise spread, and distance from anchor point for geotagged points.
 */
export function summarizeGeotaggedPoints(points = [], anchor = null) {
  const valid = (points || []).filter(
    (p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng))
  );
  if (!valid.length) {
    return { count: 0, centroid: null, maxSpreadKm: 0, pointsWithDistance: [] };
  }
  const latSum = valid.reduce((s, p) => s + Number(p.lat), 0);
  const lngSum = valid.reduce((s, p) => s + Number(p.lng), 0);
  const centroid = {
    lat: Number((latSum / valid.length).toFixed(5)),
    lng: Number((lngSum / valid.length).toFixed(5)),
  };
  let maxSpreadKm = 0;
  for (let i = 0; i < valid.length; i++) {
    for (let j = i + 1; j < valid.length; j++) {
      const d = haversineDistanceKm(valid[i], valid[j]);
      if (d > maxSpreadKm) maxSpreadKm = d;
    }
  }
  const ref = anchor && Number.isFinite(Number(anchor.lat)) && Number.isFinite(Number(anchor.lng))
    ? anchor
    : centroid;
  const pointsWithDistance = valid.map((p) => ({
    ...p,
    distanceKm: haversineDistanceKm(p, ref),
  }));
  return { count: valid.length, centroid, maxSpreadKm, pointsWithDistance };
}

/**
 * Keep the Markdown `# Heading` below README frontmatter synchronized with the event title.
 */
export function syncMarkdownHeadingTitle(body, newTitle) {
  const title = String(newTitle || "").trim();
  const text = String(body || "").replace(/\r\n/g, "\n").trim();
  if (!title) return text;
  if (!text) return `# ${title}`;
  if (/^#\s+.*$/m.test(text) && text.startsWith("# ")) {
    return text.replace(/^#\s+.*$/m, `# ${title}`);
  }
  return `# ${title}\n\n${text}`;
}

// --- Multi-day Event Subfolder Schema Checker (YYYY-MM-DD_event-slug) ---

/**
 * Parse a nested subfolder inside `library/YYYY/<event>/` and check consistency
 * against `YYYY-MM-DD_event-slug` (e.g. fixing `DD_event-slug` or `MM-DD_event-slug`).
 */
export function parseEventSubfolderName(subfolderName, parentEventName = "", parentYear = "") {
  const currentName = String(subfolderName || "").trim();
  const parentParsed = parentEventName ? parseEventFolderName(parentEventName, parentYear) : null;
  const year =
    /^\d{4}$/.test(String(parentYear || ""))
      ? String(parentYear)
      : parentParsed?.dateStart?.slice(0, 4) || "";

  const base = {
    currentName,
    year,
    parentEventName,
    category: "manual", // canonical | fixable | manual
    autoTransferable: false,
    needsRename: true,
    suggestedFolderName: currentName,
    suggestedTitle: humanizeEventTitle(currentName) || currentName,
    note: "",
  };

  if (!currentName) return base;

  // 1. Already canonical YYYY-MM-DD_event-slug (or range / YYYY-00-00_)
  if (isCanonicalEventFolderName(currentName)) {
    return {
      ...base,
      category: "canonical",
      needsRename: false,
      suggestedFolderName: currentName,
      note: "Matches YYYY-MM-DD_event-slug schema",
    };
  }

  // 2. YYYY-MM-DD_... slug cleanup
  let m;
  if ((m = currentName.match(/^(\d{4})-(\d{2})-(\d{2})[_ -]+(.+)$/)) && isValidEventFolderMonthDay(m[2], m[3])) {
    const slug = slugifyEventSegment(m[4]) || "day";
    const suggested = `${m[1]}-${m[2]}-${m[3]}_${slug}`;
    return {
      ...base,
      category: "fixable",
      autoTransferable: true,
      needsRename: currentName !== suggested,
      suggestedFolderName: suggested,
      suggestedTitle: humanizeEventTitle(m[4]),
      note: "Normalize subfolder slug to kebab-case",
    };
  }

  // 2b. 8-digit YYYYMMDD_Title -> YYYY-MM-DD_slug (e.g. 20040104_EvgeniOnegin)
  if ((m = currentName.match(/^(\d{4})(\d{2})(\d{2})[_ -]+(.+)$/)) && isValidMonthDay(m[2], m[3])) {
    const slug = slugifyEventSegment(m[4]) || "item";
    const suggested = `${m[1]}-${m[2]}-${m[3]}_${slug}`;
    return {
      ...base,
      category: "fixable",
      autoTransferable: true,
      needsRename: true,
      suggestedFolderName: suggested,
      suggestedTitle: humanizeEventTitle(m[4]),
      note: "Convert YYYYMMDD_ prefix to YYYY-MM-DD_event-slug",
    };
  }

  // 2c. YYYY-MM_Title or YYYY-MM-Title -> confirm day (suggest YYYY-MM-01_slug)
  if ((m = currentName.match(/^(\d{4})-(\d{2})[_ -]+(.+)$/)) && Number(m[2]) >= 1 && Number(m[2]) <= 12 && !/^\d{2}[_ -]/.test(m[3])) {
    const slug = slugifyEventSegment(m[3]) || "item";
    const suggested = `${m[1]}-${m[2]}-01_${slug}`;
    return {
      ...base,
      category: "manual",
      autoTransferable: false,
      needsRename: true,
      suggestedFolderName: suggested,
      suggestedTitle: humanizeEventTitle(m[3]),
      note: "Month-only YYYY-MM prefix — confirm exact day",
    };
  }

  // 3. MM-DD_... -> YYYY-MM-DD_slug
  if ((m = currentName.match(/^(\d{2})-(\d{2})[_ -]+(.+)$/)) && isValidMonthDay(m[1], m[2])) {
    const slug = slugifyEventSegment(m[3]) || "day";
    const suggested = year ? `${year}-${m[1]}-${m[2]}_${slug}` : `${m[1]}-${m[2]}_${slug}`;
    return {
      ...base,
      category: "fixable",
      autoTransferable: Boolean(year),
      needsRename: true,
      suggestedFolderName: suggested,
      suggestedTitle: humanizeEventTitle(m[3]),
      note: "Prepend YYYY- for consistent subfolder schema",
    };
  }

  // 4. MMDD_... -> YYYY-MM-DD_slug
  if ((m = currentName.match(/^(\d{2})(\d{2})[_ -]+(.+)$/)) && isValidMonthDay(m[1], m[2])) {
    const slug = slugifyEventSegment(m[3]) || "day";
    const suggested = year ? `${year}-${m[1]}-${m[2]}_${slug}` : `${m[1]}-${m[2]}_${slug}`;
    return {
      ...base,
      category: "fixable",
      autoTransferable: Boolean(year),
      needsRename: true,
      suggestedFolderName: suggested,
      suggestedTitle: humanizeEventTitle(m[3]),
      note: "Convert MMDD_ prefix to YYYY-MM-DD_event-slug",
    };
  }

  // 5. DD_event-slug inside a multi-day event (infer month from parent event range)
  if ((m = currentName.match(/^(\d{2})[_ -]+(.+)$/))) {
    const ddNum = Number(m[1]);
    const rest = m[2];
    const slug = slugifyEventSegment(rest) || "day";
    const sm = parentParsed?.startMonth || "";
    const sd = parentParsed?.startDay || "";
    const em = parentParsed?.endMonth || sm;
    const ed = parentParsed?.endDay || sd;
    if (year && sm && sm !== "00" && ddNum >= 1 && ddNum <= 31) {
      let chosenMonth = "";
      let ambiguous = false;
      if (sm === em) {
        if (isValidMonthDay(sm, ddNum)) chosenMonth = sm;
      } else {
        const startNum = Number(sm);
        const endNum = Number(em);
        const fitsStart = isValidMonthDay(sm, ddNum) && ddNum >= Number(sd);
        const fitsEnd = isValidMonthDay(em, ddNum) && ddNum <= Number(ed);
        if (fitsStart && !fitsEnd) chosenMonth = sm;
        else if (fitsEnd && !fitsStart) chosenMonth = em;
        else if (fitsStart && fitsEnd) {
          chosenMonth = sm;
          ambiguous = true;
        } else if (endNum - startNum >= 2) {
          ambiguous = true;
        }
      }
      if (chosenMonth) {
        const suggested = `${year}-${chosenMonth}-${pad2(ddNum)}_${slug}`;
        return {
          ...base,
          category: "fixable",
          autoTransferable: !ambiguous,
          needsRename: true,
          suggestedFolderName: suggested,
          suggestedTitle: humanizeEventTitle(rest),
          note: ambiguous
            ? `Ambiguous month across ${sm}–${em}; verify ${chosenMonth}-${pad2(ddNum)}`
            : `Expand DD_ prefix using parent event (${year}-${chosenMonth})`,
        };
      }
    }
    return {
      ...base,
      category: "manual",
      autoTransferable: false,
      needsRename: true,
      suggestedFolderName: year ? `${year}-MM-${pad2(ddNum)}_${slug}` : currentName,
      suggestedTitle: humanizeEventTitle(rest),
      note: "DD_ prefix found, but parent month could not be inferred unambiguously",
    };
  }

  return {
    ...base,
    note: "No recognizable date prefix — set YYYY-MM-DD_event-slug manually",
  };
}

/**
 * Inspect nested subfolders inside `library/YYYY/<event>/...` for consistency with
 * `YYYY-MM-DD_event-slug` and per-day `README.md` presence/frontmatter (ADR-0010).
 */
export function classifyEventSubfolders(nested = [], events = [], eventDraftsByFolderId = {}) {
  const eventByRelPath = new Map();
  for (const e of events || []) {
    if (e && e.relPath) eventByRelPath.set(String(e.relPath), e);
  }
  const items = [];
  let collectionSubCount = 0;
  const multiDayParentsMissingSubReadme = new Set();

  for (const n of nested || []) {
    if (!n || !n.relPath) continue;
    const parts = String(n.relPath).split("/");
    if (parts.length !== 4) continue;
    if (!/^\d{4}$/.test(parts[1])) {
      collectionSubCount += 1;
      continue;
    }
    const folderId = String(n.folderId || n.id || "");
    const year = parts[1];
    const parentEventName = parts[2];
    const parentRelPath = parts.slice(0, 3).join("/");
    const parentEvent = eventByRelPath.get(parentRelPath) || null;
    const parentIsYearCollection = Boolean(parentEvent?.isYearCollection);
    const parentIsMultiDay = Boolean(parentEvent && !parentEvent.isYearCollection && parentEvent.eventKind === "multi_day");
    const parsed = parseEventSubfolderName(parts[3], parentEventName, year);
    const draft = (folderId && eventDraftsByFolderId && eventDraftsByFolderId[folderId]) || null;
    const hasReadmeOnDrive = Boolean(n.hasReadme || (draft && draft.driveReadmeFileId));
    const hasDraft = Boolean(draft);
    const readmeStatus = hasReadmeOnDrive ? "ready" : hasDraft ? "draft" : "missing";
    const targetName =
      draft && draft.targetFolderName ? String(draft.targetFolderName).trim() : parsed.suggestedFolderName;
    const targetIsCanonical = isCanonicalEventFolderName(targetName);
    const dateStart = (draft && draft.date_start) || parsed.dateStart || "";
    const dateEnd = (draft && draft.date_end) || parsed.dateEnd || dateStart;
    const location = (draft && draft.location) || "";
    const geo = (draft && draft.geo) || "";
    const people = draft && Array.isArray(draft.people) ? draft.people : [];
    const tags = draft && Array.isArray(draft.tags) ? draft.tags : [];
    const visibility =
      draft && VALID_VISIBILITIES.includes(String(draft.visibility || "").toLowerCase())
        ? String(draft.visibility).toLowerCase()
        : (parentEvent && parentEvent.visibility) || "private";
    const title = (draft && draft.title) || parsed.suggestedTitle || parts[3];
    const body = (draft && draft.body) || "";

    if (parentIsMultiDay && readmeStatus === "missing") {
      multiDayParentsMissingSubReadme.add(parentRelPath);
    }

    items.push({
      folderId,
      parentId: String(n.parentId || parentEvent?.folderId || ""),
      relPath: n.relPath,
      parentRelPath,
      parentEventName,
      parentEventTitle: parentEvent?.title || parentEventName,
      parentIsYearCollection,
      parentIsMultiDay,
      isSubfolder: true,
      year,
      currentName: parts[3],
      totalFiles: Number(n.totalFiles ?? n.totalFileCount ?? 0),
      directFiles: Number(n.directFileCount ?? 0),
      depth: parts.length - 1,
      parsed,
      draft,
      readmeStatus,
      targetFolderName: targetName,
      targetIsCanonical,
      eventId: (draft && draft.eventId) || parsed.eventId || targetName,
      title,
      dateStart,
      dateEnd,
      location,
      geo,
      hasGeo: Boolean(geo.trim() || location.trim()),
      people,
      hasPeople: people.length > 0,
      tags,
      cover: (draft && draft.cover) || "",
      visibility,
      body,
    });
  }
  items.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: "base" }));
  return {
    items,
    summary: {
      total: items.length,
      yearCollectionSubCount: items.filter((i) => i.parentIsYearCollection).length,
      eventSubCount: items.filter((i) => !i.parentIsYearCollection).length,
      collectionSubCount,
      canonicalCount: items.filter((i) => i.parsed.category === "canonical").length,
      fixableCount: items.filter((i) => i.parsed.category === "fixable").length,
      autoFixableCount: items.filter((i) => i.parsed.autoTransferable && i.targetFolderName !== i.currentName).length,
      manualCount: items.filter((i) => i.parsed.category === "manual").length,
      readmeReadyCount: items.filter((i) => i.readmeStatus === "ready").length,
      readmeDraftCount: items.filter((i) => i.readmeStatus === "draft").length,
      readmeMissingCount: items.filter((i) => i.readmeStatus === "missing").length,
      geotaggedCount: items.filter((i) => i.hasGeo).length,
      missingGeoCount: items.filter((i) => !i.hasGeo).length,
      multiDayParentsMissingSubReadme: multiDayParentsMissingSubReadme.size,
    },
  };
}

/**
 * Generate a day-level README.md template for a nested subfolder inside a multi-day event,
 * including YAML frontmatter (id, title, dates, location, geo) and a Story section.
 */
export function buildSubfolderReadmeTemplate(subfolderItem = {}, parentEvent = null) {
  const folderName = subfolderItem.targetFolderName || subfolderItem.currentName || "day";
  const dateStart = subfolderItem.dateStart || parentEvent?.dateStart || "";
  const dateEnd = subfolderItem.dateEnd || dateStart;
  const title = subfolderItem.title || folderName;
  const location = subfolderItem.location || parentEvent?.location || "";
  const geo = subfolderItem.geo || parentEvent?.geo || "";
  const meta = {
    id: subfolderItem.eventId || folderName,
    title,
    date_start: dateStart,
    date_end: dateEnd,
    location,
    geo,
    people: subfolderItem.people || parentEvent?.people || [],
    tags: subfolderItem.tags || parentEvent?.tags || [],
    cover: subfolderItem.cover || "",
    visibility: subfolderItem.visibility || parentEvent?.visibility || "private",
  };
  const body =
    subfolderItem.body && String(subfolderItem.body).trim()
      ? subfolderItem.body
      : `# ${title}\n\n## Story\n\n_Short story or highlights from this day._\n`;
  return formatEventReadme(meta, body);
}

/**
 * Resolve the content-addressed WebP thumbnail path for a duplicate copy,
 * sharing any ready thumbnail (or the canonical `thumbs/{sha256}.webp` path) across
 * every copy in the SHA-256 group.
 */
export function resolveDuplicateCopyThumbPath(group = {}, copy = {}) {
  if (copy && copy.thumbStatus === "ready" && copy.thumbPath) {
    return String(copy.thumbPath);
  }
  if (group && group.thumbStatus === "ready" && group.thumbPath) {
    return String(group.thumbPath);
  }
  const copies = Array.isArray(group?.filesMeta) ? group.filesMeta : [];
  const anyReady = copies.find((c) => c && c.thumbStatus === "ready" && c.thumbPath);
  if (anyReady) return String(anyReady.thumbPath);
  if (copy && copy.thumbPath) return String(copy.thumbPath);
  const sha = String(group?.sha256 || "").trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(sha)) {
    return `thumbs/${sha}.webp`;
  }
  return "";
}

/**
 * Merge date piles across multiple RAW sources (for the combined "All Sources" Import view).
 */
export function mergeImportSourcePiles(sources = [], granularity = "day") {
  const bucketMap = new Map();
  for (const src of sources || []) {
    if (!src || src.isFrozenBaseline) continue;
    const srcName = String(src.source || "");
    const list = granularity === "month" ? src.monthPiles || [] : src.dayPiles || [];
    for (const p of list) {
      if (!p) continue;
      const dq = p.dateQuality || "dated";
      const mapKey = `${p.key}#${dq}`;
      let agg = bucketMap.get(mapKey);
      if (!agg) {
        agg = {
          key: p.key,
          year: p.year,
          dateQuality: dq,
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
          latWeighted: 0,
          lngWeighted: 0,
          sampleId: p.sampleId || "",
          thumbPath: p.thumbPath || "",
          parentId: p.parentId || "",
          folderHint: p.folderHint || srcName,
          source: srcName,
          sources: new Set([srcName]),
          extCounts: {},
          clues: [],
          clueSet: new Set(),
        };
        bucketMap.set(mapKey, agg);
      } else {
        agg.sources.add(srcName);
        if (Number(p.unimported || 0) > Number(agg.unimported || 0) && p.folderHint) {
          agg.folderHint = p.folderHint;
          agg.source = srcName;
          agg.parentId = p.parentId || agg.parentId;
        }
      }
      agg.exifCount += Number(p.exifCount || 0);
      agg.filenameDateCount += Number(p.filenameDateCount || 0);
      agg.fallbackCount += Number(p.fallbackCount || 0);
      agg.videoCount += Number(p.videoCount || 0);
      agg.total += Number(p.total || 0);
      agg.imported += Number(p.imported || 0);
      agg.unimported += Number(p.unimported || 0);
      agg.noHash += Number(p.noHash || 0);
      agg.bytes += Number(p.bytes || 0);
      agg.unimportedBytes += Number(p.unimportedBytes || 0);
      if (p.centerLat !== null && p.centerLng !== null && Number(p.gpsCount || 0) > 0) {
        const w = Number(p.gpsCount);
        agg.gpsCount += w;
        agg.latWeighted += Number(p.centerLat) * w;
        agg.lngWeighted += Number(p.centerLng) * w;
      }
      if (!agg.thumbPath && p.thumbPath) {
        agg.thumbPath = p.thumbPath;
        agg.sampleId = p.sampleId || agg.sampleId;
      }
      if (p.extCounts && typeof p.extCounts === "object") {
        for (const [k, v] of Object.entries(p.extCounts)) {
          agg.extCounts[k] = (agg.extCounts[k] || 0) + Number(v || 0);
        }
      }
      if (Array.isArray(p.clues)) {
        for (const c of p.clues) {
          if (c && !agg.clueSet.has(c) && agg.clues.length < 4) {
            agg.clueSet.add(c);
            agg.clues.push(c);
          }
        }
      }
    }
  }
  return Array.from(bucketMap.values()).map((a) => ({
    key: a.key,
    year: a.year,
    dateQuality: a.dateQuality,
    exifCount: a.exifCount,
    filenameDateCount: a.filenameDateCount,
    fallbackCount: a.fallbackCount,
    videoCount: a.videoCount,
    total: a.total,
    imported: a.imported,
    unimported: a.unimported,
    noHash: a.noHash,
    bytes: a.bytes,
    unimportedBytes: a.unimportedBytes,
    sampleId: a.sampleId,
    thumbPath: a.thumbPath,
    parentId: a.parentId,
    folderHint: a.folderHint,
    source: a.source,
    sources: Array.from(a.sources).sort(),
    extCounts: a.extCounts,
    clues: a.clues,
    centerLat: a.gpsCount ? Math.round((a.latWeighted / a.gpsCount) * 1000) / 1000 : null,
    centerLng: a.gpsCount ? Math.round((a.lngWeighted / a.gpsCount) * 1000) / 1000 : null,
    gpsCount: a.gpsCount,
  }));
}

// --- World Map Cluster Year Aggregation Helpers (v1.5.1) ---

/**
 * Merge `byYear` maps from one or more cluster tuples (`cluster[5]`).
 */
export function summarizeClusterYears(clusters = []) {
  const byYear = {};
  let minYear = null;
  let maxYear = null;
  let total = 0;
  for (const c of clusters || []) {
    if (!Array.isArray(c)) continue;
    const count = Number(c[2] || 0);
    total += count;
    const ym = c[5] && typeof c[5] === "object" ? c[5] : null;
    if (!ym) continue;
    for (const [yr, n] of Object.entries(ym)) {
      const cnt = Number(n || 0);
      if (cnt <= 0) continue;
      byYear[yr] = (byYear[yr] || 0) + cnt;
      if (/^\d{4}$/.test(yr)) {
        const yNum = Number(yr);
        if (minYear === null || yNum < minYear) minYear = yNum;
        if (maxYear === null || yNum > maxYear) maxYear = yNum;
      }
    }
  }
  let label = "—";
  if (minYear !== null && maxYear !== null) {
    if (minYear === maxYear) label = String(minYear);
    else if (Math.floor(minYear / 100) === Math.floor(maxYear / 100)) {
      label = `${minYear}–${String(maxYear).slice(2)}`;
    } else {
      label = `${minYear}–${maxYear}`;
    }
  } else if (byYear.unknown) {
    label = "?";
  }
  return { byYear, minYear, maxYear, label, total };
}

export function getClusterYearBreakdown(byYear = {}, limit = 12) {
  return Object.entries(byYear || {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => {
      if (a[0] === "unknown") return 1;
      if (b[0] === "unknown") return -1;
      return b[0].localeCompare(a[0]);
    })
    .slice(0, limit)
    .map(([year, count]) => ({ year, count: Number(count) }));
}

// --- RAW Import Helper Suggestions (v1.5.1) ---

const GENERIC_SOURCE_SLUGS = new Set([
  "raw", "icloud", "s24", "scloud", "ds216", "library", "import", "imported", "dcim", "camera", "photos", "pictures", "misc",
]);

export function suggestImportFolderName(pile = {}, locationText = "", labelText = "") {
  const key = String(pile.key || "").trim();
  const folderHint = String(pile.folderHint || "").trim();
  const hintSlug = slugifyEventSegment(folderHint);
  const cleanHint = hintSlug && !GENERIC_SOURCE_SLUGS.has(hintSlug) ? folderHint : "";
  const clueFallback = Array.isArray(pile.clues)
    ? pile.clues.find((c) => c && !GENERIC_SOURCE_SLUGS.has(slugifyEventSegment(c))) || ""
    : "";
  const locSlug = slugifyEventSegment(locationText || "");
  const labelSlug = slugifyEventSegment(labelText || "");
  let fullSlug = "";
  if (labelSlug) {
    fullSlug = locSlug && !labelSlug.includes(locSlug) ? `${locSlug}-${labelSlug}` : labelSlug;
  } else if (locSlug && cleanHint) {
    const chSlug = slugifyEventSegment(cleanHint);
    fullSlug = chSlug.includes(locSlug) ? chSlug : `${locSlug}-${chSlug}`;
  } else if (locSlug) {
    fullSlug = locSlug;
  } else if (cleanHint) {
    fullSlug = slugifyEventSegment(cleanHint);
  } else if (clueFallback) {
    fullSlug = slugifyEventSegment(clueFallback);
  } else {
    fullSlug = "event";
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return `${key}_${fullSlug}`;
  if (/^\d{4}-\d{2}$/.test(key)) return `${key}-01_${fullSlug}`;
  if (/^\d{4}$/.test(key)) return `${key}-00-00_${fullSlug}`;
  const yr = pile.year && /^\d{4}$/.test(String(pile.year)) ? String(pile.year) : "YYYY";
  return `${yr}-00-00_${fullSlug}`;
}

/**
 * Build a GitHub-style calendar heatmap dataset for a single year (2004–2027)
 * from curated event entries (excluding `YYYY-00-00_` year collections).
 */
export function buildEventHeatmapYearData(events = [], yearNum = 2026) {
  const y = Number(yearNum);
  const days = new Map(); // "YYYY-MM-DD" -> { date, singleCount, multiCount, pics, events: [] }
  const startUtc = new Date(Date.UTC(y, 0, 1));
  const endUtc = new Date(Date.UTC(y, 11, 31));
  const fmt = (dt) => dt.toISOString().slice(0, 10);

  const ensureDay = (dStr) => {
    let rec = days.get(dStr);
    if (!rec) {
      rec = { date: dStr, singleCount: 0, multiCount: 0, pics: 0, events: [] };
      days.set(dStr, rec);
    }
    return rec;
  };

  for (const e of events || []) {
    if (!e || e.isYearCollection) continue;
    const ds = String(e.dateStart || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || ds.endsWith("-00-00")) continue;
    const deRaw = String(e.dateEnd || ds).trim();
    const de = /^\d{4}-\d{2}-\d{2}$/.test(deRaw) && !deRaw.endsWith("-00-00") && deRaw >= ds ? deRaw : ds;
    const isMulti = de > ds || e.eventKind === "multi_day";
    const sDt = new Date(`${ds}T00:00:00Z`);
    const eDt = new Date(`${de}T00:00:00Z`);
    if (Number.isNaN(sDt.getTime()) || Number.isNaN(eDt.getTime())) continue;
    if (eDt < startUtc || sDt > endUtc) continue;

    const totalDays = Math.max(1, Math.round((eDt.getTime() - sDt.getTime()) / 86400000) + 1);
    const picsPerDay = Math.max(0, Number(e.totalFiles || 0)) / totalDays;

    const cur = new Date(Math.max(sDt.getTime(), startUtc.getTime()));
    const stop = new Date(Math.min(eDt.getTime(), endUtc.getTime()));
    while (cur <= stop) {
      const rec = ensureDay(fmt(cur));
      if (isMulti) rec.multiCount += 1;
      else rec.singleCount += 1;
      rec.pics += picsPerDay;
      rec.events.push({
        folderId: e.folderId || "",
        title: e.title || e.currentName || "",
        isMulti,
      });
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }

  let totalActiveDays = 0;
  let totalSingleDays = 0;
  let totalMultiDays = 0;
  let maxPics = 0;
  for (const rec of days.values()) {
    totalActiveDays += 1;
    if (rec.singleCount > 0) totalSingleDays += 1;
    if (rec.multiCount > 0) totalMultiDays += 1;
    if (rec.pics > maxPics) maxPics = rec.pics;
  }

  // Build week columns starting from Sunday of week containing Jan 1
  const firstDow = startUtc.getUTCDay(); // 0=Sun..6=Sat
  const cursor = new Date(startUtc.getTime());
  cursor.setUTCDate(cursor.getUTCDate() - firstDow);
  const weeks = [];
  while (cursor <= endUtc || cursor.getUTCDay() !== 0) {
    const col = [];
    for (let d = 0; d < 7; d++) {
      const inYear = cursor.getUTCFullYear() === y;
      const dStr = fmt(cursor);
      const data = inYear ? days.get(dStr) || null : null;
      col.push({ date: dStr, inYear, data });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    weeks.push(col);
    if (cursor > endUtc && cursor.getUTCDay() === 0) break;
  }

  return {
    year: y,
    weeks,
    totalActiveDays,
    totalSingleDays,
    totalMultiDays,
    maxPics: Math.round(maxPics),
  };
}

export function sortLibraryYears(years = [], sortBy = "year_desc") {
  const arr = (years || []).slice();
  if (sortBy === "year_asc") return arr.sort((a, b) => String(a.year).localeCompare(String(b.year)));
  if (sortBy === "events_desc") {
    return arr.sort((a, b) => {
      if ((b.eventCount || 0) !== (a.eventCount || 0)) return (b.eventCount || 0) - (a.eventCount || 0);
      if ((b.totalFiles || 0) !== (a.totalFiles || 0)) return (b.totalFiles || 0) - (a.totalFiles || 0);
      return String(b.year).localeCompare(String(a.year));
    });
  }
  if (sortBy === "pictures_desc") {
    return arr.sort((a, b) => {
      if ((b.totalFiles || 0) !== (a.totalFiles || 0)) return (b.totalFiles || 0) - (a.totalFiles || 0);
      if ((b.eventCount || 0) !== (a.eventCount || 0)) return (b.eventCount || 0) - (a.eventCount || 0);
      return String(b.year).localeCompare(String(a.year));
    });
  }
  return arr.sort((a, b) => String(b.year).localeCompare(String(a.year)));
}

export function isShortMapUrl(raw) {
  const s = String(raw || "").trim();
  return /^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(s);
}

function parseDmsPart(deg, min, sec, dir) {
  const d = Number(deg);
  const m = Number(min || 0);
  const s = Number(sec || 0);
  if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
  let val = Math.abs(d) + m / 60 + s / 3600;
  const ch = String(dir || "").toUpperCase();
  if (ch === "S" || ch === "W") val = -val;
  return val;
}

export function parseGoogleMapsInput(raw) {
  const s = String(raw || "").trim();
  if (!s) return { valid: false, empty: true, error: "" };

  // 1. Direct "lat, lng" (delegates to parseGeoCoords for range checks)
  const direct = parseGeoCoords(s);
  if (direct.valid && !direct.empty) {
    return { valid: true, empty: false, lat: direct.lat, lng: direct.lng, source: "coords" };
  }

  // 1b. DMS coordinates e.g. 10°45'37.8"N 106°41'23.1"E (or degrees + decimal minutes)
  const normDms = s
    .replace(/[′’]/g, "'")
    .replace(/[″”]/g, '"');
  const dmsPair = normDms.match(
    /(\d{1,3})\s*°\s*(\d{1,2}(?:\.\d+)?)\s*'?\s*(?:(\d{1,2}(?:\.\d+)?)\s*"?)?\s*([NSns])\s*[,;\s]+\s*(\d{1,3})\s*°\s*(\d{1,2}(?:\.\d+)?)\s*'?\s*(?:(\d{1,2}(?:\.\d+)?)\s*"?)?\s*([EWew])/
  );
  if (dmsPair) {
    const lat = parseDmsPart(dmsPair[1], dmsPair[2], dmsPair[3], dmsPair[4]);
    const lng = parseDmsPart(dmsPair[5], dmsPair[6], dmsPair[7], dmsPair[8]);
    if (lat !== null && lng !== null && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return {
        valid: true,
        empty: false,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        source: "dms",
      };
    }
  }

  // 2. Google Maps !3d<lat>!4d<lng> exact pin coordinates (highest precision in place URLs)
  let m = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (m) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { valid: true, empty: false, lat, lng, source: "gmaps_pin" };
    }
  }

  // 3. Google Maps @<lat>,<lng> viewport center
  m = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (m) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { valid: true, empty: false, lat, lng, source: "gmaps_at" };
    }
  }

  // 4. Query parameter ?q=<lat>,<lng> or ll=<lat>,<lng> or query=<lat>,<lng>
  m = s.match(/[?&](?:q|ll|query)=(-?\d+(?:\.\d+)?)(?:%2C|,)\s*(-?\d+(?:\.\d+)?)/i);
  if (m) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { valid: true, empty: false, lat, lng, source: "gmaps_query" };
    }
  }

  // 5. OpenStreetMap URL #map=zoom/lat/lng or mlat/mlon
  m = s.match(/mlat=(-?\d+(?:\.\d+)?).*?mlon=(-?\d+(?:\.\d+)?)/i) || s.match(/#map=\d+\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/i);
  if (m) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { valid: true, empty: false, lat, lng, source: "osm" };
    }
  }

  return { valid: false, empty: false, error: "Could not parse coordinates or Google Maps URL" };
}

export function filterAndSortImportPiles(
  piles = [],
  { year = "", status = "unimported", sortBy = "unimported_desc", dateQuality = "dated", extFilter = "all" } = {}
) {
  const filtered = (piles || []).filter((p) => {
    if (!p) return false;
    if (year && String(p.year || "") !== String(year)) return false;
    if (status === "unimported" && Number(p.unimported || 0) <= 0) return false;
    if (status === "imported" && Number(p.imported || 0) <= 0) return false;
    const dq = p.dateQuality || "dated";
    if (dateQuality === "exif_only" && Number(p.exifCount || 0) <= 0) return false;
    if (dateQuality === "dated" && dq === "fallback") return false;
    if (dateQuality === "fallback" && dq !== "fallback") return false;
    if (extFilter !== "all" && p.extCounts && typeof p.extCounts === "object") {
      const keys = Object.keys(p.extCounts);
      if (extFilter === "no_video" && keys.every((k) => ["mp4", "mov", "m4v", "3gp", "avi", "mkv"].includes(k))) return false;
      if (extFilter === "heic_raw" && !keys.some((k) => ["heic", "heif", "dng", "raw", "cr2", "cr3", "nef", "arw"].includes(k))) return false;
      if (extFilter === "jpg_only" && !keys.some((k) => k === "jpg" || k === "jpeg")) return false;
    }
    return true;
  });
  filtered.sort((a, b) => {
    if (sortBy === "total_desc") {
      if (b.total !== a.total) return b.total - a.total;
      return String(b.key).localeCompare(String(a.key));
    }
    if (sortBy === "date_desc") return String(b.key).localeCompare(String(a.key));
    if (sortBy === "date_asc") return String(a.key).localeCompare(String(b.key));
    // default: unimported_desc
    if (b.unimported !== a.unimported) return b.unimported - a.unimported;
    if (b.total !== a.total) return b.total - a.total;
    return String(b.key).localeCompare(String(a.key));
  });
  return filtered;
}

// --- History / Back-Button URL Hash Routing (v1.5.13) ---

const VALID_APP_TABS = new Set([
  "library",
  "folders",
  "events",
  "import",
  "review",
  "exports",
  "places",
  "stats",
  "system",
]);
const VALID_REVIEW_SUBTABS = new Set([
  "duplicates",
  "bursts",
  "quarantine",
  "tombstones",
  "findings",
  "operations",
]);
const VALID_SYSTEM_SUBTABS = new Set(["scans", "events", "roots", "backup"]);

export function buildRouteHash({
  tab = "library",
  reviewSubTab = "duplicates",
  systemSubTab = "scans",
  filterYear = "",
  filterParent = "",
} = {}) {
  const safeTab = VALID_APP_TABS.has(tab) ? tab : "library";
  let path = `#/${safeTab}`;
  if (safeTab === "review" && VALID_REVIEW_SUBTABS.has(reviewSubTab)) {
    path += `/${reviewSubTab}`;
  } else if (safeTab === "system" && VALID_SYSTEM_SUBTABS.has(systemSubTab)) {
    path += `/${systemSubTab}`;
  }
  const params = new URLSearchParams();
  if (safeTab === "library") {
    if (filterYear) params.set("year", String(filterYear));
    if (filterParent) params.set("parent", String(filterParent));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export function parseRouteHash(hash = "") {
  const raw = String(hash || "").replace(/^#\/?/, "");
  if (!raw) return null;
  const [pathPart, queryPart = ""] = raw.split("?");
  const segs = pathPart.split("/").filter(Boolean);
  let tab = (segs[0] || "").toLowerCase();
  const sub = (segs[1] || "").toLowerCase();
  if (!VALID_APP_TABS.has(tab)) return null;

  // Backwards-compatibility: `#/review/import` now promotes directly to `#/import`
  if (tab === "review" && sub === "import") {
    return {
      tab: "import",
      reviewSubTab: null,
      systemSubTab: null,
      filterYear: "",
      filterParent: "",
    };
  }

  const params = new URLSearchParams(queryPart);
  return {
    tab,
    reviewSubTab: tab === "review" && VALID_REVIEW_SUBTABS.has(sub) ? sub : null,
    systemSubTab: tab === "system" && VALID_SYSTEM_SUBTABS.has(sub) ? sub : null,
    filterYear: params.get("year") || "",
    filterParent: params.get("parent") || "",
  };
}

// --- Same-Day Event & Filename Collision Detection for Partial Import (v1.5.14) ---

function extractFilenameStem(name) {
  const s = String(name || "").trim().toLowerCase();
  const dot = s.lastIndexOf(".");
  return dot > 0 ? s.slice(0, dot) : s;
}

/**
 * Find any existing `library/YYYY/...` event folders whose date prefix or
 * date range matches `dateKey` (`YYYY-MM-DD`).
 */
/**
 * Serialize a transfer log entry to CSV for download & spreadsheet auditing.
 */
export function transferLogToCsv(log = {}) {
  const escCsv = (v) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const header = ["transferId", "outcome", "driveFileId", "name", "fromParentId", "targetFolder", "error"];
  const lines = [header.join(",")];
  for (const f of log.movedFiles || []) {
    lines.push([log.transferId, "moved", f.driveFileId, f.name, f.fromParentId || "", log.eventRelPath || "", ""].map(escCsv).join(","));
  }
  for (const f of log.failedFiles || []) {
    lines.push([log.transferId, "failed", f.driveFileId, f.name, "", log.eventRelPath || "", f.error || ""].map(escCsv).join(","));
  }
  return lines.join("\n") + "\n";
}

export function findSameDayLibraryEvents(dateKey, libraryEvents = []) {
  const key = String(dateKey || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return [];
  const matches = [];
  for (const ev of libraryEvents || []) {
    if (!ev || ev.isYearCollection) continue;
    const ds = String(ev.dateStart || "").trim();
    const de = String(ev.dateEnd || ds).trim();
    const cur = String(ev.currentName || "");
    const tgt = String(ev.targetFolderName || "");
    if (cur.startsWith(key) || tgt.startsWith(key)) {
      matches.push(ev);
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(ds) && /^\d{4}-\d{2}-\d{2}$/.test(de) && key >= ds && key <= de) {
      matches.push(ev);
    }
  }
  return matches;
}

/**
 * Compare incoming RAW files against existing canonical `library/` files from
 * the same day by exact SHA-256 and case-insensitive filename stem (catching
 * re-encoded JPEGs, GPS-stripped copies, and HEIC vs JPG format pairs).
 */
export function classifyImportCollisions(rawFiles = [], existingLibFiles = []) {
  const libBySha = new Map();
  const libByName = new Map();
  const libByStem = new Map();

  for (const lf of existingLibFiles || []) {
    if (!lf) continue;
    const sha = String(lf.sha256 || "").trim().toLowerCase();
    if (sha && !libBySha.has(sha)) libBySha.set(sha, lf);
    const lowName = String(lf.name || "").trim().toLowerCase();
    if (lowName && !libByName.has(lowName)) libByName.set(lowName, lf);
    const stem = extractFilenameStem(lf.name || "");
    if (stem && !libByStem.has(stem)) libByStem.set(stem, lf);
  }

  const exactDupes = [];
  const collisions = [];
  const trulyNew = [];
  let upgradeCount = 0;
  let keepLibraryCount = 0;
  let reviewCount = 0;
  let rawHasGpsOnlyCount = 0;
  let higherResCount = 0;
  let formatDiffCount = 0;

  for (const rf of rawFiles || []) {
    if (!rf) continue;
    const sha = String(rf.sha256 || "").trim().toLowerCase();
    const lowName = String(rf.name || "").trim().toLowerCase();
    const stem = extractFilenameStem(rf.name || "");

    const shaMatch = sha ? libBySha.get(sha) : null;
    if (shaMatch) {
      exactDupes.push({ raw: rf, lib: shaMatch, matchType: "sha256" });
      continue;
    }

    const nameMatch = libByName.get(lowName) || (stem ? libByStem.get(stem) : null);
    if (!nameMatch) {
      trulyNew.push(rf);
      continue;
    }

    const rawExt = String(rf.ext || (lowName.includes(".") ? lowName.split(".").pop() : "")).toLowerCase();
    const libNameLow = String(nameMatch.name || "").toLowerCase();
    const libExt = String(nameMatch.ext || (libNameLow.includes(".") ? libNameLow.split(".").pop() : "")).toLowerCase();
    const formatDiff = Boolean(rawExt && libExt && rawExt !== libExt);
    if (formatDiff) formatDiffCount += 1;

    const rawPx = Number(rf.width || 0) * Number(rf.height || 0);
    const libPx = Number(nameMatch.width || 0) * Number(nameMatch.height || 0);
    const rawBytes = Number(rf.sizeBytes || 0);
    const libBytes = Number(nameMatch.sizeBytes || 0);
    const rawGps = Boolean(rf.hasGps);
    const libGps = Boolean(nameMatch.hasGps);
    const gpsUpgrade = rawGps && !libGps;
    const resUpgrade = rawPx > 0 && libPx > 0 && rawPx > libPx;
    const resDowngrade = rawPx > 0 && libPx > 0 && rawPx < libPx;

    if (gpsUpgrade) rawHasGpsOnlyCount += 1;
    if (resUpgrade) higherResCount += 1;

    const reasons = [];
    if (gpsUpgrade) reasons.push("RAW has GPS");
    if (libGps && !rawGps) reasons.push("Library has GPS");
    if (resUpgrade) reasons.push("higher res");
    if (resDowngrade) reasons.push("lower res");
    if (formatDiff) reasons.push(`${rawExt.toUpperCase()} vs ${libExt.toUpperCase()}`);
    if (rawBytes > libBytes * 1.05) reasons.push(`+${Math.round(((rawBytes - libBytes) / Math.max(1, libBytes)) * 100)}% size`);
    else if (libBytes > rawBytes * 1.05) reasons.push(`-${Math.round(((libBytes - rawBytes) / Math.max(1, libBytes)) * 100)}% size`);

    let recommendation = "review";
    if (resUpgrade || (gpsUpgrade && !resDowngrade && rawBytes >= libBytes * 0.9)) {
      recommendation = "upgrade_raw";
      upgradeCount += 1;
    } else if (!gpsUpgrade && rawBytes > libBytes * 1.05 && !resDowngrade) {
      recommendation = "upgrade_raw";
      upgradeCount += 1;
    } else if (resDowngrade || (!gpsUpgrade && libBytes >= rawBytes)) {
      recommendation = "keep_library";
      keepLibraryCount += 1;
    } else {
      reviewCount += 1;
    }

    collisions.push({
      raw: rf,
      lib: nameMatch,
      matchType: libByName.has(lowName) ? "filename" : "stem",
      formatDiff,
      rawExt,
      libExt,
      gpsUpgrade,
      resUpgrade,
      resDowngrade,
      recommendation,
      reasons,
    });
  }

  return {
    exactDupes,
    collisions,
    trulyNew,
    summary: {
      total: (rawFiles || []).length,
      exactCount: exactDupes.length,
      collisionCount: collisions.length,
      upgradeCount,
      keepLibraryCount,
      reviewCount,
      newCount: trulyNew.length,
      rawHasGpsOnlyCount,
      higherResCount,
      formatDiffCount,
    },
  };
}
