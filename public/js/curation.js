/**
 * Pure curation, camera-normalization, duplicate-swap, burst-collapse,
 * export-subset evaluation, and curation-backup helpers (ADR-0008 & ADR-0009).
 *
 * Zero DOM or Firebase imports so this ES module runs identically in browsers
 * and in Node.js unit tests (`node --test`).
 */

export const APP_VERSION = "1.1.2";

export const VALID_ROOT_ROLES = ["canonical", "staging", "quarantine"];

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
