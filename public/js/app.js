/**
 * photo-gc v1.1.9 Main Zero-Build ES Module Application
 *
 * Implements ADR-0008 (Multi-Zone Canonical Archive, Quarantine, _to_purge & Tombstones)
 * and ADR-0009 (Burst Stacks, Curation Picks/Ratings, Selective Cloud Export & bilder UI).
 */

import { CatalogClient } from "./catalog.js?v=1.6.0";
import {
  APP_VERSION,
  SHELL_CACHE_NAME,
  DEFAULT_EXPORT_TAGS,
  DELETE_REASONS,
  buildBlankReadmeTemplate,
  buildEventCatalogJson,
  buildEventFolderNameFromDates,
  buildEventHeatmapYearData,
  buildFolderTree,
  buildRouteHash,
  buildSubfolderReadmeTemplate,
  classifyEventSubfolders,
  classifyImportCollisions,
  classifyLibraryEventFolders,
  collapseBurstStacksForGrid,
  computeEventDurationDays,
  esc,
  evaluateExportSubset,
  filterAndSortImportPiles,
  findOnThisDayEvents,
  findSameDayLibraryEvents,
  flattenVisibleFolderTree,
  formatBytes,
  formatDistance,
  formatEventReadme,
  formatTimestamp,
  getClusterYearBreakdown,
  isCanonicalEventFolderName,
  isShortMapUrl,
  mergeImportSourcePiles,
  normalizeCameraMap,
  parseEventFolderName,
  parseGeoCoords,
  parseGoogleMapsInput,
  parseRouteHash,
  parseTagList,
  resolveDuplicateCopyThumbPath,
  resolveEffectiveRootRole,
  slugifyEventSegment,
  sortEventsForLeaderboard,
  sortLibraryYears,
  sortMapDesc,
  sortYearAsc,
  suggestImportFolderName,
  summarizeClusterYears,
  summarizeGeotaggedPoints,
  syncMarkdownHeadingTitle,
  transferLogToCsv,
  validateEventFrontmatter,
} from "./curation.js?v=1.6.0";
import { PhotoLightbox } from "./lightbox.js?v=1.6.0";

function stateBadge(st) {
  const s = String(st || "unknown").toLowerCase();
  let cls = "muted";
  if (
    s === "present" ||
    s === "completed" ||
    s === "active" ||
    s === "classified" ||
    s === "approved" ||
    s === "canonical"
  ) {
    cls = "ok";
  } else if (
    s === "partial" ||
    s === "paused" ||
    s === "current" ||
    s === "quarantined" ||
    s === "pending" ||
    s === "running" ||
    s === "staging"
  ) {
    cls = "warn";
  } else if (
    s === "missing" ||
    s === "failed" ||
    s === "trashed" ||
    s === "cancelled" ||
    s === "purged"
  ) {
    cls = "err";
  }
  return `<span class="badge ${cls}">${esc(s)}</span>`;
}

function roleBadge(role) {
  const r = String(role || "staging").toLowerCase();
  if (r === "canonical") return `<span class="badge ok">Curated</span>`;
  if (r === "quarantine") return `<span class="badge warn">Quarantine</span>`;
  return `<span class="badge info">RAW</span>`;
}

function renderBarChartHtml(
  mapObj,
  emptyText = "No data yet",
  { cols = 1, labelClass = "", titles = null } = {}
) {
  const entries = Object.entries(mapObj || {});
  if (!entries.length) {
    return `<p class="muted" style="font-size:0.84rem;">${esc(emptyText)}</p>`;
  }
  const maxVal = Math.max(...entries.map(([, v]) => Number(v) || 0), 1);
  const listCls =
    cols === 3 ? "bar-list cols-3" : cols === 2 ? "bar-list cols-2" : "bar-list";
  const rowCls = labelClass ? `bar-row ${labelClass}` : "bar-row";
  return `<div class="${listCls}">${entries
    .map(([k, v]) => {
      const count = Number(v) || 0;
      const pct = Math.max(1, Math.round((count / maxVal) * 100));
      const tip = titles && titles[k] ? titles[k].join(" / ") : k;
      return `
        <div class="${rowCls}">
          <div class="bar-label" title="${esc(tip)}">${esc(k)}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <div class="bar-count">${count.toLocaleString()}</div>
        </div>`;
    })
    .join("")}</div>`;
}

function renderColumnChartHtml(mapObj, emptyText = "No data yet", { clickable = false, scale = "linear" } = {}) {
  const entries = Object.entries(mapObj || {});
  if (!entries.length) {
    return `<p class="muted" style="font-size:0.84rem;">${esc(emptyText)}</p>`;
  }
  const maxVal = Math.max(...entries.map(([, v]) => Number(v) || 0), 1);
  const useLog = scale === "log";
  const maxLog = useLog ? Math.log10(maxVal + 1) : 1;
  return `<div class="col-chart-wrap"><div class="col-chart">${entries
    .map(([k, v], idx) => {
      const count = Number(v) || 0;
      const pct = useLog
        ? count > 0
          ? Math.max(4, Math.round((Math.log10(count + 1) / maxLog) * 100))
          : 0
        : count > 0
        ? Math.max(2, Math.round((count / maxVal) * 100))
        : 0;
      const yearNum = /^\d{4}$/.test(k) ? Number(k) : null;
      const nextKey = idx < entries.length - 1 ? entries[idx + 1][0] : null;
      const nextYearNum = nextKey && /^\d{4}$/.test(nextKey) ? Number(nextKey) : null;

      const isOddYear = yearNum !== null && yearNum >= 1958 && yearNum % 2 !== 0;
      const hasGap = yearNum !== null && nextYearNum !== null && nextYearNum - yearNum > 1;
      const classes = ["col-item"];
      if (hasGap) classes.push("has-gap");
      if (isOddYear) classes.push("is-odd-year");
      const jumpAttr = clickable && yearNum !== null ? `data-jump-year="${esc(k)}"` : "";

      return `
        <div class="${classes.join(" ")}" ${jumpAttr} title="${esc(k)}: ${count.toLocaleString()}${clickable && yearNum ? " (click to browse year)" : ""}">
          <div class="col-tooltip">${esc(k)}: ${count.toLocaleString()}</div>
          <div class="col-count">${count.toLocaleString()}</div>
          <div class="col-track"><div class="col-fill" style="height:${pct}%"></div></div>
          <div class="col-label">${esc(k)}</div>
        </div>`;
    })
    .join("")}</div></div>`;
}

function renderSummaryChipsHtml(summary) {
  if (!summary || typeof summary !== "object") return "";
  const entries = Object.entries(summary);
  if (!entries.length) return "";
  return `<div class="summary-chips">${entries
    .map(([k, v]) => {
      const valText =
        typeof v === "number"
          ? v.toLocaleString()
          : typeof v === "boolean"
          ? String(v)
          : String(v ?? "—");
      return `<span class="summary-chip">${esc(k)}: <strong>${esc(valText)}</strong></span>`;
    })
    .join("")}</div>`;
}

function chartCountMeta(mapObj) {
  const entries = Object.entries(mapObj || {});
  const count = entries.length;
  const total = entries.reduce((sum, [, v]) => sum + (Number(v) || 0), 0);
  return { count, total };
}

function renderChartHeadingHtml(label, mapObj) {
  const { count, total } = chartCountMeta(mapObj);
  const badge =
    count > 0
      ? `<span class="badge muted" title="${count.toLocaleString()} entries · ${total.toLocaleString()} files total">${count.toLocaleString()}</span>`
      : "";
  return `<div class="section-heading"><span>${esc(label)}</span>${badge}</div>`;
}

function setChartCountBadge(id, mapObj) {
  const el = document.getElementById(id);
  if (!el) return;
  const { count, total } = chartCountMeta(mapObj);
  if (count > 0) {
    el.textContent = count.toLocaleString();
    el.title = `${count.toLocaleString()} entries · ${total.toLocaleString()} files total`;
    el.classList.remove("hidden");
  } else {
    el.classList.add("hidden");
  }
}

function renderBarChart(containerId, mapObj, emptyText = "No data yet", options = {}) {
  const el = document.getElementById(containerId);
  if (el) el.innerHTML = renderBarChartHtml(mapObj, emptyText, options);
}

function hasYearData(stats) {
  const years = Object.keys(stats?.byYear || {}).filter((y) => y && y !== "unknown");
  return years.length > 0;
}

function downloadJsonFile(filename, dataObj) {
  const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Theme initialization (Light / Dark mode inspired by kreier/bilder) ---
function initTheme() {
  const themeBtn = document.getElementById("themeBtn");
  let current = "dark";
  try {
    const saved = localStorage.getItem("photo-gc-theme");
    if (saved === "light" || saved === "dark") current = saved;
  } catch (_e) {}

  const applyTheme = (mode) => {
    current = mode === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = current;
    if (themeBtn) {
      themeBtn.textContent = current === "dark" ? "☀ Light" : "☾ Dark";
    }
    try {
      localStorage.setItem("photo-gc-theme", current);
    } catch (_e) {}
  };

  applyTheme(current);
  themeBtn?.addEventListener("click", () => {
    applyTheme(current === "dark" ? "light" : "dark");
  });
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();

  const appVersionEl = document.getElementById("appVersion");
  const footerVersionEl = document.getElementById("footerVersion");
  if (appVersionEl) appVersionEl.textContent = `v${APP_VERSION}`;
  if (footerVersionEl) footerVersionEl.textContent = `photo-gc v${APP_VERSION} (${SHELL_CACHE_NAME})`;

  const authBtn = document.getElementById("authBtn");
  const userEmailEl = document.getElementById("userEmail");
  const publicDashboard = document.getElementById("publicDashboard");
  const statsBanner = document.getElementById("statsBanner");
  const authNotice = document.getElementById("authNotice");
  const workspace = document.getElementById("workspace");
  const viewContent = document.getElementById("viewContent");
  const reviewBadge = document.getElementById("reviewBadge");
  const scanNotice = document.getElementById("scanNotice");
  const scanProgressCard = document.getElementById("scanProgressCard");
  const scanProgressTitle = document.getElementById("scanProgressTitle");
  const scanProgressPct = document.getElementById("scanProgressPct");
  const scanProgressBar = document.getElementById("scanProgressBar");
  const scanProgressMsg = document.getElementById("scanProgressMsg");
  const activeScanRootSelect = document.getElementById("activeScanRootSelect");
  const btnQuickRefresh = document.getElementById("btnQuickRefresh");
  const btnQuickCounts = document.getElementById("btnQuickCounts");
  const btnQuickFull = document.getElementById("btnQuickFull");
  const drawerBackdrop = document.getElementById("drawerBackdrop");
  const drawerTitle = document.getElementById("drawerTitle");
  const drawerBody = document.getElementById("drawerBody");
  const drawerClose = document.getElementById("drawerClose");

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }

  if (typeof firebase === "undefined") {
    statsBanner.className = "banner warn";
    statsBanner.textContent =
      "Firebase SDK not loaded. Open via photo-gc.web.app or `firebase serve`.";
    return;
  }

  const auth = firebase.auth();
  const db = firebase.firestore();
  const storage = typeof firebase.storage === "function" ? firebase.storage() : null;
  const functions =
    typeof firebase.app().functions === "function"
      ? firebase.app().functions("us-west1")
      : null;

  const usage = { reads: 0, writes: 0 };
  const catalog = new CatalogClient(
    db,
    (reads, writes) => {
      usage.reads = reads;
      usage.writes = writes;
      const sysUsage = document.getElementById("sysSessionUsage");
      if (sysUsage) {
        sysUsage.textContent = `${reads} read${reads === 1 ? "" : "s"} · ${writes} write${writes === 1 ? "" : "s"}`;
      }
    },
    { storage, functions }
  );

  let initialZone = "canonical";
  let initialScale = "linear";
  let initialMapTall = false;
  try {
    const saved = localStorage.getItem("photo-gc-zone");
    if (saved === "canonical" || saved === "staging") initialZone = saved;
    const savedScale = localStorage.getItem("photo-gc-year-scale");
    if (savedScale === "linear" || savedScale === "log") initialScale = savedScale;
    initialMapTall = localStorage.getItem("photo-gc-map-tall") === "1";
  } catch (_e) {}

  const state = {
    authorized: false,
    activeTab: "library",
    reviewSubTab: "duplicates",
    systemSubTab: "scans",
    activeZone: initialZone, // "canonical" (LIBRARY) | "staging" (RAW)
    yearChartScale: initialScale, // "linear" | "log"
    heatmapColorMode: "single", // "single" | "type"
    heatmapScaleMode: "count", // "binary" | "count"
    activeScanRootId: "primary",
    stats: null,
    zoneStats: null,
    locationsDoc: null,
    importsDoc: null,
    coherenceDoc: null,
    dbStats: null,
    thumbAutoRunning: false,
    thumbStopRequested: false,
    folders: [],
    foldersExpanded: new Set(),
    roots: [],
    runs: [],
    activeScanUnsub: null,
    scanInFlight: false,
    library: {
      viewMode: "grid", // "grid" | "table"
      collapseStacks: true,
      showHighlights: true,
      highlightSeed: 0,
      yearSort: "year_desc", // "year_desc" | "events_desc" | "pictures_desc"
      selectMode: false,
      checkedIds: new Set(),
    },
    files: {
      items: [],
      cursor: null,
      filterParent: "",
      filterYear: "",
      filterState: "all",
      filterRole: "",
      filterCuration: "",
    },
    review: {
      thumbSize: 180,
      checkedOpIds: new Set(),
    },
    exportsView: {
      profileId: "icloud",
      requireCanonical: true,
      minRating: 3,
      collapseStacks: true,
      includeTagsRaw: DEFAULT_EXPORT_TAGS.join(", "),
      loadedSample: null,
    },
    locations: {
      items: [],
      cursor: null,
      map: null,
      cluster: null,
      resizeObserver: null,
      mode: "clusters",
      labelMode: "count", // "count" | "years"
      tall: initialMapTall,
      regionPanel: null, // { label, minLat, maxLat, minLng, maxLng, year, count, items, cursor, done, loading }
    },
    importView: {
      source: "__all__",
      granularity: "day", // "day" | "month"
      year: "",
      status: "unimported", // "unimported" | "imported" | "all"
      sortBy: "unimported_desc", // "unimported_desc" | "total_desc" | "date_desc" | "date_asc"
      dateQuality: "dated", // "exif_only" | "dated" | "all" | "fallback"
      extFilter: "all", // "all" | "no_video" | "heic_raw" | "jpg_only"
      fileCreateConfig: { enabled: false, mode: "owner_oauth_or_gas", updatedAt: null, updatedBy: null },
      fileCreateLoaded: false,
      templatePool: null,
      templatePoolLoading: false,
      executedKeys: [],
      executedKeysLoaded: false,
      subTab: "piles", // "piles" | "logs"
      transferLogs: [],
      expandedLogIds: new Set(),
    },
    duplicates: { items: [], cursor: null, filterRelation: "canonical_dup" },
    quarantine: { items: [], cursor: null, filterState: "quarantined" },
    tombstones: { items: [], cursor: null },
    operations: { items: [], cursor: null, filterStatus: "all" },
    findings: { items: [], cursor: null, filterState: "all" },
    events: { items: [], cursor: null, filterType: "all", filterRunId: "" },
    eventCuration: {
      draftsByFolderId: {},
      draftsLoaded: false,
      statsDoc: null,
      statsLoaded: false,
      driveEditConfig: { enabled: false, mode: "service_account_edit", updatedAt: null, updatedBy: null },
      driveEditLoaded: false,
      filterYear: "",
      filterStatus: "all",
      filterReadme: "all",
      filterGeo: "all",
      filterPeople: "all",
      search: "",
      showExtra: false,
      showCoherence: false,
      showYears: true,
      statsSortBy: "files",
      statsLimit: 20,
      page: 1,
      pageSize: 50,
    },
  };

  const lightbox = new PhotoLightbox({
    catalog,
    onFileUpdated: (updated) => {
      const fid = updated.driveFileId || updated.id;
      const hit = state.files.items.find((x) => (x.driveFileId || x.id) === fid);
      if (hit) Object.assign(hit, updated);
      if (state.activeTab === "library") drawLibraryView();
    },
    onOpenInspector: (fid) => showFileDetail(fid),
  });

  function showScanNotice(html, level = "") {
    if (!scanNotice) return;
    scanNotice.className = `scan-inline${level ? ` ${level}` : ""}`;
    scanNotice.innerHTML = html;
    scanNotice.classList.remove("hidden");
  }

  function hideScanNotice() {
    if (!scanNotice) return;
    scanNotice.classList.add("hidden");
    scanNotice.innerHTML = "";
  }

  function resolveScanRootForZone(zone) {
    if (!state.roots.length) return state.activeScanRootId || "primary";
    const exact = state.roots.find((r) => r.role === zone);
    if (exact) return exact.rootId || exact.id;
    const shared = state.roots.find((r) => (r.rootId || r.id) === "primary") || state.roots[0];
    return shared.rootId || shared.id || "primary";
  }

  function syncRootSelector() {
    if (!activeScanRootSelect) return;
    if (!state.roots.length) {
      activeScanRootSelect.classList.add("hidden");
      return;
    }
    if (state.activeZone !== "canonical" && state.activeZone !== "staging") {
      state.activeZone = "canonical";
    }
    state.activeScanRootId = resolveScanRootForZone(state.activeZone);
    activeScanRootSelect.title = "Switch active archive zone (LIBRARY vs RAW)";
    activeScanRootSelect.setAttribute("aria-label", "Active archive zone");
    activeScanRootSelect.innerHTML = [
      `<option value="canonical" ${state.activeZone === "canonical" ? "selected" : ""}>LIBRARY</option>`,
      `<option value="staging" ${state.activeZone === "staging" ? "selected" : ""}>RAW</option>`,
    ].join("");
    activeScanRootSelect.classList.remove("hidden");
  }

  activeScanRootSelect?.addEventListener("change", (e) => {
    const nextZone = e.target.value === "staging" ? "staging" : "canonical";
    state.activeZone = nextZone;
    try {
      localStorage.setItem("photo-gc-zone", nextZone);
    } catch (_err) {}
    state.activeScanRootId = resolveScanRootForZone(nextZone);
    state.foldersExpanded.clear();
    state.files.filterParent = "";
    state.files.filterYear = "";
    state.files.filterCuration = "";
    state.files.filterState = "all";
    state.files.filterRole = nextZone;
    state.files.items = [];
    state.files.cursor = null;
    if (state.authorized) {
      switchTab(state.activeTab);
    }
  });

  function updateReviewBadge() {
    if (!reviewBadge) return;
    const total =
      Number(state.stats?.duplicateGroupCount || 0) +
      Number(state.stats?.findingsCount || 0) +
      Number(state.stats?.quarantinedFiles || 0);
    if (total > 0) {
      reviewBadge.textContent = total > 99 ? "99+" : String(total);
      reviewBadge.classList.remove("hidden");
    } else {
      reviewBadge.classList.add("hidden");
    }
  }

  function setScanButtonsDisabled(disabled) {
    if (btnQuickCounts) btnQuickCounts.disabled = disabled;
    if (btnQuickFull) btnQuickFull.disabled = disabled;
    document.querySelectorAll("[data-trigger-scan]").forEach((b) => {
      b.disabled = disabled;
    });
  }

  function openDrawer(title, html) {
    drawerTitle.textContent = title;
    drawerBody.innerHTML = html;
    drawerBackdrop.classList.remove("hidden");
  }

  function closeDrawer() {
    drawerBackdrop.classList.add("hidden");
    drawerBody.innerHTML = "";
    delete drawerBackdrop.dataset.activeFileId;
  }

  drawerClose.addEventListener("click", closeDrawer);
  drawerBackdrop.addEventListener("click", (e) => {
    if (e.target === drawerBackdrop) closeDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !lightbox.isOpen()) closeDrawer();
  });

  const thumbGenInFlight = new Set();

  function inferImageMime(fileObj) {
    const rawMime = String(fileObj?.mimeType || "").trim();
    if (rawMime) return rawMime;
    const name = String(fileObj?.name || fileObj?.relPath || "").toLowerCase();
    if (/\.(jpe?g)$/.test(name)) return "image/jpeg";
    if (/\.png$/.test(name)) return "image/png";
    if (/\.webp$/.test(name)) return "image/webp";
    if (/\.gif$/.test(name)) return "image/gif";
    if (/\.heic$/.test(name)) return "image/heic";
    if (/\.heif$/.test(name)) return "image/heif";
    if (/\.(tiff?|bmp)$/.test(name)) return "image/tiff";
    return "";
  }

  function replacePlaceholderWithImg(placeholder, url) {
    if (!placeholder || !placeholder.isConnected || !url) return;
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    if (placeholder.dataset.thumbCls) {
      img.className = placeholder.dataset.thumbCls;
    }
    img.loading = "lazy";
    placeholder.replaceWith(img);
  }

  function hydrateThumbPlaceholders(rootEl, { autoGenerate = false, fileList = null, shouldStop = null } = {}) {
    const sourceItems = Array.isArray(fileList) ? fileList : state.files.items;
    const fileById = new Map(sourceItems.map((f) => [String(f.driveFileId || f.id), f]));
    const pendingJobs = [];
    const seenDedupeKeys = new Set();
    const placeholdersByDedupe = new Map();

    const registerDedupePlaceholder = (key, el) => {
      if (!key) return;
      if (!placeholdersByDedupe.has(key)) placeholdersByDedupe.set(key, []);
      placeholdersByDedupe.get(key).push(el);
    };

    const queueAutoGen = (placeholder) => {
      if (!autoGenerate || !functions) return;
      const fid = String(placeholder.dataset.thumbFor || "");
      if (!fid) return;
      const f = fileById.get(fid);
      if (!f) return;
      const mime = inferImageMime(f);
      if (!mime.startsWith("image/")) return;
      if (f.thumbStatus === "error") return;
      const dedupeKey = String(placeholder.dataset.thumbSha || placeholder.dataset.thumbPath || fid);
      registerDedupePlaceholder(dedupeKey, placeholder);
      if (seenDedupeKeys.has(dedupeKey) || thumbGenInFlight.has(dedupeKey)) return;
      seenDedupeKeys.add(dedupeKey);
      pendingJobs.push({ dedupeKey, fid, file: Object.assign({}, f, { mimeType: mime }) });
    };

    let workerRunning = false;
    const drainQueue = () => {
      if (workerRunning || !pendingJobs.length || !functions) return;
      workerRunning = true;
      const CONCURRENCY = 3;
      let active = 0;
      const runNext = async () => {
        while (pendingJobs.length) {
          if (shouldStop && shouldStop()) {
            pendingJobs.length = 0;
            break;
          }
          const job = pendingJobs.shift();
          const targets = (placeholdersByDedupe.get(job.dedupeKey) || []).filter((el) => el.isConnected);
          if (!targets.length) continue;
          thumbGenInFlight.add(job.dedupeKey);
          try {
            // Reset stale cached status if Storage lookup returned null so callable generates it
            const reqFile = Object.assign({}, job.file, { thumbStatus: "pending" });
            const res = await catalog.getThumbnailUrl(reqFile, { generateIfMissing: true });
            if (res && res.url) {
              const orig = fileById.get(job.fid);
              if (orig) {
                orig.thumbPath = res.thumbPath;
                orig.thumbStatus = "ready";
              }
              for (const el of placeholdersByDedupe.get(job.dedupeKey) || []) {
                replacePlaceholderWithImg(el, res.url);
              }
            }
          } catch (_err) {
            const orig = fileById.get(job.fid);
            if (orig) orig.thumbStatus = "error";
          } finally {
            thumbGenInFlight.delete(job.dedupeKey);
          }
        }
        active -= 1;
        if (active === 0) workerRunning = false;
      };
      const count = Math.min(CONCURRENCY, pendingJobs.length);
      active = count;
      for (let i = 0; i < count; i++) runNext();
    };

    rootEl.querySelectorAll("[data-thumb-path]").forEach((placeholder) => {
      const path = placeholder.dataset.thumbPath;
      if (!path) return;
      const dedupeKey = String(placeholder.dataset.thumbSha || path);
      registerDedupePlaceholder(dedupeKey, placeholder);
      catalog
        .getThumbnailUrlByPath(path)
        .then((url) => {
          if (url) {
            replacePlaceholderWithImg(placeholder, url);
          } else if (autoGenerate && functions && placeholder.dataset.thumbFor) {
            queueAutoGen(placeholder);
            drainQueue();
          }
        })
        .catch(() => {
          if (autoGenerate && functions && placeholder.dataset.thumbFor) {
            queueAutoGen(placeholder);
            drainQueue();
          }
        });
    });

    if (!autoGenerate || !functions) return;
    rootEl.querySelectorAll("[data-thumb-for]:not([data-thumb-path])").forEach((placeholder) => {
      const fid = String(placeholder.dataset.thumbFor || "");
      const f = fileById.get(fid);
      if (!f || f.thumbStatus === "ready" || f.thumbStatus === "error") return;
      queueAutoGen(placeholder);
    });
    drainQueue();
  }

  async function loadPublicDashboard() {
    try {
      const data = await catalog.fetchPublicStats();
      if (!data) {
        statsBanner.className = "banner warn";
        statsBanner.textContent =
          "No stats/library document yet. Run Scan Metadata or the Drive indexer CLI.";
        return;
      }
      state.stats = data;
      updateReviewBadge();

      document.getElementById("kpiPhotos").textContent = (data.totalPhotos ?? 0).toLocaleString();
      document.getElementById("kpiFiles").textContent = `${(data.totalFiles ?? 0).toLocaleString()} files`;
      document.getElementById("kpiSize").textContent = formatBytes(data.totalBytes ?? 0);
      document.getElementById("kpiFolders").textContent = (data.totalFolders ?? 0).toLocaleString();
      document.getElementById("kpiDuplicates").textContent = (data.duplicateGroupCount ?? 0).toLocaleString();
      document.getElementById("kpiDupBytes").textContent = `${formatBytes(data.duplicateExtraBytes ?? 0)} extra`;
      document.getElementById("kpiGps").textContent = (data.hasGpsCount ?? 0).toLocaleString();
      const gpsPct = data.totalFiles
        ? Math.round(((data.hasGpsCount ?? 0) / data.totalFiles) * 100)
        : 0;
      document.getElementById("kpiGpsPct").textContent = `${gpsPct}% geotagged`;
      document.getElementById("kpiFindings").textContent = (data.findingsCount ?? 0).toLocaleString();

      const syncLabel = data.lastScanMode
        ? `Last sync: ${formatTimestamp(data.lastSyncedAt)} (${data.lastScanMode})`
        : `Last sync: ${formatTimestamp(data.lastSyncedAt)}`;
      document.getElementById("lastSyncText").textContent = syncLabel;

      const renderPublicYearChart = () => {
        const el = document.getElementById("chartYear");
        if (el) {
          el.innerHTML = renderColumnChartHtml(sortYearAsc(data.byYear), "No data yet", {
            scale: state.yearChartScale,
          });
        }
        document.querySelectorAll("[data-public-year-scale]").forEach((btn) => {
          btn.classList.toggle("active", btn.dataset.publicYearScale === state.yearChartScale);
        });
      };
      renderPublicYearChart();
      document.querySelectorAll("[data-public-year-scale]").forEach((btn) => {
        btn.onclick = () => {
          state.yearChartScale = btn.dataset.publicYearScale === "log" ? "log" : "linear";
          try {
            localStorage.setItem("photo-gc-year-scale", state.yearChartScale);
          } catch (_e) {}
          renderPublicYearChart();
        };
      });
      setChartCountBadge("chartYearCount", data.byYear);
      renderBarChart("chartExt", sortMapDesc(data.byExtension), "No data yet", {
        cols: 2,
        labelClass: "label-sm",
      });
      setChartCountBadge("chartExtCount", data.byExtension);
      const cam = normalizeCameraMap(data.byCamera);
      renderBarChart("chartCamera", cam.map, "No camera EXIF reported", {
        cols: 3,
        labelClass: "label-lg",
        titles: cam.titles,
      });
      setChartCountBadge("chartCameraCount", cam.map);
      renderBarChart("chartMime", sortMapDesc(data.byMimeType), "No data yet", {
        cols: 2,
        labelClass: "label-md",
      });
      setChartCountBadge("chartMimeCount", data.byMimeType);

      statsBanner.className = "banner muted";
      statsBanner.textContent =
        "Public aggregate statistics only — sign in to browse and curate the library.";
    } catch (err) {
      statsBanner.className = "banner err";
      statsBanner.textContent = `Could not load library statistics: ${err.message}`;
    }
  }

  function renderProgressCard(run) {
    if (!scanProgressCard) return;
    if (!run) {
      scanProgressCard.classList.add("hidden");
      return;
    }
    const p = run.progress || {};
    const pct = Math.max(2, Math.min(100, Number(p.percent) || 0));
    const modeLabel =
      run.mode === "counts"
        ? "Updating folder counts"
        : run.mode === "thumbnails"
        ? "Generating WebP thumbnails"
        : run.mode === "curation"
        ? "Analyzing duplicates & burst stacks"
        : "Scanning metadata & tombstones";
    if (scanProgressTitle) scanProgressTitle.textContent = modeLabel;
    if (scanProgressPct) scanProgressPct.textContent = `${pct}%`;
    if (scanProgressBar) scanProgressBar.style.width = `${pct}%`;
    if (scanProgressMsg) scanProgressMsg.textContent = p.message || `${p.phase || "running"}…`;
    scanProgressCard.classList.remove("hidden");
  }

  function startActiveScanListener() {
    if (state.activeScanUnsub) return;
    state.activeScanUnsub = catalog.subscribeActiveScanRuns(
      (activeRuns) => {
        const current = activeRuns[0] || null;
        if (current) {
          renderProgressCard(current);
          setScanButtonsDisabled(true);
        } else if (!state.scanInFlight) {
          renderProgressCard(null);
          setScanButtonsDisabled(false);
        }
      },
      () => {}
    );
  }

  function stopActiveScanListener() {
    if (state.activeScanUnsub) {
      state.activeScanUnsub();
      state.activeScanUnsub = null;
    }
    renderProgressCard(null);
  }

  async function triggerScanRequest(mode, options = {}) {
    if (!state.authorized || state.scanInFlight) return;
    const rootId = state.activeScanRootId || state.roots[0]?.rootId || "primary";
    state.scanInFlight = true;
    setScanButtonsDisabled(true);

    if (mode === "curation") {
      hideScanNotice();
      renderProgressCard({
        mode: "curation",
        progress: { percent: 25, message: "Evaluating SHA-256 duplicates, root roles & rapid camera bursts…" },
      });
      try {
        const res = await catalog.analyzeLibraryCuration({});
        if (res.zones) state.zoneStats = res.zones;
        state.locationsDoc = null;
        const secs = ((res.elapsedMs || 0) / 1000).toFixed(1);
        showScanNotice(
          `<span><strong>Curation &amp; overlap analysis complete</strong> in ${esc(secs)}s · ${Number(res.duplicateGroupCount || 0).toLocaleString()} duplicate groups (${esc(formatBytes(res.duplicateExtraBytes || 0))} extra) · ${Number(res.burstProposalsDetected || 0)} burst proposals (${Number(res.newProposalsWritten || 0)} new)</span>`,
          "ok"
        );
        await loadPublicDashboard();
        await switchTab(state.activeTab);
      } catch (err) {
        showScanNotice(`<span>Curation analysis failed: ${esc(err.message)}</span>`, "err");
      } finally {
        state.scanInFlight = false;
        renderProgressCard(null);
        setScanButtonsDisabled(false);
      }
      return;
    }

    if (mode === "counts") {
      hideScanNotice();
      let stopRequested = false;
      let batchNum = 0;
      let firstBatch = true;
      let lastRes = null;
      const countsStartMs = Date.now();
      const resetFirst = Boolean(options.reset);

      renderProgressCard({
        mode: "counts",
        progress: { percent: 3, message: `Starting resumable count scan for root '${rootId}'…` },
      });
      try {
        while (!stopRequested) {
          batchNum += 1;
          const res = await catalog.refreshFolderCounts(rootId, {
            reset: firstBatch && resetFirst,
          });
          firstBatch = false;
          lastRes = res;

          if (res.status === "paused" || res.canResume) {
            const s = res.summary || {};
            const done = Number(s.foldersDone || 0);
            const total = Number(s.foldersTotal || 0);
            const left = Number(s.foldersRemaining || 0);
            const files = Number(s.totalFiles || 0);
            showScanNotice(
              `<span><strong>Count scan continuing</strong> · Batch #${batchNum} saved (${done.toLocaleString()}/${total.toLocaleString()} folders, ${left.toLocaleString()} left, ${files.toLocaleString()} files)</span>` +
                `<button type="button" id="btnStopCounts" class="secondary icon-btn">Stop after batch</button>`,
              "warn"
            );
            const stopBtn = document.getElementById("btnStopCounts");
            if (stopBtn) {
              stopBtn.addEventListener("click", () => {
                stopRequested = true;
                stopBtn.disabled = true;
                stopBtn.textContent = "Stopping…";
              });
            }
            continue;
          }
          break;
        }

        const totalSecs = ((Date.now() - countsStartMs) / 1000).toFixed(1);
        if (stopRequested && lastRes && (lastRes.status === "paused" || lastRes.canResume)) {
          const s = lastRes.summary || {};
          showScanNotice(
            `<span><strong>Count scan paused &amp; saved</strong> (${esc(totalSecs)}s) · ${Number(s.foldersDone || 0).toLocaleString()}/${Number(s.foldersTotal || 0).toLocaleString()} folders (${Number(s.foldersRemaining || 0).toLocaleString()} left)</span>` +
              `<button type="button" id="btnResumeCounts" class="icon-btn">Resume Counts</button>` +
              `<button type="button" id="btnResetCounts" class="secondary icon-btn">Start Fresh</button>`,
            "warn"
          );
          document
            .getElementById("btnResumeCounts")
            ?.addEventListener("click", () => triggerScanRequest("counts"));
          document
            .getElementById("btnResetCounts")
            ?.addEventListener("click", () => triggerScanRequest("counts", { reset: true }));
        } else if (lastRes) {
          if (lastRes.stats) state.stats = lastRes.stats;
          state.folders = [];
          updateReviewBadge();
          const s = lastRes.summary || {};
          showScanNotice(
            `<span><strong>Counts updated (${esc(rootId)})</strong> in ${esc(totalSecs)}s · ${Number(s.totalFiles || 0).toLocaleString()} files · ${Number(s.totalFolders || 0).toLocaleString()} folders · ${esc(formatBytes(s.totalBytes || 0))}</span>`,
            "ok"
          );
          await loadPublicDashboard();
          await switchTab(state.activeTab);
        }
      } catch (err) {
        showScanNotice(
          `<span>Count scan stopped: ${esc(err.message)} — progress was saved if a batch finished.</span>` +
            `<button type="button" id="btnResumeCounts" class="icon-btn">Resume Counts</button>` +
            `<button type="button" id="btnResetCounts" class="secondary icon-btn">Start Fresh</button>`,
          "err"
        );
        document
          .getElementById("btnResumeCounts")
          ?.addEventListener("click", () => triggerScanRequest("counts"));
        document
          .getElementById("btnResetCounts")
          ?.addEventListener("click", () => triggerScanRequest("counts", { reset: true }));
      } finally {
        state.scanInFlight = false;
        renderProgressCard(null);
        setScanButtonsDisabled(false);
      }
      return;
    }

    if (mode === "thumbnails-auto") {
      hideScanNotice();
      state.thumbAutoRunning = true;
      state.thumbStopRequested = false;
      let batchNum = 0;
      let totalCreated = 0;
      let totalCached = 0;
      let totalErrors = 0;
      let totalProcessed = 0;
      const autoStartMs = Date.now();

      try {
        while (!state.thumbStopRequested) {
          batchNum += 1;
          renderProgressCard({
            mode: "thumbnails",
            progress: {
              percent: Math.min(95, 5 + (batchNum % 10) * 9),
              message: `Auto batch #${batchNum} running · ${totalCreated.toLocaleString()} created, ${totalCached.toLocaleString()} cached, ${totalErrors.toLocaleString()} errors so far`,
            },
          });
          showScanNotice(
            `<span><strong>Auto-generating thumbnails</strong> · Batch #${batchNum} running · ${totalCreated.toLocaleString()} created, ${totalCached.toLocaleString()} cached, ${totalErrors.toLocaleString()} errors</span>` +
              `<button type="button" id="btnStopAutoThumbs" class="secondary icon-btn">Stop after batch</button>`,
            "warn"
          );
          const stopBtn = document.getElementById("btnStopAutoThumbs");
          if (stopBtn) {
            stopBtn.addEventListener("click", () => {
              state.thumbStopRequested = true;
              stopBtn.disabled = true;
              stopBtn.textContent = "Stopping…";
            });
          }

          const res = await catalog.backfillThumbnails({
            limit: 500,
            concurrency: 8,
            maxSeconds: 300,
          });
          const s = res.summary || {};
          totalCreated += Number(s.created || 0);
          totalCached += Number(s.cached || 0);
          totalErrors += Number(s.errors || 0);
          totalProcessed += Number(s.processed || 0);

          if (!res.canResume || res.status === "completed") break;
        }

        const totalSecs = ((Date.now() - autoStartMs) / 1000).toFixed(1);
        if (state.thumbStopRequested) {
          showScanNotice(
            `<span><strong>Stopped after batch #${batchNum}</strong> (${esc(totalSecs)}s) · ${totalCreated.toLocaleString()} created, ${totalCached.toLocaleString()} cached, ${totalErrors.toLocaleString()} errors</span>` +
              `<button type="button" id="btnResumeAutoThumbs" class="icon-btn">Resume Auto</button>`,
            "warn"
          );
          document
            .getElementById("btnResumeAutoThumbs")
            ?.addEventListener("click", () => triggerScanRequest("thumbnails-auto"));
        } else {
          showScanNotice(
            `<span><strong>All thumbnails complete</strong> in ${batchNum} batch${batchNum === 1 ? "" : "es"} (${esc(totalSecs)}s) · ${totalCreated.toLocaleString()} created, ${totalCached.toLocaleString()} cached, ${totalErrors.toLocaleString()} errors (${totalProcessed.toLocaleString()} processed)</span>`,
            "ok"
          );
        }
        await switchTab(state.activeTab);
      } catch (err) {
        showScanNotice(
          `<span>Auto thumbnail loop stopped at batch #${batchNum}: ${esc(err.message)} · ${totalCreated.toLocaleString()} created so far</span>` +
            `<button type="button" id="btnResumeAutoThumbs" class="secondary icon-btn">Resume Auto</button>`,
          "err"
        );
        document
          .getElementById("btnResumeAutoThumbs")
          ?.addEventListener("click", () => triggerScanRequest("thumbnails-auto"));
      } finally {
        state.thumbAutoRunning = false;
        state.thumbStopRequested = false;
        state.scanInFlight = false;
        renderProgressCard(null);
        setScanButtonsDisabled(false);
      }
      return;
    }

    if (mode === "thumbnails") {
      hideScanNotice();
      renderProgressCard({
        mode: "thumbnails",
        progress: { percent: 3, message: "Starting batch WebP thumbnail generator…" },
      });
      try {
        const res = await catalog.backfillThumbnails({
          limit: 500,
          concurrency: 8,
          maxSeconds: 300,
        });
        const s = res.summary || {};
        const secs = ((res.elapsedMs || 0) / 1000).toFixed(1);
        if (res.canResume || res.status === "paused") {
          showScanNotice(
            `<span><strong>Thumbnails batch saved</strong> in ${esc(secs)}s · ${Number(s.created || 0)} created, ${Number(s.cached || 0)} cached, ${Number(s.errors || 0)} errors</span>` +
              `<button type="button" id="btnResumeThumbs" class="secondary icon-btn">Next 500</button>` +
              `<button type="button" id="btnRunAllThumbs" class="icon-btn">Auto-run All</button>`,
            "warn"
          );
          document
            .getElementById("btnResumeThumbs")
            ?.addEventListener("click", () => triggerScanRequest("thumbnails"));
          document
            .getElementById("btnRunAllThumbs")
            ?.addEventListener("click", () => triggerScanRequest("thumbnails-auto"));
        } else {
          showScanNotice(
            `<span><strong>Thumbnails complete</strong> in ${esc(secs)}s · ${Number(s.created || 0)} created, ${Number(s.cached || 0)} cached, ${Number(s.errors || 0)} errors</span>`,
            "ok"
          );
        }
        await switchTab(state.activeTab);
      } catch (err) {
        showScanNotice(
          `<span>Thumbnail batch stopped: ${esc(err.message)}</span>` +
            `<button type="button" id="btnResumeThumbs" class="secondary icon-btn">Resume</button>`,
          "err"
        );
        document
          .getElementById("btnResumeThumbs")
          ?.addEventListener("click", () => triggerScanRequest("thumbnails"));
      } finally {
        state.scanInFlight = false;
        renderProgressCard(null);
        setScanButtonsDisabled(false);
      }
      return;
    }

    if (mode === "full-auto") {
      hideScanNotice();
      let stopRequested = false;
      let batchNum = 0;
      let totalScanned = 0;
      let totalSkipped = 0;
      let lastRes = null;
      const autoStartMs = Date.now();

      try {
        while (!stopRequested) {
          batchNum += 1;
          renderProgressCard({
            mode: "full",
            progress: {
              percent: Math.min(96, 4 + (batchNum % 10) * 9),
              message: `Auto metadata batch #${batchNum} running · ${totalScanned.toLocaleString()} scanned, ${totalSkipped.toLocaleString()} unchanged so far`,
            },
          });
          showScanNotice(
            `<span><strong>Auto-scanning metadata (${esc(rootId)})</strong> · Batch #${batchNum} running · ${totalScanned.toLocaleString()} scanned, ${totalSkipped.toLocaleString()} unchanged</span>` +
              `<button type="button" id="btnStopAutoScan" class="secondary icon-btn">Stop after batch</button>`,
            "warn"
          );
          const stopBtn = document.getElementById("btnStopAutoScan");
          if (stopBtn) {
            stopBtn.addEventListener("click", () => {
              stopRequested = true;
              stopBtn.disabled = true;
              stopBtn.textContent = "Stopping…";
            });
          }

          const res = await catalog.runMetadataScan({ rootId });
          lastRes = res;
          if (res.stats) state.stats = res.stats;
          const s = res.summary || {};
          totalScanned += Number(s.foldersScanned || 0);
          totalSkipped += Number(s.foldersSkipped || 0);

          if (res.status === "skipped" || (!res.canResume && res.status !== "paused")) {
            break;
          }
        }

        state.folders = [];
        updateReviewBadge();
        const totalSecs = ((Date.now() - autoStartMs) / 1000).toFixed(1);
        const s = (lastRes && lastRes.summary) || {};
        if (lastRes && lastRes.status === "skipped") {
          showScanNotice(
            `<span>A metadata scan for <strong>${esc(rootId)}</strong> is already running (e.g., background scheduler).</span>`,
            "warn"
          );
        } else if (stopRequested && lastRes && (lastRes.canResume || lastRes.status === "paused")) {
          showScanNotice(
            `<span><strong>Stopped after batch #${batchNum}</strong> (${esc(totalSecs)}s) · ${totalScanned.toLocaleString()} scanned, ${Number(s.foldersRemaining || 0).toLocaleString()} folders left</span>` +
              `<button type="button" id="btnResumeAutoScan" class="icon-btn">Resume Auto</button>` +
              `<button type="button" id="btnEnableBgScan" class="secondary icon-btn">Continue in Background</button>`,
            "warn"
          );
          document
            .getElementById("btnResumeAutoScan")
            ?.addEventListener("click", () => triggerScanRequest("full-auto"));
          document
            .getElementById("btnEnableBgScan")
            ?.addEventListener("click", async () => {
              await catalog.setBackgroundScanConfig(rootId, { autoBackgroundEnabled: true });
              showScanNotice(
                `<span><strong>Background auto-scan enabled (${esc(rootId)})</strong> — Cloud Scheduler resumes every 10 min even with this tab closed.</span>`,
                "ok"
              );
            });
        } else {
          showScanNotice(
            `<span><strong>Metadata scan complete (${esc(rootId)})</strong> in ${esc(totalSecs)}s across ${batchNum} batch${batchNum === 1 ? "" : "es"} · ${Number(s.totalFiles || 0).toLocaleString()} files · ${Number(s.years || 0)} years</span>`,
            "ok"
          );
        }
        await loadPublicDashboard();
        await switchTab(state.activeTab);
      } catch (err) {
        showScanNotice(
          `<span>Auto metadata scan stopped: ${esc(err.message)} — already-scanned folders were saved.</span>` +
            `<button type="button" id="btnResumeAutoScan" class="icon-btn">Resume Auto</button>`,
          "err"
        );
        document
          .getElementById("btnResumeAutoScan")
          ?.addEventListener("click", () => triggerScanRequest("full-auto"));
        await loadPublicDashboard().catch(() => {});
      } finally {
        state.scanInFlight = false;
        renderProgressCard(null);
        setScanButtonsDisabled(false);
      }
      return;
    }

    hideScanNotice();
    renderProgressCard({
      mode: "full",
      progress: {
        percent: 4,
        message: `Starting resumable per-folder metadata & tombstone scan for '${rootId}'…`,
      },
    });
    try {
      const res = await catalog.runMetadataScan({ rootId });
      if (res.stats) state.stats = res.stats;
      state.folders = [];
      updateReviewBadge();
      const s = res.summary || {};
      const secs = ((res.elapsedMs || 0) / 1000).toFixed(1);
      const tombNote = s.previouslyDeletedMatches
        ? ` · ${s.previouslyDeletedMatches} tombstone match(es)`
        : "";
      if (res.status === "skipped") {
        showScanNotice(
          `<span>A metadata scan for <strong>${esc(rootId)}</strong> is already running (e.g., background scheduler).</span>`,
          "warn"
        );
      } else if (res.status === "paused" || res.canResume) {
        showScanNotice(
          `<span><strong>Paused &amp; saved (${esc(rootId)})</strong> in ${esc(secs)}s · ${Number(s.foldersScanned || 0)} scanned, ${Number(s.foldersSkipped || 0)} unchanged, ${Number(s.foldersRemaining || 0)} left · ${Number(s.totalFiles || 0).toLocaleString()} files${esc(tombNote)}</span>` +
            `<button type="button" id="btnResumeScan" class="secondary icon-btn">Next Batch</button>` +
            `<button type="button" id="btnAutoScan" class="icon-btn">Auto-run All (Tab)</button>` +
            `<button type="button" id="btnEnableBgScan" class="secondary icon-btn">Continue in Background</button>`,
          "warn"
        );
        document
          .getElementById("btnResumeScan")
          ?.addEventListener("click", () => triggerScanRequest("full"));
        document
          .getElementById("btnAutoScan")
          ?.addEventListener("click", () => triggerScanRequest("full-auto"));
        document
          .getElementById("btnEnableBgScan")
          ?.addEventListener("click", async () => {
            await catalog.setBackgroundScanConfig(rootId, { autoBackgroundEnabled: true });
            showScanNotice(
              `<span><strong>Background auto-scan enabled (${esc(rootId)})</strong> — Cloud Scheduler resumes every 10 min even with this tab closed.</span>`,
              "ok"
            );
          });
      } else {
        showScanNotice(
          `<span><strong>Metadata scan ${esc(res.status || "done")} (${esc(rootId)})</strong> in ${esc(secs)}s · ${Number(s.foldersScanned || 0)} scanned, ${Number(s.foldersSkipped || 0)} unchanged · ${Number(s.totalFiles || 0).toLocaleString()} files · ${Number(s.years || 0)} years${esc(tombNote)}</span>`,
          res.status === "completed" ? "ok" : "warn"
        );
      }
      await loadPublicDashboard();
      await switchTab(state.activeTab);
    } catch (err) {
      showScanNotice(
        `<span>Metadata scan stopped: ${esc(err.message)} — already-scanned folders were saved.</span>` +
          `<button type="button" id="btnResumeScan" class="secondary icon-btn">Resume Scan</button>` +
          `<button type="button" id="btnAutoScan" class="icon-btn">Auto-run All</button>`,
        "err"
      );
      document
        .getElementById("btnResumeScan")
        ?.addEventListener("click", () => triggerScanRequest("full"));
      document
        .getElementById("btnAutoScan")
        ?.addEventListener("click", () => triggerScanRequest("full-auto"));
      await loadPublicDashboard().catch(() => {});
    } finally {
      state.scanInFlight = false;
      renderProgressCard(null);
      setScanButtonsDisabled(false);
    }
  }

  async function refreshAllData() {
    if (btnQuickRefresh) {
      btnQuickRefresh.disabled = true;
      btnQuickRefresh.textContent = "Refreshing…";
    }
    try {
      state.folders = [];
      state.zoneStats = null;
      state.locationsDoc = null;
      state.roots = await catalog.fetchScanRoots().catch(() => []);
      syncRootSelector();
      await loadPublicDashboard();
      if (state.authorized) {
        state.zoneStats = await catalog.fetchZoneStats().catch(() => null);
        await switchTab(state.activeTab);
        const s = state.stats;
        if (s) {
          const t = new Date().toLocaleTimeString();
          showScanNotice(
            `<span>Refreshed at ${esc(t)} · ${(s.totalFiles ?? 0).toLocaleString()} files · ${(s.totalFolders ?? 0).toLocaleString()} folders · ${esc(formatBytes(s.totalBytes ?? 0))}</span>`,
            "ok"
          );
        }
      }
    } catch (err) {
      showScanNotice(`<span>Refresh failed: ${esc(err.message)}</span>`, "err");
    } finally {
      if (btnQuickRefresh) {
        btnQuickRefresh.disabled = false;
        btnQuickRefresh.textContent = "Refresh";
      }
    }
  }

  btnQuickRefresh?.addEventListener("click", refreshAllData);
  btnQuickCounts?.addEventListener("click", () => triggerScanRequest("counts"));
  btnQuickFull?.addEventListener("click", () => triggerScanRequest("full"));

  // --- Technical File Inspector & Safe Actions Drawer ---

  async function showFileDetail(driveFileId) {
    openDrawer("Loading file…", `<p class="muted">Fetching details…</p>`);
    try {
      if (!state.folders.length) state.folders = await catalog.fetchFolders();
      if (!state.roots.length) {
        state.roots = await catalog.fetchScanRoots();
        syncRootSelector();
      }
      const f = await catalog.fetchFileById(driveFileId);
      if (!f) {
        openDrawer("Not found", `<p class="muted">No record for ${esc(driveFileId)}.</p>`);
        return;
      }
      const photo =
        f.photoId && f.photoId !== f.driveFileId
          ? await catalog.fetchPhotoById(f.photoId)
          : null;

      let gpsHtml = `<span class="muted">None</span>`;
      if (f.gps && typeof f.gps.lat === "number" && typeof f.gps.lng === "number") {
        const lat = f.gps.lat.toFixed(6);
        const lng = f.gps.lng.toFixed(6);
        const alt = f.gps.alt !== undefined ? `, alt ${Number(f.gps.alt).toFixed(1)}m` : "";
        const gmap = `https://www.google.com/maps?q=${encodeURIComponent(`${f.gps.lat},${f.gps.lng}`)}`;
        const osm = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(f.gps.lat)}&mlon=${encodeURIComponent(f.gps.lng)}#map=15/${encodeURIComponent(f.gps.lat)}/${encodeURIComponent(f.gps.lng)}`;
        gpsHtml = `<span class="mono">${esc(lat)}, ${esc(lng)}${esc(alt)}</span><br/><a href="${gmap}" target="_blank" rel="noopener">Google Maps</a> &middot; <a href="${osm}" target="_blank" rel="noopener">OpenStreetMap</a>`;
      }

      const versionsHtml =
        Array.isArray(f.versions) && f.versions.length
          ? `<pre class="json-box">${esc(JSON.stringify(f.versions, null, 2))}</pre>`
          : `<p class="muted" style="font-size:0.82rem;">Single observed version (v${esc(f.currentVersion ?? 1)}).</p>`;

      const folderMoveOpts = state.folders
        .filter((fl) => (fl.folderId || fl.id) !== f.parentId)
        .map(
          (fl) =>
            `<option value="${esc(fl.folderId || fl.id)}" data-rel="${esc(fl.relPath || "")}">[${fl.rootRole === "canonical" ? "Curated" : "RAW"}] ${esc(fl.relPath || "(root)")}</option>`
        )
        .join("");

      const canonicalRoot = state.roots.find((r) => r.role === "canonical");
      const defaultRefinedDir = f.takenAt && /^\d{4}-\d{2}/.test(f.takenAt)
        ? `${f.takenAt.slice(0, 4)}/${f.takenAt.slice(0, 7)}`
        : f.year
        ? String(f.year)
        : "unsorted";

      const manual = f.manual || {};
      const effectiveTitle = manual.title || f.name || driveFileId;
      const { previewUrl, viewUrl: driveUrl } = catalog.getDriveUrls(driveFileId);
      const isImage = String(f.mimeType || "").startsWith("image/");
      const pick = f.pickStatus || "neutral";
      const rating = Number(f.rating || 0);

      const previewHtml = isImage
        ? `
        <div id="previewSlot" class="preview-box">
          <div id="thumbStatus" class="muted" style="font-size:0.82rem;">Loading WebP thumbnail…</div>
          <div class="item-row" style="width:100%;font-size:0.78rem;flex-wrap:wrap;gap:0.4rem;">
            <button id="btnToggleDriveEmbed" class="secondary" type="button" style="font-size:0.74rem;padding:0.22rem 0.55rem;">Load Drive embed</button>
            <a href="${esc(driveUrl)}" target="_blank" rel="noopener">Open in Google Drive</a>
          </div>
        </div>`
        : `
        <div id="previewSlot" class="preview-box">
          <iframe src="${esc(previewUrl)}" title="${esc(effectiveTitle)}" class="preview-iframe" loading="lazy" allow="autoplay"></iframe>
          <div class="item-row" style="width:100%;font-size:0.78rem;">
            <span class="muted">Google Drive preview</span>
            <a href="${esc(driveUrl)}" target="_blank" rel="noopener">Open in Google Drive</a>
          </div>
        </div>`;

      const tombAlertHtml = f.previouslyDeleted
        ? `<div class="banner err">
             <strong>Previously Deleted Reappearance:</strong> SHA-256 matches tombstone (${esc(f.tombstoneMatch?.reasonCode || "deleted")} on ${esc(formatTimestamp(f.tombstoneMatch?.deletedAt))}${f.tombstoneMatch?.originalRelPath ? ` from <code>${esc(f.tombstoneMatch.originalRelPath)}</code>` : ""}).
           </div>`
        : "";

      const deleteReasonOpts = DELETE_REASONS.map(
        (r) => `<option value="${esc(r.code)}">${esc(r.label)}</option>`
      ).join("");

      openDrawer(
        effectiveTitle,
        `
        ${tombAlertHtml}
        ${previewHtml}
        <div class="chip-row">
          ${stateBadge(f.state)}
          ${roleBadge(f.rootRole)}
          <span class="badge info">${esc(f.ext || f.mimeType || "")}</span>
          ${f.hasGps ? `<span class="badge ok">GPS</span>` : ""}
          ${f.stackId ? `<span class="badge info">⧉ Stack ${f.isStackPrimary ? "(Winner)" : ""}</span>` : ""}
          ${manual.title || manual.notes || manual.takenAt ? `<span class="badge warn">Manual override</span>` : ""}
        </div>

        <div class="kv-grid">
          <div class="kv-key">Zone / Root</div><div class="kv-val mono">${esc(f.scanRootId || "primary")} (${esc(f.rootRole || "staging")})</div>
          <div class="kv-key">Relative Path</div><div class="kv-val mono">${esc(f.relPath)}</div>
          <div class="kv-key">Drive File ID</div><div class="kv-val mono">${esc(f.driveFileId)}</div>
          <div class="kv-key">Logical Photo ID</div><div class="kv-val mono">${esc(f.photoId)}</div>
          <div class="kv-key">SHA-256</div><div class="kv-val mono">${esc(f.sha256 || "—")}</div>
          <div class="kv-key">Size</div><div class="kv-val">${esc(formatBytes(f.sizeBytes))}</div>
          <div class="kv-key">Dimensions</div><div class="kv-val">${f.width && f.height ? esc(`${f.width} × ${f.height}`) : "—"}</div>
          <div class="kv-key">Captured</div><div class="kv-val">${esc(f.takenAt || "—")} <span class="muted">(${esc(f.takenAtSource || "unknown")})</span></div>
          <div class="kv-key">Camera</div><div class="kv-val">${esc([f.cameraMake, f.cameraModel].filter(Boolean).join(" ") || "—")}</div>
          <div class="kv-key">GPS (private)</div><div class="kv-val">${gpsHtml}</div>
        </div>

        <div class="action-box">
          <div class="section-heading" style="margin-bottom:0.2rem;">
            <span>Curation &amp; Manual Overrides</span>
            <span class="muted" style="font-size:0.72rem;">Originals stay byte-immutable</span>
          </div>
          <form id="manualMetaForm" class="form-stack">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem;">
              <div class="form-field">
                <label for="metaPick">Export Pick Status</label>
                <select id="metaPick">
                  <option value="neutral" ${pick === "neutral" ? "selected" : ""}>Neutral</option>
                  <option value="pick" ${pick === "pick" ? "selected" : ""}>✓ Pick (Export)</option>
                  <option value="reject" ${pick === "reject" ? "selected" : ""}>✕ Reject</option>
                </select>
              </div>
              <div class="form-field">
                <label for="metaRating">Star Rating (0–5)</label>
                <select id="metaRating">
                  ${[0, 1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${rating === n ? "selected" : ""}>${n === 0 ? "Unrated (0)" : "★".repeat(n) + ` (${n})`}</option>`).join("")}
                </select>
              </div>
            </div>
            <div class="form-field">
              <label for="metaTitle">Title override</label>
              <input id="metaTitle" type="text" value="${esc(manual.title || "")}" placeholder="Optional display title" />
            </div>
            <div class="form-field">
              <label for="metaTags">Tags (comma-separated — use 'export', 'icloud', 'gphotos')</label>
              <input id="metaTags" type="text" value="${esc((f.tags || []).join(", "))}" placeholder="family, vacation, export" />
            </div>
            <div class="form-field">
              <label for="metaCategories">Categories (comma-separated)</label>
              <input id="metaCategories" type="text" value="${esc((f.categories || []).join(", "))}" placeholder="archive, favorite" />
            </div>
            <div class="form-field">
              <label for="metaTakenAt">Captured date override (ISO-8601)</label>
              <input id="metaTakenAt" type="text" value="${esc(manual.takenAt || "")}" placeholder="2025-07-14T19:42:08" />
            </div>
            <div class="form-field">
              <label for="metaNotes">Notes / diary entry</label>
              <textarea id="metaNotes" placeholder="Optional personal notes">${esc(manual.notes || "")}</textarea>
            </div>
            <div class="item-row">
              <button type="submit">Save curation &amp; overrides</button>
              <span id="metaSaveMsg" class="muted" style="font-size:0.78rem;"></span>
            </div>
          </form>
        </div>

        <div class="action-box">
          <div class="section-heading" style="margin-bottom:0.2rem;">
            <span>Safe Preservation &amp; Drive Actions (ADR-0008)</span>
            <span class="muted" style="font-size:0.72rem;">Review → Operations</span>
          </div>

          ${
            canonicalRoot && f.rootRole !== "canonical" && f.state === "present"
              ? `<div class="form-field">
                   <label for="promoteRelDirInput">Promote to Curated (${esc(canonicalRoot.label || "curated")}) folder path</label>
                   <div style="display:flex;gap:0.45rem;">
                     <input id="promoteRelDirInput" type="text" value="${esc(defaultRefinedDir)}" placeholder="e.g. 2024/2024-07 Vacation" />
                     <button id="btnQueuePromote" class="ok-btn" type="button">Queue Promote</button>
                   </div>
                 </div>`
              : ""
          }

          <div class="chip-row">
            ${f.state === "present" ? `<button id="btnQueueQuarantine" class="warn-btn" type="button">Queue Quarantine</button>` : ""}
            ${
              f.state === "quarantined" || f.state === "missing"
                ? `<div style="display:flex;gap:0.4rem;flex-wrap:wrap;width:100%;">
                     <select id="purgeReasonSelect" style="flex:1;">${deleteReasonOpts}</select>
                     <button id="btnQueuePurge" class="err-btn" type="button">${f.state === "quarantined" ? "Move to _to_purge + Tombstone" : "Record Deletion Tombstone"}</button>
                   </div>`
                : ""
            }
          </div>

          ${
            folderMoveOpts && f.state === "present"
              ? `<div class="form-field">
                   <label for="moveTargetSelect">Move to existing folder</label>
                   <div style="display:flex;gap:0.45rem;">
                     <select id="moveTargetSelect">${folderMoveOpts}</select>
                     <button id="btnQueueMove" class="secondary" type="button">Queue Move</button>
                   </div>
                 </div>`
              : ""
          }

          ${
            f.state === "present"
              ? `<div class="form-field">
                   <label for="renameInput">Rename file</label>
                   <div style="display:flex;gap:0.45rem;">
                     <input id="renameInput" type="text" value="${esc(f.name || "")}" />
                     <button id="btnQueueRename" class="secondary" type="button">Queue Rename</button>
                   </div>
                 </div>`
              : ""
          }
          <div id="opActionMsg" class="muted" style="font-size:0.78rem;"></div>
        </div>

        ${photo ? `<div><div class="section-heading">Logical Photo Record</div><pre class="json-box">${esc(JSON.stringify(photo, null, 2))}</pre></div>` : ""}
        <div>
          <div class="section-heading">Version History (v${esc(f.currentVersion ?? 1)})</div>
          ${versionsHtml}
        </div>`
      );

      drawerBackdrop.dataset.activeFileId = driveFileId;
      const thumbSlotStillOpen = (expectedId) =>
        !drawerBackdrop.classList.contains("hidden") &&
        drawerBackdrop.dataset.activeFileId === expectedId;

      if (isImage) {
        const previewSlot = document.getElementById("previewSlot");
        const thumbStatus = document.getElementById("thumbStatus");
        const embedBtn = document.getElementById("btnToggleDriveEmbed");

        const showDriveEmbed = (reason) => {
          if (!previewSlot) return;
          previewSlot.innerHTML = `
            <iframe src="${esc(previewUrl)}" title="${esc(effectiveTitle)}" class="preview-iframe" loading="lazy" allow="autoplay"></iframe>
            <div class="item-row" style="width:100%;font-size:0.78rem;">
              <span class="muted">${esc(reason || "Google Drive preview")}</span>
              <a href="${esc(driveUrl)}" target="_blank" rel="noopener">Open in Google Drive</a>
            </div>`;
        };
        embedBtn?.addEventListener("click", () => showDriveEmbed());

        (async () => {
          try {
            const thumb = await catalog.getThumbnailUrl(f, { generateIfMissing: true });
            if (!thumb || !thumb.url || !previewSlot || !thumbSlotStillOpen(driveFileId)) return;
            const img = document.createElement("img");
            img.src = thumb.url;
            img.alt = effectiveTitle;
            img.className = "thumb-img";
            img.loading = "eager";
            if (thumbStatus) thumbStatus.replaceWith(img);
            f.thumbPath = thumb.thumbPath;
            f.thumbStatus = "ready";
            const rowItem = state.files.items.find((it) => (it.driveFileId || it.id) === driveFileId);
            if (rowItem) {
              rowItem.thumbPath = thumb.thumbPath;
              rowItem.thumbStatus = "ready";
            }
          } catch (err) {
            if (!thumbSlotStillOpen(driveFileId)) return;
            showDriveEmbed(`Thumbnail unavailable (${err.message || "error"}) — showing Drive embed`);
          }
        })();
      }

      document.getElementById("manualMetaForm")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = document.getElementById("metaSaveMsg");
        msg.textContent = "Saving…";
        try {
          const patch = await catalog.updateFileManualMetadata(driveFileId, {
            pickStatus: document.getElementById("metaPick").value,
            rating: Number(document.getElementById("metaRating").value),
            tags: parseTagList(document.getElementById("metaTags").value),
            categories: parseTagList(document.getElementById("metaCategories").value),
            manual: {
              title: document.getElementById("metaTitle").value,
              notes: document.getElementById("metaNotes").value,
              takenAt: document.getElementById("metaTakenAt").value,
            },
          });
          const rowItem = state.files.items.find((it) => (it.driveFileId || it.id) === driveFileId);
          if (rowItem) Object.assign(rowItem, patch);
          msg.textContent = "Saved.";
          if (state.activeTab === "library") drawLibraryView();
        } catch (err) {
          msg.textContent = `Error: ${err.message}`;
        }
      });

      const opMsg = document.getElementById("opActionMsg");
      const queueCommon = {
        driveFileId: f.driveFileId || f.id,
        fromRootId: f.scanRootId || "primary",
        fromRootRole: f.rootRole || "staging",
        fromState: f.state || "present",
        fromParentId: f.parentId || "",
        fromRelPath: f.relPath || "",
        fromName: f.name || "",
        sizeBytes: f.sizeBytes || 0,
        expectedSha256: f.sha256 || null,
        requestedBy: auth.currentUser?.email || null,
      };

      document.getElementById("btnQueuePromote")?.addEventListener("click", async () => {
        if (!canonicalRoot) return;
        const relDir = (document.getElementById("promoteRelDirInput")?.value || "").trim().replace(/^\/+|\/+$/g, "");
        opMsg.textContent = "Queuing promote…";
        try {
          const op = await catalog.queueOperation({
            ...queueCommon,
            type: "promote",
            status: "pending",
            targetRootId: canonicalRoot.rootId || canonicalRoot.id,
            targetRootFolderId: canonicalRoot.driveFolderId,
            targetRelDir: relDir,
            targetRelPath: relDir ? `${relDir}/${f.name}` : f.name,
            reason: `Promote from ${f.scanRootId || "RAW"} to Curated (${relDir || "root"})`,
          });
          opMsg.textContent = `Queued promote op ${op.id} (approve in Review → Operations).`;
        } catch (err) {
          opMsg.textContent = `Error: ${err.message}`;
        }
      });

      document.getElementById("btnQueueQuarantine")?.addEventListener("click", async () => {
        opMsg.textContent = "Queuing…";
        try {
          const op = await catalog.queueOperation({
            ...queueCommon,
            type: "quarantine",
            status: "pending",
            reason: "Queued from Library Inspector",
          });
          opMsg.textContent = `Queued quarantine op ${op.id} (approve in Review → Operations).`;
        } catch (err) {
          opMsg.textContent = `Error: ${err.message}`;
        }
      });

      document.getElementById("btnQueuePurge")?.addEventListener("click", async () => {
        const reasonCode = document.getElementById("purgeReasonSelect")?.value || "unwanted";
        const opType = f.state === "quarantined" ? "purge_quarantined" : "mark_deleted";
        opMsg.textContent = "Queuing tombstone + _to_purge…";
        try {
          const op = await catalog.queueOperation({
            ...queueCommon,
            type: opType,
            status: "pending",
            reasonCode,
            reason: `Permanent removal (${reasonCode})`,
          });
          opMsg.textContent = `Queued ${opType} op ${op.id} (approve in Review → Operations).`;
        } catch (err) {
          opMsg.textContent = `Error: ${err.message}`;
        }
      });

      document.getElementById("btnQueueMove")?.addEventListener("click", async () => {
        const sel = document.getElementById("moveTargetSelect");
        const opt = sel.options[sel.selectedIndex];
        const targetRel = opt.dataset.rel ? `${opt.dataset.rel}/${f.name}` : f.name;
        opMsg.textContent = "Queuing…";
        try {
          const op = await catalog.queueOperation({
            ...queueCommon,
            type: "move",
            status: "pending",
            targetParentId: sel.value,
            targetRelPath: targetRel,
            reason: "Queued move from Library",
          });
          opMsg.textContent = `Queued move op ${op.id} (approve in Review → Operations).`;
        } catch (err) {
          opMsg.textContent = `Error: ${err.message}`;
        }
      });

      document.getElementById("btnQueueRename")?.addEventListener("click", async () => {
        const newName = document.getElementById("renameInput").value.trim();
        if (!newName || newName === f.name) {
          opMsg.textContent = "Enter a different filename first.";
          return;
        }
        opMsg.textContent = "Queuing…";
        try {
          const parentDir = (f.relPath || "").includes("/")
            ? f.relPath.slice(0, f.relPath.lastIndexOf("/"))
            : "";
          const op = await catalog.queueOperation({
            ...queueCommon,
            type: "rename",
            status: "pending",
            targetName: newName,
            targetRelPath: parentDir ? `${parentDir}/${newName}` : newName,
            reason: "Queued rename from Library",
          });
          opMsg.textContent = `Queued rename op ${op.id} (approve in Review → Operations).`;
        } catch (err) {
          opMsg.textContent = `Error: ${err.message}`;
        }
      });
    } catch (err) {
      openDrawer("Error", `<div class="banner err">${esc(err.message)}</div>`);
    }
  }

  // --- Tab 1: Library (Visual Grid + Lightbox + Multi-Select Bulk Curation + Table) ---

  async function loadFilesPage(append = false) {
    if (!append) {
      state.files.items = [];
      state.files.cursor = null;
      state.library.checkedIds.clear();
    }
    const effectiveRole = state.files.filterRole || state.activeZone;
    const res = await catalog.fetchFiles({
      parentId: state.files.filterParent,
      year: state.files.filterYear,
      state: state.files.filterState,
      rootRole: effectiveRole,
      curationFilter: state.files.filterCuration,
      cursor: append ? state.files.cursor : null,
      pageSize: 50,
    });
    state.files.items = append ? state.files.items.concat(res.items) : res.items;
    state.files.cursor = res.nextCursor;
    drawLibraryView();
  }

  function buildHighlightsStripHtml(items) {
    if (!state.library.showHighlights || !items.length) return "";
    const withThumbs = items.filter((x) => x.state === "present" && x.thumbStatus === "ready" && x.thumbPath);
    const pool = withThumbs.length >= 4 ? withThumbs : items.filter((x) => x.state === "present");
    if (!pool.length) return "";
    const offset = (state.library.highlightSeed * 7) % pool.length;
    const picks = [];
    const seen = new Set();
    for (let i = 0; i < pool.length && picks.length < 8; i++) {
      const cand = pool[(offset + i * Math.max(1, Math.floor(pool.length / 8))) % pool.length];
      const cid = cand.driveFileId || cand.id;
      if (seen.has(cid)) continue;
      seen.add(cid);
      picks.push(cand);
    }
    return `
      <div class="panel" style="padding:0.8rem 0.95rem;margin-bottom:0.9rem;">
        <div class="item-row" style="margin-bottom:0.55rem;">
          <strong style="font-size:0.86rem;">Rediscover Photos${withThumbs.length ? "" : ` <span class="muted" style="font-weight:400;font-size:0.76rem;">(generate thumbnails for richer previews)</span>`}</strong>
          <button type="button" class="secondary icon-btn" id="btnShuffleHighlights">Shuffle ↻</button>
        </div>
        <div class="highlights-strip">
          ${picks
            .map((f) => {
              const fid = f.driveFileId || f.id;
              const thumb =
                f.thumbStatus === "ready" && f.thumbPath
                  ? `<span data-thumb-path="${esc(f.thumbPath)}">${esc((f.ext || "img").slice(0, 4))}</span>`
                  : `<span style="font-size:0.72rem;">📷 ${esc((f.ext || "img").toUpperCase().slice(0, 4))}</span>`;
              return `
                <div class="highlight-card" data-open-lightbox="${esc(fid)}">
                  <div class="highlight-card-img">${thumb}</div>
                  <div class="highlight-card-meta">
                    <div class="truncate" style="font-weight:600;">${esc(f.manual?.title || f.name)}</div>
                    <div class="muted">${esc((f.takenAt || "").slice(0, 10) || "Undated")}</div>
                  </div>
                </div>`;
            })
            .join("")}
        </div>
      </div>`;
  }

  function buildLibraryOverviewHtml() {
    const isUnfiltered =
      !state.files.filterParent &&
      !state.files.filterYear &&
      !state.files.filterCuration &&
      state.files.filterState === "all";
    if (!isUnfiltered || !state.folders.length) return "";

    const analysis = classifyLibraryEventFolders(
      state.folders,
      state.eventCuration.draftsByFolderId
    );
    const { summary, events } = analysis;
    const base = state.stats || {};
    const zoneData = state.zoneStats?.zones?.[state.activeZone] || null;
    const overlap = state.zoneStats?.overlap || null;
    const totalFiles = Number(zoneData?.totalFiles ?? base.totalFiles ?? 0);
    const totalBytes = Number(zoneData?.totalBytes ?? base.totalBytes ?? 0);
    const uniqueInZone =
      state.activeZone === "canonical"
        ? Number(zoneData?.multiplicity?.unique ?? overlap?.canonicalUniqueSha ?? zoneData?.totalPhotos ?? totalFiles)
        : Number(zoneData?.multiplicity?.unique ?? overlap?.stagingUniqueSha ?? zoneData?.totalPhotos ?? totalFiles);
    const totalUniqueDb = Number(overlap?.combinedUniqueSha ?? overlap?.stagingUniqueSha ?? uniqueInZone);
    const unimportedCount = Number(overlap?.rawOnlyCount ?? 0);
    const hasGps = Number(zoneData?.hasGpsCount ?? base.hasGpsCount ?? 0);
    const gpsPct = totalFiles ? Math.round((hasGps / totalFiles) * 100) : 0;

    const onThisDay = findOnThisDayEvents(events);
    const recentEvents = events
      .filter((e) => e.totalFiles > 0 && !e.isYearCollection)
      .slice()
      .sort((a, b) => String(b.dateStart || b.year || "").localeCompare(String(a.dateStart || a.year || "")))
      .slice(0, 8);

    const activeYears = sortLibraryYears(
      analysis.years.filter((y) => y.totalFiles > 0 || y.eventCount > 0 || (y.yearCollectionCount || 0) > 0),
      state.library.yearSort || "year_desc"
    );
    const yearsSelectorHtml = activeYears.length
      ? `<div class="panel" style="padding:0.8rem 0.95rem;margin-bottom:0.9rem;">
           <div class="item-row" style="margin-bottom:0.55rem;flex-wrap:wrap;gap:0.4rem;">
             <strong style="font-size:0.86rem;">Browse by Year (${activeYears.length})</strong>
             <div class="scale-toggle" role="group" aria-label="Sort years">
               <button type="button" class="scale-btn ${(state.library.yearSort || "year_desc") === "year_desc" ? "active" : ""}" data-lib-year-sort="year_desc">Year</button>
               <button type="button" class="scale-btn ${state.library.yearSort === "events_desc" ? "active" : ""}" data-lib-year-sort="events_desc">Events</button>
               <button type="button" class="scale-btn ${state.library.yearSort === "pictures_desc" ? "active" : ""}" data-lib-year-sort="pictures_desc">Pictures</button>
             </div>
           </div>
           <div class="lib-year-grid">
             ${activeYears
               .map(
                 (y) => `<button type="button" class="lib-year-card" data-lib-select-year="${esc(y.year)}" title="Open photos from ${esc(y.year)}">
                   <span class="lib-year-num mono">${esc(y.year)}</span>
                   <span class="lib-year-meta">${Number(y.eventCount || 0)} event${y.eventCount === 1 ? "" : "s"}${y.yearCollectionCount ? ` · ${y.yearCollectionCount} coll.` : ""}</span>
                   <span class="lib-year-photos">${Number(y.totalFiles || 0).toLocaleString()} pics</span>
                 </button>`
               )
               .join("")}
           </div>
         </div>`
      : "";

    const renderEventCard = (e) => `
      <article class="event-strip-card" data-open-event-folder="${esc(e.folderId)}" title="${esc(e.relPath)}">
        <div class="event-strip-date">${esc(e.dateStart || e.year)}</div>
        <div class="event-strip-title">${esc(e.title)}</div>
        <div class="event-strip-meta">
          <span>${e.totalFiles.toLocaleString()} photos</span>
          ${e.location ? `<span>📍 ${esc(e.location)}</span>` : ""}
          ${e.people.length ? `<span>👥 ${e.people.length}</span>` : ""}
          ${e.readmeStatus === "ready" ? `<span class="badge ok" style="font-size:0.62rem;">README</span>` : ""}
        </div>
      </article>`;

    const otdHtml = onThisDay.length
      ? `<div class="panel" style="padding:0.8rem 0.95rem;margin-bottom:0.9rem;">
           <div class="item-row" style="margin-bottom:0.55rem;">
             <strong style="font-size:0.86rem;">On This Day (${onThisDay.length} event${onThisDay.length === 1 ? "" : "s"})</strong>
             <button type="button" class="secondary icon-btn" data-jump-tab="events">Open Events</button>
           </div>
           <div class="event-strip">${onThisDay.slice(0, 8).map(renderEventCard).join("")}</div>
         </div>`
      : "";

    const recentHtml = recentEvents.length
      ? `<div class="panel" style="padding:0.8rem 0.95rem;margin-bottom:0.9rem;">
           <div class="item-row" style="margin-bottom:0.55rem;">
             <strong style="font-size:0.86rem;">Recent Events</strong>
             <div class="chip-row">
               <button type="button" class="secondary icon-btn" data-jump-tab="events">Curate Events (${summary.totalEvents})</button>
               <button type="button" class="secondary icon-btn" data-jump-tab="stats">Event Stats</button>
             </div>
           </div>
           <div class="event-strip">${recentEvents.map(renderEventCard).join("")}</div>
         </div>`
      : "";

    return `
      <section class="lib-hero" aria-label="Library overview">
        <div class="lib-hero-top">
          <div>
            <div class="lib-hero-title">Photo Archive Overview</div>
            <div class="lib-hero-sub">
              <strong>${summary.totalEvents.toLocaleString()}</strong> events
              (<strong>${summary.singleDayEventCount.toLocaleString()}</strong> single-day &middot;
              <strong>${summary.multiDayEventCount.toLocaleString()}</strong> multi-day)
              ${summary.yearCollectionCount ? `&middot; <strong>${summary.yearCollectionCount.toLocaleString()}</strong> year collections` : ""}
              across <strong>${summary.nonEmptyYears}</strong> active years &middot;
              ${summary.readmeReadyCount.toLocaleString()} with <span class="mono">README.md</span>
            </div>
          </div>
          <div class="chip-row">
            <button type="button" class="icon-btn" data-jump-tab="events">Events (${summary.totalEvents})</button>
            <button type="button" class="secondary icon-btn" data-jump-tab="places">Places Map</button>
            <button type="button" class="secondary icon-btn" data-jump-tab="folders">Folders</button>
            <button type="button" class="secondary icon-btn" data-jump-tab="stats">Stats</button>
          </div>
        </div>
        <div class="lib-stat-pills">
          <div class="lib-stat-pill">
            <span class="lib-stat-pill-label">${esc(state.activeZone === "canonical" ? "Imported (Library)" : "Sources / RAW")}</span>
            <span class="lib-stat-pill-val">${uniqueInZone.toLocaleString()}</span>
            <span class="lib-stat-pill-sub">${totalFiles.toLocaleString()} files · ${esc(formatBytes(totalBytes))}</span>
          </div>
          ${
            overlap
              ? `<button type="button" class="lib-stat-pill" data-jump-tab="stats">
                   <span class="lib-stat-pill-label">Total Unique (All)</span>
                   <span class="lib-stat-pill-val">${totalUniqueDb.toLocaleString()}</span>
                   <span class="lib-stat-pill-sub">${unimportedCount.toLocaleString()} not yet imported</span>
                 </button>`
              : ""
          }
          <button type="button" class="lib-stat-pill" data-jump-tab="events">
            <span class="lib-stat-pill-label">Events</span>
            <span class="lib-stat-pill-val">${summary.totalEvents.toLocaleString()}</span>
            <span class="lib-stat-pill-sub">${summary.singleDayEventCount} single · ${summary.multiDayEventCount} multi-day${summary.yearCollectionCount ? ` · ${summary.yearCollectionCount} coll.` : ""}</span>
          </button>
          <button type="button" class="lib-stat-pill" data-jump-tab="events" data-ev-preset="missing_geo">
            <span class="lib-stat-pill-label">Events Geotagged</span>
            <span class="lib-stat-pill-val">${summary.geotaggedCount.toLocaleString()}</span>
            <span class="lib-stat-pill-sub">${summary.missingGeoCount} missing · ${gpsPct}% photo GPS</span>
          </button>
          <button type="button" class="lib-stat-pill" data-jump-tab="events" data-ev-preset="missing_people">
            <span class="lib-stat-pill-label">Events w/ People</span>
            <span class="lib-stat-pill-val">${summary.withPeopleCount.toLocaleString()}</span>
            <span class="lib-stat-pill-sub">${summary.missingPeopleCount} missing people</span>
          </button>
        </div>
      </section>
      ${yearsSelectorHtml}
      ${otdHtml}
      ${recentHtml}`;
  }

  function drawLibraryView() {
    const zoneLabel = state.activeZone === "canonical" ? "LIBRARY" : "RAW";
    const zoneFolders = state.folders.filter(
      (f) => resolveEffectiveRootRole(f.relPath || "", f.rootRole || "staging") === state.activeZone
    );
    const folderOpts = zoneFolders
      .map(
        (f) =>
          `<option value="${esc(f.folderId || f.id)}" ${state.files.filterParent === (f.folderId || f.id) ? "selected" : ""}>${esc(f.relPath || "(root)")} (${f.directFileCount ?? 0})</option>`
      )
      .join("");

    const years = Object.keys(state.stats?.byYear || {})
      .filter((y) => y !== "unknown")
      .sort()
      .reverse();
    const yearOpts = years
      .map(
        (y) =>
          `<option value="${esc(y)}" ${state.files.filterYear === y ? "selected" : ""}>${esc(y)}</option>`
      )
      .join("");

    const promptHtml =
      state.stats && !hasYearData(state.stats)
        ? `<div class="prompt-strip">
             <span>Years taken &amp; camera details haven't been indexed yet.</span>
             <button class="icon-btn" type="button" data-trigger-scan="full">Scan Metadata &amp; Years</button>
           </div>`
        : "";

    const { visibleItems, stackCountsById } = collapseBurstStacksForGrid(state.files.items, {
      collapseStacks: state.library.collapseStacks,
    });

    const checkedCount = state.library.checkedIds.size;
    const canonicalRoot = state.roots.find((r) => r.role === "canonical");

    const bulkBarHtml =
      checkedCount > 0
        ? `<div class="bulk-bar">
             <strong style="font-size:0.82rem;">${checkedCount} selected:</strong>
             <button type="button" class="ok-btn icon-btn" data-bulk-pick="pick">✓ Pick</button>
             <button type="button" class="err-btn icon-btn" data-bulk-pick="reject">✕ Reject</button>
             <button type="button" class="secondary icon-btn" data-bulk-pick="neutral">Clear Flag</button>
             <select id="bulkStarSelect" style="padding:0.28rem 0.5rem;font-size:0.78rem;">
               <option value="">Set Stars…</option>
               <option value="5">★★★★★ (5)</option>
               <option value="4">★★★★ (4)</option>
               <option value="3">★★★ (3 — Export)</option>
               <option value="2">★★ (2)</option>
               <option value="1">★ (1)</option>
               <option value="0">Clear (0)</option>
             </select>
             <form id="bulkTagForm" style="display:inline-flex;gap:0.3rem;">
               <input type="text" id="bulkTagInput" placeholder="+ Tag (e.g. export)…" style="width:140px;padding:0.28rem 0.5rem;font-size:0.78rem;" />
               <button type="submit" class="secondary icon-btn">Tag</button>
             </form>
             ${checkedCount >= 2 ? `<button type="button" class="icon-btn" id="btnBulkGroupBurst" title="Group selected shots into a Burst Stack (keeps all in archive, exports 1)">⧉ Group Burst (${checkedCount})</button>` : ""}
             ${
               canonicalRoot
                 ? `<div style="display:inline-flex;gap:0.3rem;align-items:center;">
                      <input type="text" id="bulkPromoteDir" placeholder="Curated dir (e.g. 2024/2024-07)" style="width:175px;padding:0.28rem 0.5rem;font-size:0.78rem;" />
                      <button type="button" class="ok-btn icon-btn" id="btnBulkPromote">Queue Promote</button>
                    </div>`
                 : ""
             }
             <button type="button" class="warn-btn icon-btn" id="btnBulkQuarantine">Queue Quarantine</button>
             <button type="button" class="secondary icon-btn" id="btnBulkClearSel">Clear</button>
           </div>`
        : "";

    let mainListingHtml = "";
    if (state.library.viewMode === "grid") {
      const tilesHtml = visibleItems
        .map((f) => {
          const fid = f.driveFileId || f.id;
          const checked = state.library.checkedIds.has(fid);
          const rating = Number(f.rating || 0);
          const pick = f.pickStatus || "neutral";
          const stackCount = f.stackId ? stackCountsById[f.stackId] || 0 : 0;
          const thumbInner =
            f.thumbStatus === "ready" && f.thumbPath
              ? `<span class="photo-tile-fallback" data-thumb-for="${esc(fid)}" data-thumb-path="${esc(f.thumbPath)}"><span>📷</span><span>${esc((f.ext || "img").toUpperCase())}</span></span>`
              : `<span class="photo-tile-fallback" data-thumb-for="${esc(fid)}"><span>📷</span><span>${esc((f.ext || "img").toUpperCase())}</span></span>`;

          const leftPills = [];
          if (state.library.selectMode || checked) {
            leftPills.push(
              `<input type="checkbox" class="tile-check" data-tile-check="${esc(fid)}" ${checked ? "checked" : ""} aria-label="Select ${esc(f.name)}" />`
            );
          }
          if (f.previouslyDeleted) {
            leftPills.push(`<span class="tile-pill tomb" title="Matches deletion tombstone">⚠ Deleted Before</span>`);
          } else if (pick === "pick") {
            leftPills.push(`<span class="tile-pill pick">✓ Pick</span>`);
          } else if (pick === "reject") {
            leftPills.push(`<span class="tile-pill reject">✕ Reject</span>`);
          }

          const rightPills = [];
          if (stackCount > 1) {
            rightPills.push(`<span class="tile-pill stack" title="Burst stack (${stackCount} frames)">⧉ ${stackCount}</span>`);
          }
          rightPills.push(`<span class="tile-pill">${esc((f.ext || "").toUpperCase() || "FILE")}</span>`);

          return `
            <article class="photo-tile ${checked ? "is-checked" : ""}">
              <div class="photo-tile-media" data-tile-click="${esc(fid)}">
                ${thumbInner}
                <div class="tile-overlay-top">
                  <div style="display:flex;gap:0.25rem;align-items:center;">${leftPills.join("")}</div>
                  <div style="display:flex;gap:0.25rem;">${rightPills.join("")}</div>
                </div>
                <div class="tile-overlay-bottom">
                  <span>${rating > 0 ? `<span class="tile-pill" style="color:#fbbf24;">${"★".repeat(rating)}</span>` : ""}</span>
                  <span class="tile-pill">${f.rootRole === "canonical" ? "Curated" : "RAW"}</span>
                </div>
              </div>
              <div class="photo-tile-body">
                <div class="photo-tile-title-row">
                  <strong class="truncate" title="${esc(f.relPath || f.name)}">${esc(f.manual?.title || f.name)}</strong>
                  <button type="button" class="link-btn muted" data-file-id="${esc(fid)}" title="Open technical inspector &amp; Drive actions" style="font-size:0.78rem;">⋯</button>
                </div>
                <div class="muted" style="font-size:0.72rem;">
                  ${esc(((f.manual?.takenAt || f.takenAt || "").slice(0, 10)) || "Undated")}
                  ${f.cameraModel ? ` · ${esc(f.cameraModel)}` : ""}
                </div>
                ${
                  f.hasGps || (f.tags && f.tags.length)
                    ? `<div class="chip-row" style="margin-top:0.15rem;">
                         ${f.hasGps ? `<span class="badge ok" style="font-size:0.65rem;">GPS</span>` : ""}
                         ${(f.tags || []).slice(0, 2).map((t) => `<span class="badge info" style="font-size:0.65rem;">#${esc(t)}</span>`).join("")}
                       </div>`
                    : ""
                }
              </div>
            </article>`;
        })
        .join("");

      const stagingTotal = Number(state.zoneStats?.zones?.staging?.totalFiles ?? state.stats?.stagingFiles ?? 0);
      const emptyLibraryHtml =
        state.activeZone === "staging" &&
        !state.files.filterParent &&
        !state.files.filterYear &&
        !state.files.filterCuration &&
        stagingTotal > 0
          ? `<div class="banner warn">
               <strong>RAW zone files are indexed (${stagingTotal.toLocaleString()} files) — missing <code>rootRole: "staging"</code> tag.</strong>
               <div style="margin-top:0.35rem;font-size:0.84rem;">
                 Those <code>raw/</code> documents were created before <code>v1.1.0</code> introduced multi-zone <code>rootRole</code> tags (ADR-0008), so the Library query <code>where("rootRole", "==", "staging")</code> returns 0 rows.
                 Open the <strong>Folders</strong> tab to browse <code>RAW</code> folders directly by <code>parentId</code> right now, or run <strong>Scan Metadata</strong> / backfill <code>rootRole: "staging"</code> on legacy <code>raw/</code> docs to enable the full RAW grid.
               </div>
             </div>`
          : `<div class="panel muted">No photos match this filter.</div>`;

      mainListingHtml = visibleItems.length
        ? `<div class="photo-grid">${tilesHtml}</div>`
        : emptyLibraryHtml;
    } else {
      const rowsDesktop = visibleItems
        .map((f) => {
          const fid = f.driveFileId || f.id;
          const rating = Number(f.rating || 0);
          const thumbEl =
            f.thumbStatus === "ready" && f.thumbPath
              ? `<span class="thumb-placeholder" data-thumb-for="${esc(fid)}" data-thumb-path="${esc(f.thumbPath)}" data-thumb-cls="thumb-mini">…</span>`
              : `<span class="thumb-placeholder" data-thumb-for="${esc(fid)}">${esc((f.ext || "img").slice(0, 4))}</span>`;
          return `
            <tr>
              <td>
                <div class="file-cell">
                  ${state.library.selectMode ? `<input type="checkbox" data-tile-check="${esc(fid)}" ${state.library.checkedIds.has(fid) ? "checked" : ""} />` : ""}
                  <button type="button" class="link-btn" data-open-lightbox="${esc(fid)}" style="display:inline-flex;">${thumbEl}</button>
                  <div>
                    <button class="link-btn" data-file-id="${esc(fid)}">${esc(f.manual?.title || f.name)}</button>
                    <div class="muted mono" style="font-size:0.74rem;">${esc(f.relPath)}</div>
                  </div>
                </div>
              </td>
              <td>${roleBadge(f.rootRole)} ${stateBadge(f.state)}</td>
              <td>${f.pickStatus === "pick" ? `<span class="badge ok">Pick</span>` : f.pickStatus === "reject" ? `<span class="badge err">Reject</span>` : ""} ${rating > 0 ? `<span style="color:#fbbf24;">${"★".repeat(rating)}</span>` : ""}</td>
              <td>${esc(f.ext || "")}</td>
              <td>${esc(formatBytes(f.sizeBytes))}</td>
              <td>${esc((f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—")}</td>
              <td>${f.hasGps ? `<span class="badge ok">GPS</span>` : `<span class="muted">—</span>`}</td>
            </tr>`;
        })
        .join("");

      mainListingHtml = `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Photo</th><th>Zone / State</th><th>Curation</th><th>Ext</th><th>Size</th><th>Taken</th><th>GPS</th></tr></thead>
            <tbody>${rowsDesktop || `<tr><td colspan="7" class="muted">No files match this filter.</td></tr>`}</tbody>
          </table>
        </div>`;
    }

    viewContent.innerHTML = `
      ${promptHtml}
      ${buildLibraryOverviewHtml()}
      ${buildHighlightsStripHtml(state.files.items)}
      <div class="toolbar" style="justify-content:space-between;">
        <div class="chip-row" style="align-items:center;">
          <select id="filterFolder"><option value="">All ${esc(zoneLabel)} folders</option>${folderOpts}</select>
          <select id="filterYear"><option value="">All years</option>${yearOpts}</select>
          <select id="filterCuration">
            <option value="" ${state.files.filterCuration === "" ? "selected" : ""}>All curation</option>
            <option value="pick" ${state.files.filterCuration === "pick" ? "selected" : ""}>✓ Picks</option>
            <option value="reject" ${state.files.filterCuration === "reject" ? "selected" : ""}>✕ Rejects</option>
            <option value="previously_deleted" ${state.files.filterCuration === "previously_deleted" ? "selected" : ""}>⚠ Previously Deleted</option>
          </select>
          <select id="filterState">
            <option value="all" ${state.files.filterState === "all" ? "selected" : ""}>All states</option>
            <option value="present" ${state.files.filterState === "present" ? "selected" : ""}>Present</option>
            <option value="quarantined" ${state.files.filterState === "quarantined" ? "selected" : ""}>Quarantined</option>
            <option value="purged" ${state.files.filterState === "purged" ? "selected" : ""}>Purged</option>
            <option value="missing" ${state.files.filterState === "missing" ? "selected" : ""}>Missing</option>
          </select>
        </div>

        <div class="chip-row" style="align-items:center;">
          <label class="muted" style="font-size:0.78rem;display:inline-flex;align-items:center;gap:0.3rem;cursor:pointer;">
            <input type="checkbox" id="chkCollapseStacks" ${state.library.collapseStacks ? "checked" : ""} />
            ⧉ Collapse bursts
          </label>
          <button type="button" class="secondary icon-btn" id="btnToggleHighlights">${state.library.showHighlights ? "Hide Highlights" : "Highlights"}</button>
          <button type="button" class="${state.library.selectMode ? "" : "secondary"} icon-btn" id="btnToggleSelect">${state.library.selectMode ? "Done Selecting" : "Select"}</button>
          ${state.library.selectMode ? `<button type="button" class="secondary icon-btn" id="btnSelectPage">Select Page (${visibleItems.length})</button>` : ""}
          <button type="button" class="secondary icon-btn" id="btnToggleViewMode">${state.library.viewMode === "grid" ? "☰ Table" : "⊞ Grid"}</button>
        </div>
      </div>

      ${bulkBarHtml}
      ${mainListingHtml}
      ${state.files.cursor ? `<div class="pager"><button id="loadMoreFiles" class="secondary">Load next 50</button></div>` : ""}`;

    viewContent.querySelectorAll("[data-trigger-scan]").forEach((btn) => {
      btn.addEventListener("click", () => triggerScanRequest(btn.dataset.triggerScan));
    });

    viewContent.querySelectorAll("[data-jump-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.evPreset;
        if (preset === "missing_geo") {
          state.eventCuration.filterGeo = "missing";
          state.eventCuration.filterPeople = "all";
          state.eventCuration.page = 1;
        } else if (preset === "missing_people") {
          state.eventCuration.filterPeople = "missing";
          state.eventCuration.filterGeo = "all";
          state.eventCuration.page = 1;
        }
        switchTab(btn.dataset.jumpTab);
      });
    });

    viewContent.querySelectorAll("[data-lib-year-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.library.yearSort = btn.dataset.libYearSort;
        drawLibraryView();
      });
    });

    viewContent.querySelectorAll("[data-lib-select-year]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.files.filterRole = state.activeZone;
        state.files.filterParent = "";
        state.files.filterYear = btn.dataset.libSelectYear;
        state.files.filterCuration = "";
        state.files.filterState = "all";
        loadFilesPage(false);
      });
    });

    viewContent.querySelectorAll("[data-open-event-folder]").forEach((card) => {
      card.addEventListener("click", () => {
        state.files.filterParent = card.dataset.openEventFolder;
        state.files.filterYear = "";
        state.files.filterRole = "canonical";
        state.files.filterCuration = "";
        state.files.filterState = "all";
        loadFilesPage(false);
      });
    });

    const resetOtherFilters = (keep) => {
      state.files.filterRole = state.activeZone;
      if (keep !== "parent") state.files.filterParent = "";
      if (keep !== "year") state.files.filterYear = "";
      if (keep !== "curation") state.files.filterCuration = "";
      if (keep !== "state") state.files.filterState = "all";
    };

    document.getElementById("filterFolder")?.addEventListener("change", (e) => {
      resetOtherFilters("parent");
      state.files.filterParent = e.target.value;
      loadFilesPage(false);
    });
    document.getElementById("filterYear")?.addEventListener("change", (e) => {
      resetOtherFilters("year");
      state.files.filterYear = e.target.value;
      loadFilesPage(false);
    });
    document.getElementById("filterCuration")?.addEventListener("change", (e) => {
      resetOtherFilters("curation");
      state.files.filterCuration = e.target.value;
      loadFilesPage(false);
    });
    document.getElementById("filterState")?.addEventListener("change", (e) => {
      resetOtherFilters("state");
      state.files.filterState = e.target.value;
      loadFilesPage(false);
    });

    document.getElementById("chkCollapseStacks")?.addEventListener("change", (e) => {
      state.library.collapseStacks = e.target.checked;
      drawLibraryView();
    });
    document.getElementById("btnToggleHighlights")?.addEventListener("click", () => {
      state.library.showHighlights = !state.library.showHighlights;
      drawLibraryView();
    });
    document.getElementById("btnShuffleHighlights")?.addEventListener("click", () => {
      state.library.highlightSeed += 1;
      drawLibraryView();
    });
    document.getElementById("btnToggleViewMode")?.addEventListener("click", () => {
      state.library.viewMode = state.library.viewMode === "grid" ? "table" : "grid";
      drawLibraryView();
    });
    document.getElementById("btnToggleSelect")?.addEventListener("click", () => {
      state.library.selectMode = !state.library.selectMode;
      if (!state.library.selectMode) state.library.checkedIds.clear();
      drawLibraryView();
    });
    document.getElementById("btnSelectPage")?.addEventListener("click", () => {
      for (const it of visibleItems) state.library.checkedIds.add(it.driveFileId || it.id);
      drawLibraryView();
    });
    document.getElementById("btnBulkClearSel")?.addEventListener("click", () => {
      state.library.checkedIds.clear();
      drawLibraryView();
    });

    const getSelectedItems = () =>
      state.files.items.filter((f) => state.library.checkedIds.has(f.driveFileId || f.id));

    viewContent.querySelectorAll("[data-tile-check]").forEach((chk) => {
      chk.addEventListener("click", (e) => e.stopPropagation());
      chk.addEventListener("change", (e) => {
        const fid = chk.dataset.tileCheck;
        if (e.target.checked) state.library.checkedIds.add(fid);
        else state.library.checkedIds.delete(fid);
        drawLibraryView();
      });
    });

    viewContent.querySelectorAll("[data-tile-click]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target && e.target.matches("input[type='checkbox']")) return;
        const fid = el.dataset.tileClick;
        if (state.library.selectMode) {
          if (state.library.checkedIds.has(fid)) state.library.checkedIds.delete(fid);
          else state.library.checkedIds.add(fid);
          drawLibraryView();
        } else {
          lightbox.open(visibleItems, fid);
        }
      });
    });

    viewContent.querySelectorAll("[data-open-lightbox]").forEach((el) => {
      el.addEventListener("click", () => lightbox.open(state.files.items, el.dataset.openLightbox));
    });

    viewContent.querySelectorAll("[data-file-id]").forEach((btn) => {
      btn.addEventListener("click", () => showFileDetail(btn.dataset.fileId));
    });

    // Bulk curation actions
    viewContent.querySelectorAll("[data-bulk-pick]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pickStatus = btn.dataset.bulkPick;
        const selected = getSelectedItems();
        await catalog.bulkUpdateCuration(selected, { pickStatus });
        for (const s of selected) s.pickStatus = pickStatus;
        showScanNotice(`<span>Updated flag to <strong>${esc(pickStatus)}</strong> on ${selected.length} photo(s).</span>`, "ok");
        drawLibraryView();
      });
    });

    document.getElementById("bulkStarSelect")?.addEventListener("change", async (e) => {
      if (e.target.value === "") return;
      const rating = Number(e.target.value);
      const selected = getSelectedItems();
      await catalog.bulkUpdateCuration(selected, { rating });
      for (const s of selected) s.rating = rating;
      showScanNotice(`<span>Set rating to <strong>${rating}★</strong> on ${selected.length} photo(s).</span>`, "ok");
      drawLibraryView();
    });

    document.getElementById("bulkTagForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const tag = (document.getElementById("bulkTagInput")?.value || "").trim();
      if (!tag) return;
      const selected = getSelectedItems();
      await catalog.bulkUpdateCuration(selected, { addTag: tag });
      for (const s of selected) {
        s.tags = Array.from(new Set([...(s.tags || []), tag]));
      }
      showScanNotice(`<span>Applied tag <strong>#${esc(tag)}</strong> to ${selected.length} photo(s).</span>`, "ok");
      drawLibraryView();
    });

    document.getElementById("btnBulkGroupBurst")?.addEventListener("click", async () => {
      const selected = getSelectedItems();
      try {
        const stack = await catalog.createBurstStack({ fileItems: selected });
        for (const s of selected) {
          const fid = s.driveFileId || s.id;
          s.stackId = stack.stackId;
          s.isStackPrimary = fid === stack.primaryFileId;
          if (s.isStackPrimary && (!s.pickStatus || s.pickStatus === "neutral")) s.pickStatus = "pick";
        }
        state.library.checkedIds.clear();
        state.library.selectMode = false;
        showScanNotice(
          `<span>Created burst stack <strong>${esc(stack.label)}</strong> (${selected.length} frames archived, 1 winner marked Pick for export).</span>`,
          "ok"
        );
        drawLibraryView();
      } catch (err) {
        showScanNotice(`<span>Could not create burst stack: ${esc(err.message)}</span>`, "err");
      }
    });

    document.getElementById("btnBulkPromote")?.addEventListener("click", async () => {
      if (!canonicalRoot) return;
      const relDir = (document.getElementById("bulkPromoteDir")?.value || "").trim().replace(/^\/+|\/+$/g, "");
      const selected = getSelectedItems().filter((f) => f.state === "present" && f.rootRole !== "canonical" && !f.previouslyDeleted);
      if (!selected.length) {
        showScanNotice(`<span>No eligible non-tombstoned RAW staging files in selection.</span>`, "warn");
        return;
      }
      for (const f of selected) {
        const targetDir =
          relDir ||
          (f.takenAt && /^\d{4}-\d{2}/.test(f.takenAt) ? `${f.takenAt.slice(0, 4)}/${f.takenAt.slice(0, 7)}` : "curated");
        await catalog.queueOperation({
          type: "promote",
          status: "pending",
          driveFileId: f.driveFileId || f.id,
          fromRootId: f.scanRootId || "primary",
          fromRootRole: f.rootRole || "staging",
          fromParentId: f.parentId || "",
          fromRelPath: f.relPath || "",
          fromName: f.name || "",
          expectedSha256: f.sha256 || null,
          targetRootId: canonicalRoot.rootId || canonicalRoot.id,
          targetRootFolderId: canonicalRoot.driveFolderId,
          targetRelDir: targetDir,
          targetRelPath: `${targetDir}/${f.name}`,
          reason: `Bulk promote to Curated (${targetDir})`,
        });
      }
      state.library.checkedIds.clear();
      showScanNotice(`<span>Queued ${selected.length} promote operation(s) to Curated (approve in Review → Operations).</span>`, "ok");
      drawLibraryView();
    });

    document.getElementById("btnBulkQuarantine")?.addEventListener("click", async () => {
      const selected = getSelectedItems().filter((f) => f.state === "present");
      for (const f of selected) {
        await catalog.queueOperation({
          type: "quarantine",
          status: "pending",
          driveFileId: f.driveFileId || f.id,
          fromRootId: f.scanRootId || "primary",
          fromRootRole: f.rootRole || "staging",
          fromParentId: f.parentId || "",
          fromRelPath: f.relPath || "",
          fromName: f.name || "",
          expectedSha256: f.sha256 || null,
          reason: "Bulk quarantine from Library",
        });
      }
      state.library.checkedIds.clear();
      showScanNotice(`<span>Queued ${selected.length} quarantine operation(s) (approve in Review → Operations).</span>`, "ok");
      drawLibraryView();
    });

    hydrateThumbPlaceholders(viewContent, { autoGenerate: true });
    document.getElementById("loadMoreFiles")?.addEventListener("click", () => loadFilesPage(true));
  }

  async function renderLibrary() {
    viewContent.innerHTML = `<p class="muted">Loading library…</p>`;
    const [folders, roots, drafts] = await Promise.all([
      state.folders.length ? Promise.resolve(state.folders) : catalog.fetchFolders(),
      state.roots.length ? Promise.resolve(state.roots) : catalog.fetchScanRoots().catch(() => []),
      state.eventCuration.draftsLoaded
        ? Promise.resolve(state.eventCuration.draftsByFolderId)
        : catalog.fetchEventDrafts().catch(() => ({})),
    ]);
    state.folders = folders;
    state.roots = roots;
    state.eventCuration.draftsByFolderId = drafts;
    state.eventCuration.draftsLoaded = true;
    syncRootSelector();
    await loadFilesPage(false);
  }

  // --- Tab 2: Folders (Collapsible 1-layer tree grouped by LIBRARY / RAW) ---

  function drawFoldersView() {
    if (!state.folders.length) {
      viewContent.innerHTML = `<div class="panel muted">No folders indexed yet. Use <strong>Update Counts</strong> above to scan the folder tree.</div>`;
      return;
    }

    const zoneRoots = buildFolderTree(state.folders, state.roots);
    const activeZoneRoot = zoneRoots.find((z) => z.rootRole === state.activeZone) || null;
    const zoneLabel = state.activeZone === "canonical" ? "LIBRARY" : "RAW";
    const topLevelNodes = activeZoneRoot ? activeZoneRoot.children || [] : [];
    const visibleRows = flattenVisibleFolderTree(topLevelNodes, state.foldersExpanded);

    const rowsHtml = visibleRows
      .map(({ node, depth, hasChildren, isExpanded }) => {
        const indentPx = depth * 22;
        const toggleBtn = hasChildren
          ? `<button type="button" class="folder-toggle" data-toggle-folder="${esc(node.id)}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? "Collapse" : "Expand"} ${esc(node.name)}" title="${isExpanded ? "Collapse" : "Expand one layer"}">${isExpanded ? "▾" : "▸"}</button>`
          : `<span class="folder-toggle-spacer"></span>`;

        const subMeta =
          node.descendantFolderCount > 0
            ? `<span class="muted folder-submeta">(${node.descendantFolderCount.toLocaleString()} subfolder${node.descendantFolderCount === 1 ? "" : "s"})</span>`
            : "";

        const nameHtml = node.folderId
          ? `<button class="link-btn mono folder-name-btn" data-open-folder="${esc(node.folderId)}" title="Open in Library${node.relPath ? `: ${esc(node.relPath)}` : ""}">${esc(node.name)}</button>`
          : `<strong class="folder-name-btn">${esc(node.name)}</strong>`;

        const directLabel = Number(node.directFileCount || 0).toLocaleString();

        return `
        <tr>
          <td>
            <div class="folder-tree-cell" style="padding-left:${indentPx}px;">
              ${toggleBtn}
              ${nameHtml}
              ${subMeta}
            </div>
          </td>
          <td style="text-align:right;" class="mono">${directLabel}</td>
          <td style="text-align:right;" class="mono"><strong>${Number(node.sumFileCount || 0).toLocaleString()}</strong></td>
          <td style="text-align:right;" class="mono">${esc(formatBytes(node.sumBytes || 0))}</td>
        </tr>`;
      })
      .join("");

    const zoneFolderTotal = activeZoneRoot ? Number(activeZoneRoot.descendantFolderCount || 0) : 0;
    const zoneFileTotal = activeZoneRoot ? Number(activeZoneRoot.sumFileCount || 0) : 0;
    const zoneBytesTotal = activeZoneRoot ? Number(activeZoneRoot.sumBytes || 0) : 0;
    const rootDirectNote =
      activeZoneRoot && activeZoneRoot.directFileCount > 0
        ? ` · ${Number(activeZoneRoot.directFileCount).toLocaleString()} direct file${activeZoneRoot.directFileCount === 1 ? "" : "s"} at root`
        : "";
    viewContent.innerHTML = `
      <div class="toolbar" style="justify-content:space-between;">
        <span class="muted" style="font-size:0.82rem;">
          <strong>${esc(zoneLabel)}</strong> · ${zoneFileTotal.toLocaleString()} files (${esc(formatBytes(zoneBytesTotal))}) across ${zoneFolderTotal.toLocaleString()} folders${rootDirectNote} · showing <strong>${visibleRows.length.toLocaleString()}</strong> rows
        </span>
        <div class="chip-row">
          <button type="button" class="secondary icon-btn" id="btnFoldersExpandTop">Expand Top Level</button>
          <button type="button" class="secondary icon-btn" id="btnFoldersCollapseAll">Collapse All</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Folder</th>
              <th style="text-align:right;">Direct Files</th>
              <th style="text-align:right;">Total Files</th>
              <th style="text-align:right;">Total Size</th>
            </tr>
          </thead>
          <tbody>${rowsHtml || `<tr><td colspan="4" class="muted">No folders indexed in ${esc(zoneLabel)} yet.</td></tr>`}</tbody>
        </table>
      </div>`;

    viewContent.querySelectorAll("[data-toggle-folder]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fid = btn.dataset.toggleFolder;
        if (state.foldersExpanded.has(fid)) {
          state.foldersExpanded.delete(fid);
        } else {
          state.foldersExpanded.add(fid);
        }
        drawFoldersView();
      });
    });

    document.getElementById("btnFoldersExpandTop")?.addEventListener("click", () => {
      for (const node of topLevelNodes) {
        if (Array.isArray(node.children) && node.children.length > 0) {
          state.foldersExpanded.add(node.id);
        }
      }
      drawFoldersView();
    });

    document.getElementById("btnFoldersCollapseAll")?.addEventListener("click", () => {
      state.foldersExpanded.clear();
      drawFoldersView();
    });

    viewContent.querySelectorAll("[data-open-folder]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.files.filterParent = btn.dataset.openFolder;
        state.files.filterYear = "";
        state.files.filterRole = state.activeZone;
        state.files.filterCuration = "";
        state.files.filterState = "all";
        state.files.items = [];
        state.files.cursor = null;
        switchTab("library");
      });
    });
  }

  async function renderFolders() {
    viewContent.innerHTML = `<p class="muted">Loading folders…</p>`;
    const [folders, roots] = await Promise.all([
      state.folders.length ? Promise.resolve(state.folders) : catalog.fetchFolders(),
      state.roots.length ? Promise.resolve(state.roots) : catalog.fetchScanRoots().catch(() => []),
    ]);
    state.folders = folders;
    state.roots = roots;
    syncRootSelector();
    drawFoldersView();
  }

  // --- Tab 2b: Event Curation (Folder Standardization, README.md & catalog.json, ADR-0010) ---

  function eventCategoryBadge(cat) {
    switch (cat) {
      case "canonical":
        return `<span class="badge ok">Canonical</span>`;
      case "easy_single":
        return `<span class="badge info">Easy Single</span>`;
      case "easy_range":
        return `<span class="badge info">Easy Range</span>`;
      case "month_only":
        return `<span class="badge warn">Month Only</span>`;
      case "special_yearwide":
        return `<span class="badge warn">123x Year-Wide</span>`;
      default:
        return `<span class="badge err">Manual</span>`;
    }
  }

  function readmeStatusBadge(status) {
    if (status === "ready") return `<span class="badge ok">On Drive</span>`;
    if (status === "draft") return `<span class="badge info">Draft Saved</span>`;
    return `<span class="badge muted">Missing</span>`;
  }

  function visibilityBadge(vis) {
    const v = String(vis || "private").toLowerCase();
    if (v === "public") return `<span class="badge ok">Public</span>`;
    if (v === "shared") return `<span class="badge info">Shared</span>`;
    return `<span class="badge muted">Private</span>`;
  }

  function downloadTextFile(filename, content, mimeType = "text/markdown;charset=utf-8") {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function applyLocalFolderRename(folderId, res) {
    const fHit = state.folders.find((f) => String(f.folderId || f.id) === String(folderId));
    if (fHit) {
      const oldPrefix = fHit.relPath ? `${fHit.relPath}/` : "";
      fHit.name = res.newName;
      fHit.relPath = res.newRelPath;
      if (oldPrefix && res.newRelPath) {
        for (const c of state.folders) {
          if (c !== fHit && typeof c.relPath === "string" && c.relPath.startsWith(oldPrefix)) {
            c.relPath = `${res.newRelPath}/${c.relPath.slice(oldPrefix.length)}`;
          }
        }
      }
    }
  }

  function closeEventModal() {
    const existing = document.getElementById("evModalBackdrop");
    if (existing) {
      if (existing._cleanup) existing._cleanup();
      existing.remove();
    }
  }

  function showToast(message, level = "ok", ttlMs = 1800) {
    let stack = document.getElementById("evToastStack");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "evToastStack";
      stack.className = "ev-toast-stack";
      document.body.appendChild(stack);
    }
    const el = document.createElement("div");
    el.className = `ev-toast ${level}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, ttlMs);
  }

  /**
   * Full-screen non-blocking Event Rename & Quick-Curation Studio (ADR-0010).
   * - Advances IMMEDIATELY on Confirm & Next while Drive rename / README update run in the background.
   * - Shows up to 5 preview photos (with background WebP thumbnail generation).
   * - Editable title synced into BOTH YAML frontmatter and Markdown `# Heading`.
   * - Fetches up to 5 geotagged files, computes Haversine distances & spread, and renders a zoomed-in Leaflet confirmation map.
   */
  function openGeotagFixModal(queue = [], startIndex = 0, refreshCallback = null) {
    if (!queue.length) return;
    let idx = Math.max(0, Math.min(startIndex, queue.length - 1));
    let geoMap = null;
    let geoMarker = null;
    let photoMarkers = [];
    let geoStepToken = 0;

    const backdrop = document.createElement("div");
    backdrop.className = "ev-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    document.body.appendChild(backdrop);

    const destroyMap = () => {
      photoMarkers = [];
      if (geoMap) {
        try { geoMap.remove(); } catch (_e) {}
        geoMap = null;
        geoMarker = null;
      }
    };
    const closeModal = () => {
      geoStepToken += 1;
      document.removeEventListener("keydown", onKey);
      destroyMap();
      backdrop.remove();
      if (typeof refreshCallback === "function") refreshCallback();
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeModal();
        return;
      }
      const tag = ev.target?.tagName?.toLowerCase() || "";
      if (tag === "input" || tag === "textarea") return;
      if (ev.key.toLowerCase() === "s" || ev.key === "ArrowRight") {
        ev.preventDefault();
        if (idx < queue.length - 1) { idx += 1; renderStep(); }
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        if (idx > 0) { idx -= 1; renderStep(); }
      }
    };
    document.addEventListener("keydown", onKey);

    const renderStep = () => {
      destroyMap();
      const stepToken = ++geoStepToken;
      const entry = queue[idx];
      const editEnabled = Boolean(state.eventCuration.driveEditConfig?.enabled);
      const initialGeo = parseGeoCoords(entry.geo || "");
      let selectedAnchor = initialGeo.valid && !initialGeo.empty ? { lat: initialGeo.lat, lng: initialGeo.lng } : null;
      let activeGpsPoints = [];

      backdrop.innerHTML = `
        <div class="ev-modal geo-studio-modal">
          <div class="ev-modal-header">
            <div style="display:flex;align-items:center;gap:0.6rem;min-width:0;flex-wrap:wrap;">
              <strong style="font-size:0.98rem;">Geotag Studio</strong>
              <span class="badge info">${idx + 1} / ${queue.length}</span>
              <span class="mono muted" style="font-size:0.8rem;">${esc(entry.relPath)}</span>
            </div>
            <button id="gtClose" type="button" class="secondary icon-btn">Close (Esc)</button>
          </div>
          <div class="ev-modal-body" style="padding:0.85rem;">
            <div class="geo-studio-grid">
              <div style="display:flex;flex-direction:column;gap:0.7rem;min-width:0;">
                <div class="panel" style="margin:0;padding:0.7rem;">
                  <div style="font-weight:700;font-size:0.9rem;">${esc(entry.title)}</div>
                  <div class="muted mono" style="font-size:0.76rem;margin-top:0.15rem;">${esc(entry.dateStart || entry.year)} · ${entry.totalFiles.toLocaleString()} photo${entry.totalFiles === 1 ? "" : "s"}</div>
                </div>

                <div class="form-field">
                  <label for="gtTitle">Event Title</label>
                  <input id="gtTitle" type="text" value="${esc(entry.title || "")}" />
                </div>

                <div class="form-field">
                  <label for="gtPasteInput">Paste Google Maps URL, Short Link, DMS or Decimal</label>
                  <div style="display:flex;gap:0.35rem;">
                    <input id="gtPasteInput" type="text" class="mono" placeholder="maps.app.goo.gl/... or 10°45'37.8&quot;N 106°41'23.1&quot;E" style="flex:1;" />
                    <button id="gtPasteApply" type="button" class="secondary icon-btn">Parse</button>
                  </div>
                  <div id="gtPasteMsg" class="ev-val-msg"></div>
                </div>

                <div class="form-field">
                  <label for="gtSearchInput">Search Place (OpenStreetMap)</label>
                  <div style="display:flex;gap:0.35rem;">
                    <input id="gtSearchInput" type="search" placeholder="e.g. Marienplatz Munich or Marina Bay" style="flex:1;" />
                    <button id="gtSearchBtn" type="button" class="secondary icon-btn">Search</button>
                  </div>
                  <div id="gtSearchResults" class="geo-search-results"></div>
                </div>

                <div class="form-field">
                  <label for="gtLocation">Location Name</label>
                  <input id="gtLocation" type="text" value="${esc(entry.location || "")}" placeholder="e.g. Singapore" />
                </div>

                <div class="form-field">
                  <label for="gtGeo" style="display:flex;justify-content:space-between;align-items:center;">
                    <span>Coordinates (lat, lng)</span>
                    <button id="gtUseCentroid" type="button" class="secondary icon-btn" style="padding:0.08rem 0.4rem;font-size:0.7rem;" disabled>Use centroid</button>
                  </label>
                  <input id="gtGeo" type="text" class="mono" value="${esc(entry.geo || "")}" placeholder="e.g. 1.28340, 103.86070" />
                </div>

                <div class="form-field">
                  <label for="gtBody">Notes (Markdown below frontmatter)</label>
                  <textarea id="gtBody" style="min-height:66px;" placeholder="Optional description or highlights…">${esc(entry.body || "")}</textarea>
                </div>

                <div>
                  <div class="section-heading" style="margin-bottom:0.3rem;font-size:0.78rem;">
                    <span>Folder Preview (up to 10 photos)</span>
                    <span id="gtGpsBadge" class="badge muted">Checking GPS…</span>
                  </div>
                  <div id="gtPreviewStrip" class="geo-preview-strip-10"></div>
                </div>

                <div id="gtSaveMsg" class="muted" style="font-size:0.78rem;"></div>
              </div>

              <div style="display:flex;flex-direction:column;gap:0.4rem;min-width:0;">
                <div class="muted" style="font-size:0.76rem;">Click anywhere on the map to set the pin · Blue markers show geotagged photos from this folder</div>
                <div id="gtMapBox" class="geo-studio-map"></div>
              </div>
            </div>
          </div>
          <div class="ev-modal-footer">
            <div style="display:flex;gap:0.45rem;align-items:center;">
              <button id="gtPrev" type="button" class="secondary" ${idx <= 0 ? "disabled" : ""}>← Prev</button>
              <span class="muted" style="font-size:0.78rem;">${editEnabled && entry.readmeStatus === "ready" ? "Updates draft + existing README.md on Drive" : "Saves draft to Firestore"}</span>
            </div>
            <div style="display:flex;gap:0.45rem;">
              <button id="gtSkip" type="button" class="secondary">Skip (S)</button>
              <button id="gtSaveNext" type="button">${idx < queue.length - 1 ? "Save &amp; Next →" : "Save &amp; Close"}</button>
            </div>
          </div>
        </div>`;

      const titleInp = document.getElementById("gtTitle");
      const bodyInp = document.getElementById("gtBody");
      const locInput = document.getElementById("gtLocation");
      const geoInput = document.getElementById("gtGeo");
      const pasteInput = document.getElementById("gtPasteInput");
      const pasteMsg = document.getElementById("gtPasteMsg");
      const searchInput = document.getElementById("gtSearchInput");
      const searchResults = document.getElementById("gtSearchResults");
      const centroidBtn = document.getElementById("gtUseCentroid");
      const gpsBadge = document.getElementById("gtGpsBadge");
      const saveMsg = document.getElementById("gtSaveMsg");

      const setPin = (lat, lng, zoom = null) => {
        const latF = Number(lat).toFixed(5);
        const lngF = Number(lng).toFixed(5);
        selectedAnchor = { lat: Number(latF), lng: Number(lngF) };
        if (geoInput) geoInput.value = `${latF}, ${lngF}`;
        if (geoMap && typeof L !== "undefined") {
          if (geoMarker) geoMarker.setLatLng([Number(latF), Number(lngF)]);
          else geoMarker = L.marker([Number(latF), Number(lngF)]).addTo(geoMap);
          if (zoom) geoMap.setView([Number(latF), Number(lngF)], zoom);
        }
      };

      const reverseLookup = async (lat, lng) => {
        try {
          const resp = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
            { headers: { Accept: "application/json" } }
          );
          if (!resp.ok) return "";
          const data = await resp.json();
          const a = data.address || {};
          const city = a.city || a.town || a.village || a.suburb || a.county || "";
          const country = a.country || "";
          return [city, country].filter(Boolean).join(", ") || data.display_name || "";
        } catch (_e) {
          return "";
        }
      };

      const applyPaste = async () => {
        let rawText = String(pasteInput?.value || "").trim();
        if (!rawText) return;
        if (isShortMapUrl(rawText)) {
          if (pasteMsg) {
            pasteMsg.className = "ev-val-msg";
            pasteMsg.textContent = "Expanding short Google Maps link…";
          }
          try {
            const expanded = await catalog.resolveMapUrl(rawText);
            if (expanded?.resolvedUrl) rawText = expanded.resolvedUrl;
          } catch (err) {
            if (pasteMsg) {
              pasteMsg.className = "ev-val-msg err";
              pasteMsg.textContent = `Short link expand failed (deploy functions for resolveMapUrl): ${err.message}`;
            }
            return;
          }
        }
        const parsed = parseGoogleMapsInput(rawText);
        if (!parsed.valid || parsed.empty) {
          if (pasteMsg) {
            pasteMsg.className = "ev-val-msg err";
            pasteMsg.textContent = parsed.error || "Paste a Google Maps URL, DMS, or lat, lng.";
          }
          return;
        }
        setPin(parsed.lat, parsed.lng, 14);
        if (pasteMsg) {
          pasteMsg.className = "ev-val-msg ok";
          pasteMsg.textContent = `✓ Parsed (${parsed.source}): ${parsed.lat.toFixed(5)}, ${parsed.lng.toFixed(5)}`;
        }
        if (locInput && !locInput.value.trim()) {
          const name = await reverseLookup(parsed.lat, parsed.lng);
          if (name && stepToken === geoStepToken && !locInput.value.trim()) locInput.value = name;
        }
      };

      const runSearch = async () => {
        const q = (searchInput?.value || "").trim();
        if (!q || !searchResults) return;
        searchResults.innerHTML = `<div class="muted" style="font-size:0.76rem;padding:0.25rem 0;">Searching…</div>`;
        try {
          const resp = await fetch(
            `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`,
            { headers: { Accept: "application/json" } }
          );
          const list = resp.ok ? await resp.json() : [];
          if (stepToken !== geoStepToken) return;
          if (!Array.isArray(list) || !list.length) {
            searchResults.innerHTML = `<div class="muted" style="font-size:0.76rem;padding:0.25rem 0;">No places found.</div>`;
            return;
          }
          searchResults.innerHTML = list
            .map(
              (r, i) => `<button type="button" class="geo-search-item" data-gt-res="${i}">
                <strong>${esc(r.name || (r.display_name || "").split(",")[0])}</strong>
                <span class="muted" style="font-size:0.72rem;">${esc(r.display_name || "")}</span>
              </button>`
            )
            .join("");
          searchResults.querySelectorAll("[data-gt-res]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const r = list[Number(btn.dataset.gtRes)];
              if (!r) return;
              setPin(Number(r.lat), Number(r.lon), 14);
              if (locInput) {
                const parts = String(r.display_name || "").split(",").map((x) => x.trim());
                locInput.value = parts.length >= 2 ? `${parts[0]}, ${parts[parts.length - 1]}` : parts[0];
              }
              searchResults.innerHTML = "";
            });
          });
        } catch (_e) {
          if (stepToken === geoStepToken) {
            searchResults.innerHTML = `<div class="muted" style="font-size:0.76rem;">Search failed (offline or rate-limited).</div>`;
          }
        }
      };

      const box = document.getElementById("gtMapBox");
      if (box && typeof L !== "undefined") {
        geoMap = L.map(box, { zoomControl: true }).setView(
          selectedAnchor ? [selectedAnchor.lat, selectedAnchor.lng] : [20, 10],
          selectedAnchor ? 13 : 2
        );
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "&copy; OpenStreetMap contributors",
        }).addTo(geoMap);
        if (selectedAnchor) {
          geoMarker = L.marker([selectedAnchor.lat, selectedAnchor.lng]).addTo(geoMap);
        }
        geoMap.on("click", (ev) => setPin(ev.latlng.lat, ev.latlng.lng));
        setTimeout(() => { if (geoMap) geoMap.invalidateSize(); }, 80);
      }

      document.getElementById("gtClose")?.addEventListener("click", closeModal);
      document.getElementById("gtPrev")?.addEventListener("click", () => {
        if (idx > 0) { idx -= 1; renderStep(); }
      });
      document.getElementById("gtSkip")?.addEventListener("click", () => {
        if (idx < queue.length - 1) { idx += 1; renderStep(); }
        else closeModal();
      });
      document.getElementById("gtPasteApply")?.addEventListener("click", applyPaste);
      pasteInput?.addEventListener("paste", () => setTimeout(applyPaste, 20));
      pasteInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyPaste(); } });
      document.getElementById("gtSearchBtn")?.addEventListener("click", runSearch);
      searchInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runSearch(); } });

      centroidBtn?.addEventListener("click", async () => {
        const sum = summarizeGeotaggedPoints(activeGpsPoints, null);
        if (!sum.centroid) return;
        setPin(sum.centroid.lat, sum.centroid.lng, 13);
        if (locInput && !locInput.value.trim()) {
          const name = await reverseLookup(sum.centroid.lat, sum.centroid.lng);
          if (name && stepToken === geoStepToken && !locInput.value.trim()) locInput.value = name;
        }
      });

      document.getElementById("gtSaveNext")?.addEventListener("click", async () => {
        const nextTitle = (titleInp?.value || "").trim() || entry.title || entry.currentName;
        const nextLoc = (locInput?.value || "").trim();
        const nextGeo = (geoInput?.value || "").trim();
        const gCheck = parseGeoCoords(nextGeo);
        if (!gCheck.valid) {
          if (saveMsg) saveMsg.textContent = gCheck.error;
          return;
        }
        const meta = {
          id: entry.eventId || entry.targetFolderName,
          title: nextTitle,
          date_start: entry.dateStart,
          date_end: entry.dateEnd,
          location: nextLoc,
          geo: nextGeo,
          people: entry.people || [],
          tags: entry.tags || [],
          cover: entry.cover || "",
          visibility: entry.visibility || "private",
        };
        const body = syncMarkdownHeadingTitle(bodyInp?.value || entry.body || "", nextTitle);
        const savedDraft = {
          folderId: entry.folderId,
          relPath: entry.relPath,
          year: entry.year,
          targetFolderName: entry.targetFolderName,
          eventId: meta.id,
          title: meta.title,
          date_start: meta.date_start,
          date_end: meta.date_end,
          location: nextLoc,
          geo: nextGeo,
          people: meta.people,
          tags: meta.tags,
          cover: meta.cover,
          visibility: meta.visibility,
          body,
        };
        try {
          await catalog.saveEventDraft(entry.folderId, savedDraft);
          state.eventCuration.draftsByFolderId[entry.folderId] = savedDraft;
          entry.title = nextTitle;
          entry.body = body;
          entry.location = nextLoc;
          entry.geo = nextGeo;
          entry.hasGeo = Boolean(nextGeo || nextLoc);
          if (editEnabled && entry.readmeStatus === "ready") {
            catalog.updateDriveReadmeLive(entry.folderId, formatEventReadme(meta, body)).catch(() => {});
          }
          if (idx < queue.length - 1) { idx += 1; renderStep(); }
          else closeModal();
        } catch (err) {
          if (saveMsg) saveMsg.textContent = `Save failed: ${err.message}`;
        }
      });

      // Load up to 10 preview photos (auto-generating missing WebPs) + ALL GPS pins (up to 500)
      catalog
        .fetchFolderPreviewAndGps(entry.folderId, { maxFiles: 500, maxPreview: 10, maxGps: 500 })
        .then(({ previewFiles, gpsFiles, totalFetched, totalGps }) => {
          if (stepToken !== geoStepToken) return;
          const strip = document.getElementById("gtPreviewStrip");
          if (strip) {
            strip.innerHTML = previewFiles.length
              ? previewFiles
                  .map((f) => {
                    const fid = f.driveFileId || f.id;
                    const extLabel = esc((f.ext || "img").toUpperCase());
                    const shaAttr = f.sha256 ? ` data-thumb-sha="${esc(String(f.sha256).toLowerCase())}"` : "";
                    const ph =
                      f.thumbStatus === "ready" && f.thumbPath
                        ? `<span data-thumb-path="${esc(f.thumbPath)}" data-thumb-for="${esc(fid)}"${shaAttr}>${extLabel}</span>`
                        : `<span class="mono muted" style="font-size:0.65rem;" data-thumb-for="${esc(fid)}"${shaAttr}>${extLabel}</span>`;
                    return `<button type="button" class="rm-preview-tile" data-gt-open-file="${esc(fid)}" title="${esc(f.name || fid)}">${ph}</button>`;
                  })
                  .join("")
              : `<div class="muted" style="font-size:0.74rem;padding:0.35rem 0;">No indexed images yet.</div>`;
            hydrateThumbPlaceholders(strip, { autoGenerate: true, fileList: previewFiles });
            strip.querySelectorAll("[data-gt-open-file]").forEach((btn) => {
              btn.addEventListener("click", () => lightbox.open(previewFiles, btn.dataset.gtOpenFile));
            });
          }
          activeGpsPoints = gpsFiles.map((f) => ({ name: f.name || f.id, lat: Number(f.gps.lat), lng: Number(f.gps.lng) }));
          if (gpsBadge) {
            const tot = Number(totalFetched || 0);
            const gCnt = Number(totalGps ?? activeGpsPoints.length);
            const pct = tot ? Math.round((gCnt / tot) * 100) : 0;
            gpsBadge.className = gCnt ? "badge ok" : "badge muted";
            gpsBadge.textContent = gCnt
              ? `${gCnt} / ${tot} with GPS (${pct}%)`
              : `0 / ${tot} with GPS`;
          }
          if (centroidBtn) centroidBtn.disabled = !activeGpsPoints.length;
          if (geoMap && typeof L !== "undefined" && activeGpsPoints.length) {
            const useCluster = activeGpsPoints.length > 120 && typeof L.markerClusterGroup === "function";
            const layerGroup = useCluster ? L.markerClusterGroup({ maxClusterRadius: 42 }) : geoMap;
            const b = [];
            for (const p of activeGpsPoints) {
              const cm = L.circleMarker([p.lat, p.lng], { radius: 6, color: "#38bdf8", fillColor: "#38bdf8", fillOpacity: 0.78 });
              cm.bindTooltip(esc(p.name));
              cm.on("click", () => setPin(p.lat, p.lng, 14));
              layerGroup.addLayer ? layerGroup.addLayer(cm) : cm.addTo(geoMap);
              photoMarkers.push(cm);
              b.push([p.lat, p.lng]);
            }
            if (useCluster) layerGroup.addTo(geoMap);
            if (!selectedAnchor) {
              if (b.length === 1) geoMap.setView(b[0], 13);
              else geoMap.fitBounds(b, { padding: [36, 36], maxZoom: 14 });
            }
          }
        })
        .catch(() => {
          if (gpsBadge && stepToken === geoStepToken) gpsBadge.textContent = "GPS lookup failed";
        });
    };

    renderStep();
  }

  function openRenameReviewModal(queue = [], startIndex = 0, refreshCallback = null) {
    const items = (queue || []).slice();
    if (!items.length) return;
    closeEventModal();

    let idx = Math.max(0, Math.min(startIndex, items.length - 1));
    let inFlightCount = 0;
    let rmMap = null;
    let rmSelectedMarker = null;
    let rmStepToken = 0;
    const stats = { queued: 0, completed: 0, failed: 0, skipped: 0 };

    const destroyRmMap = () => {
      if (rmMap) {
        try { rmMap.remove(); } catch (_e) {}
        rmMap = null;
        rmSelectedMarker = null;
      }
    };

    const backdrop = document.createElement("div");
    backdrop.id = "evModalBackdrop";
    backdrop.className = "ev-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    document.body.appendChild(backdrop);

    const finishAndClose = () => {
      destroyRmMap();
      closeEventModal();
      if (refreshCallback && (stats.queued > 0 || stats.completed > 0)) refreshCallback();
    };

    const onKeyDown = (e) => {
      if (lightbox.isOpen()) return;
      const tag = (e.target && e.target.tagName) || "";
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Escape") {
        e.preventDefault();
        finishAndClose();
      } else if (!typing && e.key === "ArrowLeft") {
        e.preventDefault();
        if (idx > 0) { idx -= 1; renderStep(); }
      } else if (!typing && (e.key === "ArrowRight" || e.key.toLowerCase() === "s")) {
        e.preventDefault();
        advanceSkip();
      } else if (e.key === "Enter" && !typing) {
        e.preventDefault();
        document.getElementById("rmBtnConfirmNext")?.click();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    backdrop._cleanup = () => {
      destroyRmMap();
      window.removeEventListener("keydown", onKeyDown);
    };
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finishAndClose();
    });

    const updateHeaderBadges = () => {
      const b = document.getElementById("rmProgressBadges");
      if (b) {
        b.innerHTML =
          `<span class="badge ok">${stats.completed} done</span>` +
          (inFlightCount > 0 ? ` <span class="badge info">${inFlightCount} saving…</span>` : "") +
          (stats.failed > 0 ? ` <span class="badge err">${stats.failed} failed</span>` : "") +
          ` <span class="badge muted">${stats.skipped} skipped</span>`;
      }
    };

    const advanceNext = () => {
      if (idx < items.length - 1) {
        idx += 1;
        renderStep();
      } else {
        renderDone();
      }
    };

    const advanceSkip = () => {
      stats.skipped += 1;
      advanceNext();
    };

    const runBackgroundCommit = async (entry, payload) => {
      inFlightCount += 1;
      updateHeaderBadges();
      const { nextName, nextTitle, nextLocation, nextGeo, nextBody, editEnabled, readmeChanged } = payload;
      try {
        const saved = await catalog.saveEventDraft(entry.folderId, {
          eventId: nextName || entry.eventId,
          title: nextTitle,
          date_start: entry.dateStart,
          date_end: entry.dateEnd,
          location: nextLocation,
          geo: nextGeo,
          people: entry.people || [],
          tags: entry.tags || [],
          cover: entry.cover || "",
          visibility: entry.visibility || "private",
          body: nextBody,
          relPath: entry.relPath,
          year: entry.year,
          currentName: entry.currentName,
          targetFolderName: nextName,
        });
        state.eventCuration.draftsByFolderId[entry.folderId] = saved;

        const oldName = entry.currentName;
        if (editEnabled) {
          if (nextName && nextName !== oldName) {
            const res = await catalog.renameDriveFolderLive(entry.folderId, nextName);
            applyLocalFolderRename(entry.folderId, res);
            entry.currentName = res.newName;
            entry.relPath = res.newRelPath;
            entry.targetFolderName = res.newName;
          }
          if (readmeChanged && entry.readmeStatus === "ready") {
            const md = formatEventReadme(
              {
                id: nextName || entry.eventId,
                title: nextTitle,
                date_start: entry.dateStart,
                date_end: entry.dateEnd,
                location: nextLocation,
                geo: nextGeo,
                people: entry.people || [],
                tags: entry.tags || [],
                cover: entry.cover || "",
                visibility: entry.visibility || "private",
              },
              nextBody
            );
            await catalog.updateDriveReadmeLive(entry.folderId, md);
          }
          stats.completed += 1;
          showToast(`✓ ${oldName} → ${nextName}`, "ok", 1800);
        } else {
          if (nextName && nextName !== oldName) {
            await catalog.queueOperation({
              type: "rename",
              targetType: "folder",
              driveFileId: entry.folderId,
              fromRootId: "primary",
              fromRootRole: "canonical",
              fromState: "present",
              fromParentId: entry.parentId || "",
              fromRelPath: entry.relPath,
              fromName: oldName,
              targetName: nextName,
              targetRelPath: `library/${entry.year}/${nextName}`,
              reason: `Event folder standardization (ADR-0010): ${oldName} -> ${nextName}`,
              requestedBy: auth.currentUser?.email || null,
            });
          }
          stats.completed += 1;
          showToast(`Queued ${oldName} → ${nextName}`, "ok", 1600);
        }
      } catch (err) {
        stats.failed += 1;
        showToast(`✕ ${entry.currentName}: ${err.message}`, "err", 4500);
      } finally {
        inFlightCount = Math.max(0, inFlightCount - 1);
        updateHeaderBadges();
      }
    };

    const renderDone = () => {
      destroyRmMap();
      backdrop.innerHTML = `
        <div class="ev-modal">
          <div class="ev-modal-header">
            <strong style="font-size:1rem;">Rename Review Complete</strong>
            <button type="button" class="secondary icon-btn" id="rmBtnClose">Close</button>
          </div>
          <div class="ev-modal-body" style="align-items:center;text-align:center;padding:2.2rem 1.5rem;">
            <div style="font-size:2.4rem;">✓</div>
            <h3>Reviewed ${items.length} folder${items.length === 1 ? "" : "s"}</h3>
            <p class="muted" id="rmDoneStats">
              Completed: <strong>${stats.completed}</strong> &middot;
              Saving in background: <strong>${inFlightCount}</strong> &middot;
              Failed: <strong>${stats.failed}</strong> &middot;
              Skipped: <strong>${stats.skipped}</strong>
            </p>
          </div>
          <div class="ev-modal-footer" style="justify-content:flex-end;">
            <button type="button" id="rmBtnDone">Done &amp; Refresh List</button>
          </div>
        </div>`;
      document.getElementById("rmBtnClose")?.addEventListener("click", finishAndClose);
      document.getElementById("rmBtnDone")?.addEventListener("click", finishAndClose);
    };

    const lookupPlaceName = async (lat, lng) => {
      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=14&addressdetails=1`;
        const resp = await fetch(url, { headers: { Accept: "application/json" } });
        if (!resp.ok) return "";
        const data = await resp.json();
        const a = data.address || {};
        const city = a.city || a.town || a.village || a.suburb || a.county || a.state || "";
        const country = a.country || "";
        const parts = [city, country].filter(Boolean);
        return parts.join(", ") || (data.display_name ? data.display_name.split(",").slice(0, 2).join(",").trim() : "");
      } catch (_err) {
        return "";
      }
    };

    const renderStep = () => {
      destroyRmMap();
      const stepToken = ++rmStepToken;
      const entry = items[idx];
      const editEnabled = state.eventCuration.driveEditConfig.enabled;
      const pct = Math.round(((idx + 1) / items.length) * 100);
      const isCanon = isCanonicalEventFolderName(entry.targetFolderName);
      const initialBody = syncMarkdownHeadingTitle(entry.body || "", entry.title);
      let activeGpsPoints = [];
      let selectedAnchor = null;
      const existingGeo = parseGeoCoords(entry.geo || "");
      if (existingGeo.valid && !existingGeo.empty) {
        selectedAnchor = { lat: existingGeo.lat, lng: existingGeo.lng };
      }

      backdrop.innerHTML = `
        <div class="ev-modal full">
          <div class="ev-modal-header">
            <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
              <strong style="font-size:1.02rem;">Review &amp; Rename (${idx + 1} / ${items.length})</strong>
              <span id="rmProgressBadges" style="display:inline-flex;gap:0.35rem;flex-wrap:wrap;"></span>
              ${eventCategoryBadge(entry.parsed?.category)}
              ${readmeStatusBadge(entry.readmeStatus)}
            </div>
            <div style="display:flex;gap:0.4rem;align-items:center;">
              <button type="button" class="secondary icon-btn" id="rmBtnOpenCurate">Full Curate</button>
              <button type="button" class="secondary icon-btn" id="rmBtnClose">Close (Esc)</button>
            </div>
          </div>
          <div class="progress-track" style="border-radius:0;height:4px;flex-shrink:0;"><div class="progress-fill" style="width:${pct}%;"></div></div>

          <div class="ev-modal-body">
            <div class="ev-modal-2col">
              <div style="display:flex;flex-direction:column;gap:0.75rem;min-width:0;">
                <div class="ev-rename-diff" style="padding:0.65rem 0.85rem;">
                  <div class="ev-diff-box">
                    <div class="ev-diff-label">Current (${esc(entry.year)})</div>
                    <div class="ev-diff-name" style="font-size:0.85rem;">${esc(entry.currentName)}</div>
                  </div>
                  <div style="font-size:1.15rem;color:var(--accent);text-align:center;">→</div>
                  <div class="ev-diff-box">
                    <div class="ev-diff-label" style="display:flex;justify-content:space-between;align-items:center;gap:0.35rem;">
                      <span>New Folder Name</span>
                      <button id="rmBtnGenericYear" type="button" class="secondary icon-btn" style="padding:0.08rem 0.4rem;font-size:0.68rem;" title="Convert to YYYY-00-00_slug year collection">Set ${esc(entry.year || "YYYY")}-00-00</button>
                    </div>
                    <input id="rmTargetInput" type="text" class="mono" style="width:100%;font-weight:700;padding:0.35rem 0.5rem;font-size:0.85rem;" value="${esc(entry.targetFolderName)}" />
                    <div id="rmTargetVal" class="ev-val-msg ${isCanon ? "ok" : "warn"}">
                      ${isCanon ? "✓ Valid canonical name" : "⚠ Expected YYYY-MM-DD_slug, YYYY-00-00_slug, or YYYY-MM-DD_to_MM-DD_slug"}
                    </div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="rmTitleInput">Event Title (Frontmatter + # Heading)</label>
                    <input id="rmTitleInput" type="text" value="${esc(entry.title)}" />
                  </div>
                  <div class="form-field">
                    <label>Dates &amp; Photos</label>
                    <div class="muted" style="font-size:0.82rem;padding:0.45rem 0;">
                      <span class="mono">${esc(entry.dateStart || "—")}${entry.dateEnd && entry.dateEnd !== entry.dateStart ? ` → ${esc(entry.dateEnd)}` : ""}</span>
                      ${entry.durationDays ? ` (${entry.durationDays}d)` : ""} &middot;
                      <strong>${entry.totalFiles.toLocaleString()}</strong> files (${esc(formatBytes(entry.totalBytes))})
                    </div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="rmLocationInput" style="display:flex;justify-content:space-between;align-items:center;">
                      <span>Location</span>
                      <button id="rmBtnLookupPlace" type="button" class="link-btn" style="font-size:0.72rem;" disabled>Lookup name</button>
                    </label>
                    <input id="rmLocationInput" type="text" placeholder="Auto-filled from GPS pin or edit…" value="${esc(entry.location || "")}" />
                  </div>
                  <div class="form-field">
                    <label for="rmGeoInput" style="display:flex;justify-content:space-between;align-items:center;">
                      <span>Coordinates (lat, lng)</span>
                      <button id="rmBtnUseCentroid" type="button" class="link-btn" style="font-size:0.72rem;" disabled>Use centroid</button>
                    </label>
                    <input id="rmGeoInput" type="text" class="mono" placeholder="Click a GPS photo or the map…" value="${esc(entry.geo || "")}" />
                  </div>
                </div>

                <div>
                  <div class="section-heading" style="margin-bottom:0.3rem;">
                    <span>Geotagged Photos in Folder</span>
                    <span id="rmGpsSpreadBadge" class="badge muted">Loading…</span>
                  </div>
                  <div id="rmGpsList" class="rm-gps-list">
                    <div class="muted" style="font-size:0.78rem;">Scanning folder for geotagged photos…</div>
                  </div>
                </div>

                <div>
                  <div class="section-heading" style="margin-bottom:0.3rem;">
                    <span>README.md Preview (live)</span>
                  </div>
                  <pre id="rmReadmePreview" class="event-readme-preview" style="min-height:175px;max-height:220px;overflow:auto;"></pre>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:0.85rem;min-width:0;">
                <div>
                  <div class="section-heading" style="margin-bottom:0.35rem;">
                    <span>Folder Preview (up to 5 photos)</span>
                    <span id="rmPreviewCount" class="muted" style="font-size:0.76rem;">Loading…</span>
                  </div>
                  <div id="rmPreviewStrip" class="rm-preview-strip">
                    <div class="rm-preview-tile muted mono" style="font-size:0.7rem;">…</div>
                    <div class="rm-preview-tile muted mono" style="font-size:0.7rem;">…</div>
                    <div class="rm-preview-tile muted mono" style="font-size:0.7rem;">…</div>
                    <div class="rm-preview-tile muted mono" style="font-size:0.7rem;">…</div>
                    <div class="rm-preview-tile muted mono" style="font-size:0.7rem;">…</div>
                  </div>
                </div>

                <div>
                  <div class="section-heading" style="margin-bottom:0.35rem;">
                    <span>Location Map (click map or photo pin to confirm)</span>
                  </div>
                  <div id="rmMapBox" class="rm-map-box"></div>
                </div>

                ${
                  !editEnabled
                    ? `<div class="banner warn" style="margin:0;font-size:0.8rem;">Drive Edit Mode is <strong>OFF</strong> — Confirm will save your draft and <strong>queue</strong> the rename.</div>`
                    : `<div class="muted" style="font-size:0.78rem;">⚡ <strong>Non-blocking:</strong> Confirm immediately advances to the next folder while Drive updates finish in the background.</div>`
                }
              </div>
            </div>
          </div>

          <div class="ev-modal-footer">
            <div style="display:flex;gap:0.45rem;align-items:center;">
              <button type="button" class="secondary" id="rmBtnPrev" ${idx <= 0 ? "disabled" : ""}>← Prev</button>
              <span id="rmStatusMsg" class="muted" style="font-size:0.78rem;"></span>
            </div>
            <div style="display:flex;gap:0.5rem;">
              <button type="button" class="secondary" id="rmBtnSkip">Skip (S)</button>
              <button type="button" id="rmBtnConfirmNext">
                ${editEnabled ? "Confirm & Rename → Next" : "Save & Queue → Next"}
              </button>
            </div>
          </div>
        </div>`;

      updateHeaderBadges();

      const targetInput = document.getElementById("rmTargetInput");
      const titleInput = document.getElementById("rmTitleInput");
      const locInput = document.getElementById("rmLocationInput");
      const geoInput = document.getElementById("rmGeoInput");
      const valEl = document.getElementById("rmTargetVal");
      const confirmBtn = document.getElementById("rmBtnConfirmNext");
      const lookupBtn = document.getElementById("rmBtnLookupPlace");
      const centroidBtn = document.getElementById("rmBtnUseCentroid");
      const previewPre = document.getElementById("rmReadmePreview");

      const refreshRmPreview = () => {
        const nextFolder = (targetInput?.value || "").trim();
        const nextTitle = (titleInput?.value || "").trim();
        const nextLoc = (locInput?.value || "").trim();
        const nextGeo = (geoInput?.value || "").trim();
        const canon = isCanonicalEventFolderName(nextFolder);
        if (valEl) {
          valEl.className = `ev-val-msg ${canon ? "ok" : "warn"}`;
          valEl.textContent = canon
            ? "✓ Valid canonical name"
            : "⚠ Expected YYYY-MM-DD_slug, YYYY-00-00_slug, or YYYY-MM-DD_to_MM-DD_slug";
        }
        const invalidName = !nextFolder || /[\\/\x00-\x1F\x7F]/.test(nextFolder);
        if (confirmBtn) confirmBtn.disabled = invalidName;
        const geoOk = parseGeoCoords(nextGeo);
        if (lookupBtn) lookupBtn.disabled = !(geoOk.valid && !geoOk.empty);

        const bodyWithHeading = syncMarkdownHeadingTitle(initialBody, nextTitle);
        if (previewPre) {
          previewPre.textContent = formatEventReadme(
            {
              id: nextFolder || entry.eventId,
              title: nextTitle,
              date_start: entry.dateStart,
              date_end: entry.dateEnd,
              location: nextLoc,
              geo: nextGeo,
              people: entry.people || [],
              tags: entry.tags || [],
              cover: entry.cover || "",
              visibility: entry.visibility || "private",
            },
            bodyWithHeading
          );
        }
      };

      const setSelectedPin = (lat, lng, { autoLookup = false } = {}) => {
        const latFixed = Number(lat).toFixed(5);
        const lngFixed = Number(lng).toFixed(5);
        selectedAnchor = { lat: Number(latFixed), lng: Number(lngFixed) };
        if (geoInput) geoInput.value = `${latFixed}, ${lngFixed}`;
        if (rmMap && typeof L !== "undefined") {
          if (rmSelectedMarker) {
            rmSelectedMarker.setLatLng([selectedAnchor.lat, selectedAnchor.lng]);
          } else {
            rmSelectedMarker = L.marker([selectedAnchor.lat, selectedAnchor.lng]).addTo(rmMap);
          }
        }
        renderGpsList();
        refreshRmPreview();
        if (autoLookup && locInput && !locInput.value.trim()) {
          lookupPlaceName(selectedAnchor.lat, selectedAnchor.lng).then((place) => {
            if (place && stepToken === rmStepToken && locInput && !locInput.value.trim()) {
              locInput.value = place;
              refreshRmPreview();
            }
          });
        }
      };

      const renderGpsList = () => {
        const listEl = document.getElementById("rmGpsList");
        const spreadEl = document.getElementById("rmGpsSpreadBadge");
        if (!listEl || !spreadEl) return;
        if (!activeGpsPoints.length) {
          spreadEl.className = "badge muted";
          spreadEl.textContent = "No GPS found";
          listEl.innerHTML = `<div class="muted" style="font-size:0.78rem;">No geotagged photos in the first 40 files — click the map or enter coordinates manually.</div>`;
          if (centroidBtn) centroidBtn.disabled = true;
          return;
        }
        const sum = summarizeGeotaggedPoints(activeGpsPoints, selectedAnchor);
        if (centroidBtn) centroidBtn.disabled = !sum.centroid;
        spreadEl.className = `badge ${sum.maxSpreadKm < 1 ? "ok" : sum.maxSpreadKm < 25 ? "warn" : "err"}`;
        spreadEl.textContent = `${sum.count} GPS · spread ${formatDistance(sum.maxSpreadKm)}`;

        listEl.innerHTML = sum.pointsWithDistance
          .map((p, i) => {
            const isSel =
              selectedAnchor &&
              Math.abs(Number(p.lat) - selectedAnchor.lat) < 0.0002 &&
              Math.abs(Number(p.lng) - selectedAnchor.lng) < 0.0002;
            return `<button type="button" class="rm-gps-item${isSel ? " active" : ""}" data-rm-gps-idx="${i}">
              <span class="truncate"><strong>${esc(p.name)}</strong> <span class="mono muted">${Number(p.lat).toFixed(4)}, ${Number(p.lng).toFixed(4)}</span></span>
              <span class="badge ${p.distanceKm < 0.5 ? "ok" : "muted"}">${formatDistance(p.distanceKm)}</span>
            </button>`;
          })
          .join("");
        listEl.querySelectorAll("[data-rm-gps-idx]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const pt = activeGpsPoints[Number(btn.dataset.rmGpsIdx)];
            if (pt) {
              setSelectedPin(pt.lat, pt.lng, { autoLookup: true });
              if (rmMap) rmMap.setView([pt.lat, pt.lng], Math.max(rmMap.getZoom(), 14));
            }
          });
        });
      };

      const initRmMap = (gpsPoints) => {
        const box = document.getElementById("rmMapBox");
        if (!box || typeof L === "undefined") {
          if (box) box.innerHTML = `<div class="muted" style="padding:1rem;font-size:0.8rem;">Map library unavailable.</div>`;
          return;
        }
        const initialCenter = selectedAnchor
          ? [selectedAnchor.lat, selectedAnchor.lng]
          : gpsPoints.length
          ? [gpsPoints[0].lat, gpsPoints[0].lng]
          : [15.5, 105.0];
        const initialZoom = selectedAnchor || gpsPoints.length ? 13 : 3;

        rmMap = L.map(box, { zoomControl: true }).setView(initialCenter, initialZoom);
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "&copy; OpenStreetMap",
        }).addTo(rmMap);

        const boundsPts = [];
        for (const pt of gpsPoints) {
          boundsPts.push([pt.lat, pt.lng]);
          const cm = L.circleMarker([pt.lat, pt.lng], {
            radius: 7,
            color: "#0284c7",
            fillColor: "#38bdf8",
            fillOpacity: 0.85,
            weight: 2,
          })
            .addTo(rmMap)
            .bindTooltip(esc(pt.name));
          cm.on("click", () => setSelectedPin(pt.lat, pt.lng, { autoLookup: true }));
        }
        if (selectedAnchor) {
          rmSelectedMarker = L.marker([selectedAnchor.lat, selectedAnchor.lng]).addTo(rmMap);
          boundsPts.push([selectedAnchor.lat, selectedAnchor.lng]);
        }
        if (boundsPts.length >= 2) {
          rmMap.fitBounds(boundsPts, { padding: [32, 32], maxZoom: 15 });
        } else if (boundsPts.length === 1) {
          rmMap.setView(boundsPts[0], 14);
        }
        rmMap.on("click", (ev) => {
          setSelectedPin(ev.latlng.lat, ev.latlng.lng, { autoLookup: false });
        });
        setTimeout(() => { if (rmMap) rmMap.invalidateSize(); }, 80);
      };

      [targetInput, titleInput, locInput, geoInput].forEach((el) => {
        el?.addEventListener("input", refreshRmPreview);
      });
      document.getElementById("rmBtnGenericYear")?.addEventListener("click", () => {
        const y = entry.year || "2026";
        const slugBasis = targetInput?.value || titleInput?.value || entry.currentName;
        if (targetInput) {
          targetInput.value = buildEventFolderNameFromDates(`${y}-00-00`, `${y}-00-00`, slugBasis);
        }
        refreshRmPreview();
      });
      lookupBtn?.addEventListener("click", async () => {
        const g = parseGeoCoords(geoInput?.value || "");
        if (!g.valid || g.empty) return;
        lookupBtn.textContent = "Looking up…";
        const place = await lookupPlaceName(g.lat, g.lng);
        if (stepToken === rmStepToken) {
          lookupBtn.textContent = "Lookup name";
          if (place && locInput) {
            locInput.value = place;
            refreshRmPreview();
          } else {
            showToast("No place name found for coordinates", "warn", 1800);
          }
        }
      });
      centroidBtn?.addEventListener("click", () => {
        const sum = summarizeGeotaggedPoints(activeGpsPoints);
        if (sum.centroid) {
          setSelectedPin(sum.centroid.lat, sum.centroid.lng, { autoLookup: true });
          if (rmMap) rmMap.setView([sum.centroid.lat, sum.centroid.lng], Math.max(rmMap.getZoom(), 14));
        }
      });

      document.getElementById("rmBtnClose")?.addEventListener("click", finishAndClose);
      document.getElementById("rmBtnPrev")?.addEventListener("click", () => {
        if (idx > 0) { idx -= 1; renderStep(); }
      });
      document.getElementById("rmBtnSkip")?.addEventListener("click", advanceSkip);
      document.getElementById("rmBtnOpenCurate")?.addEventListener("click", () => {
        destroyRmMap();
        closeEventModal();
        openEventEditorDrawer(items, idx, refreshCallback);
      });

      confirmBtn?.addEventListener("click", () => {
        const nextName = (targetInput?.value || "").trim();
        const nextTitle = (titleInput?.value || "").trim() || entry.title;
        const nextLocation = (locInput?.value || "").trim();
        const nextGeo = (geoInput?.value || "").trim();
        if (!nextName || /[\\/\x00-\x1F\x7F]/.test(nextName)) return;

        const nextBody = syncMarkdownHeadingTitle(initialBody, nextTitle);
        const readmeChanged =
          nextTitle !== (entry.title || "") ||
          nextLocation !== (entry.location || "") ||
          nextGeo !== (entry.geo || "") ||
          nextName !== (entry.currentName || "");

        stats.queued += 1;
        runBackgroundCommit(entry, {
          nextName,
          nextTitle,
          nextLocation,
          nextGeo,
          nextBody,
          editEnabled,
          readmeChanged,
        });
        advanceNext();
      });

      refreshRmPreview();

      catalog
        .fetchFolderPreviewAndGps(entry.folderId, { maxFiles: 40 })
        .then(({ previewFiles, gpsFiles }) => {
          if (stepToken !== rmStepToken) return;

          const strip = document.getElementById("rmPreviewStrip");
          const pCount = document.getElementById("rmPreviewCount");
          if (pCount) {
            pCount.textContent = previewFiles.length
              ? `${previewFiles.length} shown of ${entry.totalFiles.toLocaleString()}`
              : "No image files found";
          }
          if (strip) {
            strip.innerHTML = previewFiles.length
              ? previewFiles
                  .map((f) => {
                    const fid = f.driveFileId || f.id;
                    const inner =
                      f.thumbStatus === "ready" && f.thumbPath
                        ? `<span class="photo-tile-fallback" data-thumb-for="${esc(fid)}" data-thumb-path="${esc(f.thumbPath)}">${esc((f.ext || "img").toUpperCase())}</span>`
                        : `<span class="photo-tile-fallback" data-thumb-for="${esc(fid)}">📷</span>`;
                    return `<button type="button" class="rm-preview-tile" data-rm-prev="${esc(fid)}" title="${esc(f.name)}">${inner}</button>`;
                  })
                  .join("")
              : `<div class="muted" style="grid-column:1/-1;font-size:0.8rem;">No image previews available.</div>`;
            strip.querySelectorAll("[data-rm-prev]").forEach((btn) => {
              btn.addEventListener("click", () => lightbox.open(previewFiles, btn.dataset.rmPrev));
            });
            hydrateThumbPlaceholders(strip, { autoGenerate: true, fileList: previewFiles });
          }

          activeGpsPoints = gpsFiles.map((f) => ({
            id: f.driveFileId || f.id,
            name: f.name,
            lat: Number(f.gps.lat),
            lng: Number(f.gps.lng),
          }));

          if (!selectedAnchor && activeGpsPoints.length > 0) {
            const sum = summarizeGeotaggedPoints(activeGpsPoints);
            if (sum.centroid) {
              selectedAnchor = sum.centroid;
              if (geoInput && !geoInput.value.trim()) {
                geoInput.value = `${sum.centroid.lat.toFixed(5)}, ${sum.centroid.lng.toFixed(5)}`;
              }
              if (locInput && !locInput.value.trim()) {
                lookupPlaceName(sum.centroid.lat, sum.centroid.lng).then((place) => {
                  if (place && stepToken === rmStepToken && locInput && !locInput.value.trim()) {
                    locInput.value = place;
                    refreshRmPreview();
                  }
                });
              }
            }
          }

          renderGpsList();
          initRmMap(activeGpsPoints);
          refreshRmPreview();
        })
        .catch(() => {
          if (stepToken !== rmStepToken) return;
          const pCount = document.getElementById("rmPreviewCount");
          if (pCount) pCount.textContent = "Preview load failed";
          renderGpsList();
          initRmMap([]);
        });
    };

    renderStep();
  }

  /**
   * Full-screen 2-column Event Curate Modal (ADR-0010).
   * - Uses full viewport width (no cramped right slide-over).
   * - Supports Prev/Next navigation through the frozen filtered list.
   * - Bidirectional date <-> folder-name sync + dynamic Rename enablement (fixes manual folders like "Trung Tam Pictures").
   * - Live frontmatter validation for every field.
   */
  function openEventEditorDrawer(entryOrQueue, startIndexOrRefresh = 0, maybeRefresh = null) {
    const isQueue = Array.isArray(entryOrQueue);
    const queue = isQueue ? entryOrQueue.slice() : [entryOrQueue];
    let idx = isQueue ? Math.max(0, Math.min(Number(startIndexOrRefresh) || 0, queue.length - 1)) : 0;
    const refreshCallback = isQueue ? maybeRefresh : startIndexOrRefresh;
    if (!queue.length) return;

    closeEventModal();
    let dirtyRefresh = false;

    const backdrop = document.createElement("div");
    backdrop.id = "evModalBackdrop";
    backdrop.className = "ev-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    document.body.appendChild(backdrop);

    const finishClose = () => {
      closeEventModal();
      if (refreshCallback && dirtyRefresh) refreshCallback();
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finishClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    backdrop._cleanup = () => window.removeEventListener("keydown", onKeyDown);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finishClose();
    });

    const renderModal = () => {
      const entry = queue[idx];
      const p = entry.parsed || {};
      const editEnabled = state.eventCuration.driveEditConfig.enabled;
      const initialReadme = formatEventReadme(
        {
          id: entry.eventId,
          title: entry.title,
          date_start: entry.dateStart,
          date_end: entry.dateEnd,
          location: entry.location,
          geo: entry.geo,
          people: entry.people,
          tags: entry.tags,
          cover: entry.cover,
          visibility: entry.visibility,
        },
        entry.body
      );

      backdrop.innerHTML = `
        <div class="ev-modal full">
          <div class="ev-modal-header">
            <div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;min-width:0;">
              <strong style="font-size:1.02rem;">Curate Event${queue.length > 1 ? ` (${idx + 1} / ${queue.length})` : ""}: <span class="mono">${esc(entry.currentName)}</span></strong>
              ${eventCategoryBadge(p.category)}
              ${readmeStatusBadge(entry.readmeStatus)}
              <span id="evOverallValBadge" class="badge muted">Checking…</span>
            </div>
            <div style="display:flex;gap:0.4rem;align-items:center;">
              <button id="evBtnOpenLibrary" type="button" class="secondary icon-btn">Browse Photos</button>
              <button id="evModalClose" type="button" class="secondary icon-btn">Close (Esc)</button>
            </div>
          </div>

          <div class="ev-modal-body">
            <div class="ev-modal-2col">
              <div class="form-stack">
                <div class="form-field">
                  <label for="evTargetFolder" style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;flex-wrap:wrap;">
                    <span>Standardized Folder Name</span>
                    <span style="display:inline-flex;gap:0.35rem;align-items:center;">
                      <label class="muted" style="font-size:0.72rem;display:inline-flex;gap:0.25rem;align-items:center;cursor:pointer;font-weight:500;">
                        <input id="evAutoSync" type="checkbox" checked /> Auto-sync dates &amp; ID
                      </label>
                      <button id="evBtnSlugFromTitle" type="button" class="secondary icon-btn" style="padding:0.15rem 0.45rem;font-size:0.72rem;">Build from Date + Title</button>
                    </span>
                  </label>
                  <input id="evTargetFolder" type="text" class="mono" placeholder="YYYY-MM-DD_event-slug" value="${esc(entry.targetFolderName)}" />
                  <div id="evValFolder" class="ev-val-msg"></div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="evId">Frontmatter ID</label>
                    <input id="evId" type="text" class="mono" value="${esc(entry.eventId)}" />
                    <div id="evValId" class="ev-val-msg"></div>
                  </div>
                  <div class="form-field">
                    <label for="evVisibility">Visibility Tier</label>
                    <select id="evVisibility">
                      <option value="private" ${entry.visibility === "private" ? "selected" : ""}>private (Owner only)</option>
                      <option value="shared" ${entry.visibility === "shared" ? "selected" : ""}>shared (Allowlisted Gmail)</option>
                      <option value="public" ${entry.visibility === "public" ? "selected" : ""}>public (No login required)</option>
                    </select>
                  </div>
                </div>

                <div class="form-field">
                  <label for="evTitle">Title</label>
                  <input id="evTitle" type="text" value="${esc(entry.title)}" />
                  <div id="evValTitle" class="ev-val-msg"></div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="evDateStart" style="display:flex;justify-content:space-between;align-items:center;gap:0.35rem;">
                      <span>date_start</span>
                      <button id="evBtnGenericYear" type="button" class="secondary icon-btn" style="padding:0.1rem 0.4rem;font-size:0.7rem;" title="Use YYYY-00-00 to sort generic collection to beginning of year">Set ${esc(entry.year || "YYYY")}-00-00</button>
                    </label>
                    <input id="evDateStart" type="text" class="mono" placeholder="YYYY-MM-DD or YYYY-00-00" value="${esc(entry.dateStart)}" />
                    <div id="evValDateStart" class="ev-val-msg"></div>
                  </div>
                  <div class="form-field">
                    <label for="evDateEnd">date_end</label>
                    <input id="evDateEnd" type="text" class="mono" placeholder="YYYY-MM-DD or YYYY-00-00" value="${esc(entry.dateEnd)}" />
                    <div id="evValDateEnd" class="ev-val-msg"></div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="evLocation">Location</label>
                    <input id="evLocation" type="text" placeholder="e.g. Ho Chi Minh City, Vietnam" value="${esc(entry.location)}" />
                  </div>
                  <div class="form-field">
                    <label for="evGeo">Coordinates (lat, lng)</label>
                    <input id="evGeo" type="text" class="mono" placeholder="e.g. 10.7769, 106.7009" value="${esc(entry.geo || "")}" />
                    <div id="evValGeo" class="ev-val-msg"></div>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="evPeople">People (comma-separated)</label>
                    <input id="evPeople" type="text" placeholder="e.g. Alice, Bob" value="${esc((entry.people || []).join(", "))}" />
                  </div>
                  <div class="form-field">
                    <label for="evTags">Tags (comma-separated)</label>
                    <input id="evTags" type="text" placeholder="e.g. travel, family" value="${esc((entry.tags || []).join(", "))}" />
                  </div>
                </div>

                <div class="form-field">
                  <label for="evCover">Cover Filename</label>
                  <input id="evCover" type="text" placeholder="e.g. IMG_0042.JPG" value="${esc(entry.cover)}" />
                </div>

                <div class="form-field">
                  <label for="evBody">Markdown Notes (below frontmatter)</label>
                  <textarea id="evBody" style="min-height:92px;" placeholder="Optional event description or highlights…">${esc(entry.body || "")}</textarea>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:0.85rem;">
                <div class="panel" style="margin:0;padding:0.85rem;">
                  <div class="kv-grid" style="font-size:0.8rem;">
                    <div class="kv-key">Current Path</div><div class="kv-val mono">${esc(entry.relPath)}</div>
                    <div class="kv-key">Folder ID</div><div class="kv-val mono">${esc(entry.folderId)}</div>
                    <div class="kv-key">Photos</div><div class="kv-val">${entry.totalFiles.toLocaleString()} (${esc(formatBytes(entry.totalBytes))})${entry.durationDays ? ` · ${entry.durationDays}d` : ""}</div>
                    <div class="kv-key">Hint</div><div class="kv-val muted">${esc(p.note || "—")}</div>
                  </div>
                </div>

                <div>
                  <div class="section-heading" style="margin-bottom:0.4rem;">
                    <span>README.md Preview</span>
                    <span style="display:inline-flex;gap:0.35rem;">
                      <button id="evBtnCopyReadme" type="button" class="secondary icon-btn">Copy</button>
                      <button id="evBtnDlReadme" type="button" class="secondary icon-btn">Download README.md</button>
                    </span>
                  </div>
                  <pre id="evReadmePreview" class="event-readme-preview" style="min-height:290px;">${esc(initialReadme)}</pre>
                </div>

                <div id="evValidationSummary" class="muted" style="font-size:0.79rem;"></div>
              </div>
            </div>
          </div>

          <div class="ev-modal-footer">
            <div style="display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap;">
              ${queue.length > 1 ? `<button id="evBtnPrev" type="button" class="secondary icon-btn" ${idx <= 0 ? "disabled" : ""}>← Prev</button>` : ""}
              ${queue.length > 1 ? `<button id="evBtnNext" type="button" class="secondary icon-btn" ${idx >= queue.length - 1 ? "disabled" : ""}>Next →</button>` : ""}
              <span id="evSaveMsg" class="muted" style="font-size:0.8rem;"></span>
            </div>
            <div style="display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap;">
              <button id="evBtnSaveDraft" type="button" class="secondary">Save Draft</button>
              <button id="evBtnSaveAndRename" type="button" class="secondary">Queue Rename</button>
              ${
                editEnabled
                  ? `<button id="evBtnRenameLive" type="button" class="secondary">Rename Folder Now</button>
                     <button id="evBtnUpdateReadmeLive" type="button">Update README.md on Drive</button>`
                  : ""
              }
            </div>
          </div>
        </div>`;

      const autoSyncChk = document.getElementById("evAutoSync");
      const targetInput = document.getElementById("evTargetFolder");
      const idInput = document.getElementById("evId");
      const titleInput = document.getElementById("evTitle");
      const dsInput = document.getElementById("evDateStart");
      const deInput = document.getElementById("evDateEnd");
      const renameLiveBtn = document.getElementById("evBtnRenameLive");
      const queueRenameBtn = document.getElementById("evBtnSaveAndRename");

      const buildCurrentMeta = () => ({
        id: (idInput?.value || "").trim(),
        title: (titleInput?.value || "").trim(),
        date_start: (dsInput?.value || "").trim(),
        date_end: (deInput?.value || "").trim(),
        location: (document.getElementById("evLocation")?.value || "").trim(),
        geo: (document.getElementById("evGeo")?.value || "").trim(),
        people: parseTagList(document.getElementById("evPeople")?.value || ""),
        tags: parseTagList(document.getElementById("evTags")?.value || ""),
        cover: (document.getElementById("evCover")?.value || "").trim(),
        visibility: document.getElementById("evVisibility")?.value || "private",
      });

      const setFieldVal = (elId, issue) => {
        const el = document.getElementById(elId);
        if (!el) return;
        if (!issue) {
          el.className = "ev-val-msg ok";
          el.textContent = "";
        } else {
          el.className = `ev-val-msg ${issue.level}`;
          el.textContent = `${issue.level === "err" ? "✕" : "⚠"} ${issue.message}`;
        }
      };

      const refreshPreviewAndValidation = () => {
        const targetVal = (targetInput?.value || "").trim();
        const meta = buildCurrentMeta();
        const v = validateEventFrontmatter(meta, targetVal, entry.year);

        const overall = document.getElementById("evOverallValBadge");
        if (overall) {
          if (v.clean) {
            overall.className = "badge ok";
            overall.textContent = "✓ All valid";
          } else if (v.errCount > 0) {
            overall.className = "badge err";
            overall.textContent = `${v.errCount} error${v.errCount === 1 ? "" : "s"}${v.warnCount ? ` · ${v.warnCount} warn` : ""}`;
          } else {
            overall.className = "badge warn";
            overall.textContent = `${v.warnCount} warning${v.warnCount === 1 ? "" : "s"}`;
          }
        }

        setFieldVal("evValFolder", v.byField.folder || (isCanonicalEventFolderName(targetVal) ? { level: "ok", message: "✓ Canonical" } : null));
        if (!v.byField.folder && isCanonicalEventFolderName(targetVal)) {
          const vf = document.getElementById("evValFolder");
          if (vf) { vf.className = "ev-val-msg ok"; vf.textContent = "✓ Valid canonical name"; }
        }
        setFieldVal("evValId", v.byField.id);
        setFieldVal("evValTitle", v.byField.title);
        setFieldVal("evValDateStart", v.byField.date_start);
        setFieldVal("evValDateEnd", v.byField.date_end);
        setFieldVal("evValGeo", v.byField.geo);

        const canRename =
          Boolean(targetVal) &&
          targetVal !== entry.currentName &&
          !/[\\/\x00-\x1F\x7F]/.test(targetVal);
        if (renameLiveBtn) renameLiveBtn.disabled = !canRename;
        if (queueRenameBtn) queueRenameBtn.disabled = !canRename;

        const md = formatEventReadme(meta, document.getElementById("evBody")?.value || "");
        const pre = document.getElementById("evReadmePreview");
        if (pre) pre.textContent = md;

        const sumEl = document.getElementById("evValidationSummary");
        if (sumEl) {
          sumEl.innerHTML = v.issues.length
            ? v.issues
                .map(
                  (i) =>
                    `<div class="ev-val-msg ${i.level}">${i.level === "err" ? "✕" : "⚠"} <strong>${esc(i.field)}:</strong> ${esc(i.message)}</div>`
                )
                .join("")
            : `<span class="ev-val-msg ok">✓ Folder name and frontmatter match ADR-0010.</span>`;
        }
      };

      // Bidirectional sync: dates <-> folder name <-> id
      let syncing = false;
      const onDateChanged = () => {
        if (!autoSyncChk?.checked || syncing) return;
        const ds = (dsInput?.value || "").trim();
        const de = (deInput?.value || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(ds)) return;
        syncing = true;
        const slugBasis = targetInput?.value || titleInput?.value || entry.currentName;
        const nextFolder = buildEventFolderNameFromDates(ds, de || ds, slugBasis);
        if (targetInput) targetInput.value = nextFolder;
        if (idInput) idInput.value = nextFolder;
        syncing = false;
      };
      const onFolderChanged = () => {
        if (!autoSyncChk?.checked || syncing) return;
        const val = (targetInput?.value || "").trim();
        const parsed = parseEventFolderName(val, entry.year);
        syncing = true;
        if (isCanonicalEventFolderName(val)) {
          if (dsInput && parsed.dateStart) dsInput.value = parsed.dateStart;
          if (deInput && parsed.dateEnd) deInput.value = parsed.dateEnd;
          if (idInput) idInput.value = val;
        }
        syncing = false;
      };

      dsInput?.addEventListener("input", () => { onDateChanged(); refreshPreviewAndValidation(); });
      dsInput?.addEventListener("change", () => { onDateChanged(); refreshPreviewAndValidation(); });
      deInput?.addEventListener("input", () => { onDateChanged(); refreshPreviewAndValidation(); });
      deInput?.addEventListener("change", () => { onDateChanged(); refreshPreviewAndValidation(); });
      targetInput?.addEventListener("input", () => { onFolderChanged(); refreshPreviewAndValidation(); });

      document.getElementById("evBtnGenericYear")?.addEventListener("click", () => {
        const y = entry.year || (dsInput?.value || "").slice(0, 4) || "2026";
        const genericDate = `${y}-00-00`;
        if (dsInput) dsInput.value = genericDate;
        if (deInput) deInput.value = genericDate;
        const slugBasis = targetInput?.value || titleInput?.value || entry.currentName;
        const built = buildEventFolderNameFromDates(genericDate, genericDate, slugBasis);
        if (targetInput) targetInput.value = built;
        if (idInput) idInput.value = built;
        refreshPreviewAndValidation();
      });

      document.getElementById("evBtnSlugFromTitle")?.addEventListener("click", () => {
        const ds = (dsInput?.value || "").trim();
        const de = (deInput?.value || "").trim();
        const title = (titleInput?.value || "").trim() || entry.currentName;
        const built = ds ? buildEventFolderNameFromDates(ds, de || ds, title) : `${entry.year}-${slugifyEventSegment(title) || "event"}`;
        if (targetInput) targetInput.value = built;
        if (idInput) idInput.value = built;
        refreshPreviewAndValidation();
      });

      ["evId", "evVisibility", "evTitle", "evLocation", "evGeo", "evCover", "evPeople", "evTags", "evBody"].forEach((fid) => {
        document.getElementById(fid)?.addEventListener("input", refreshPreviewAndValidation);
        document.getElementById(fid)?.addEventListener("change", refreshPreviewAndValidation);
      });

      document.getElementById("evModalClose")?.addEventListener("click", finishClose);
      document.getElementById("evBtnPrev")?.addEventListener("click", () => {
        if (idx > 0) { idx -= 1; renderModal(); }
      });
      document.getElementById("evBtnNext")?.addEventListener("click", () => {
        if (idx < queue.length - 1) { idx += 1; renderModal(); }
      });

      document.getElementById("evBtnCopyReadme")?.addEventListener("click", async () => {
        const md = formatEventReadme(buildCurrentMeta(), document.getElementById("evBody")?.value || "");
        const msg = document.getElementById("evSaveMsg");
        try {
          await navigator.clipboard.writeText(md);
          if (msg) msg.textContent = "Copied README.md to clipboard.";
        } catch (_err) {
          if (msg) msg.textContent = "Clipboard unavailable — use Download README.md.";
        }
      });

      document.getElementById("evBtnDlReadme")?.addEventListener("click", () => {
        const md = formatEventReadme(buildCurrentMeta(), document.getElementById("evBody")?.value || "");
        downloadTextFile("README.md", md);
      });

      document.getElementById("evBtnOpenLibrary")?.addEventListener("click", () => {
        closeEventModal();
        state.files.filterParent = entry.folderId;
        state.files.filterYear = "";
        state.files.filterRole = "canonical";
        state.files.filterCuration = "";
        state.files.filterState = "all";
        state.files.items = [];
        state.files.cursor = null;
        switchTab("library");
      });

      const syncEntryFromForm = (saved) => {
        entry.title = saved.title;
        entry.eventId = saved.eventId;
        entry.dateStart = saved.date_start;
        entry.dateEnd = saved.date_end;
        entry.durationDays = computeEventDurationDays(saved.date_start, saved.date_end);
        entry.location = saved.location;
        entry.geo = saved.geo;
        entry.hasGeo = Boolean(saved.location || saved.geo);
        entry.people = saved.people;
        entry.hasPeople = saved.people.length > 0;
        entry.tags = saved.tags;
        entry.cover = saved.cover;
        entry.visibility = saved.visibility;
        entry.body = saved.body;
        entry.targetFolderName = saved.targetFolderName;
      };

      const persistDraft = async (queueRename = false) => {
        const msg = document.getElementById("evSaveMsg");
        const meta = buildCurrentMeta();
        const targetFolderName = (targetInput?.value || "").trim();
        const body = (document.getElementById("evBody")?.value || "").trim();
        try {
          const saved = await catalog.saveEventDraft(entry.folderId, {
            ...meta,
            eventId: meta.id || targetFolderName || entry.currentName,
            relPath: entry.relPath,
            year: entry.year,
            currentName: entry.currentName,
            targetFolderName,
            body,
          });
          state.eventCuration.draftsByFolderId[entry.folderId] = saved;
          syncEntryFromForm(saved);
          dirtyRefresh = true;
          let note = "Saved draft to Firestore.";
          if (queueRename && targetFolderName && targetFolderName !== entry.currentName) {
            const op = await catalog.queueOperation({
              type: "rename",
              targetType: "folder",
              driveFileId: entry.folderId,
              fromRootId: "primary",
              fromRootRole: "canonical",
              fromState: "present",
              fromParentId: entry.parentId || "",
              fromRelPath: entry.relPath,
              fromName: entry.currentName,
              targetName: targetFolderName,
              targetRelPath: `library/${entry.year}/${targetFolderName}`,
              reason: `Event folder standardization (ADR-0010): ${entry.currentName} -> ${targetFolderName}`,
              requestedBy: auth.currentUser?.email || null,
            });
            note += ` Queued rename op ${op.id}.`;
          }
          if (msg) msg.textContent = note;
        } catch (err) {
          if (msg) msg.textContent = `Save failed: ${err.message}`;
        }
      };

      document.getElementById("evBtnSaveDraft")?.addEventListener("click", () => persistDraft(false));
      document.getElementById("evBtnSaveAndRename")?.addEventListener("click", () => persistDraft(true));

      renameLiveBtn?.addEventListener("click", async () => {
        const msg = document.getElementById("evSaveMsg");
        const targetFolderName = (targetInput?.value || "").trim();
        if (!targetFolderName || targetFolderName === entry.currentName) return;
        const ok = window.confirm(
          `Rename folder directly on Google Drive?\n\n${entry.currentName}  →  ${targetFolderName}`
        );
        if (!ok) return;
        if (msg) msg.textContent = "Renaming folder on Drive…";
        try {
          const res = await catalog.renameDriveFolderLive(entry.folderId, targetFolderName);
          applyLocalFolderRename(entry.folderId, res);
          entry.currentName = res.newName;
          entry.relPath = res.newRelPath;
          entry.targetFolderName = res.newName;
          dirtyRefresh = true;
          if (msg) msg.textContent = `Renamed on Drive: ${res.previousName} → ${res.newName}.`;
          refreshPreviewAndValidation();
        } catch (err) {
          if (msg) msg.textContent = `Rename failed: ${err.message}`;
        }
      });

      document.getElementById("evBtnUpdateReadmeLive")?.addEventListener("click", async () => {
        const msg = document.getElementById("evSaveMsg");
        const meta = buildCurrentMeta();
        const targetFolderName = (targetInput?.value || "").trim();
        const body = (document.getElementById("evBody")?.value || "").trim();
        const v = validateEventFrontmatter(meta, targetFolderName, entry.year);
        if (!v.valid) {
          if (msg) msg.textContent = `Fix ${v.errCount} validation error(s) before updating README.md.`;
          return;
        }
        const md = formatEventReadme(meta, body);
        const ok = window.confirm(
          `Overwrite existing README.md in ${entry.relPath} on Google Drive?`
        );
        if (!ok) return;
        if (msg) msg.textContent = "Updating README.md on Drive…";
        try {
          const res = await catalog.updateDriveReadmeLive(entry.folderId, md);
          const saved = await catalog.saveEventDraft(entry.folderId, {
            ...meta,
            eventId: meta.id || targetFolderName || entry.currentName,
            relPath: entry.relPath,
            year: entry.year,
            currentName: entry.currentName,
            targetFolderName,
            body,
            driveReadmeFileId: res.readmeFileId,
          });
          state.eventCuration.draftsByFolderId[entry.folderId] = saved;
          syncEntryFromForm(saved);
          const fHit = state.folders.find((f) => String(f.folderId || f.id) === entry.folderId);
          if (fHit) fHit.hasReadme = true;
          entry.readmeStatus = "ready";
          dirtyRefresh = true;
          if (msg) msg.textContent = `Updated README.md on Drive (file ${res.readmeFileId}).`;
        } catch (err) {
          if (msg) msg.textContent = `README update failed: ${err.message}`;
        }
      });

      refreshPreviewAndValidation();
    };

    renderModal();
  }

  function drawEventCurationView() {
    const ec = state.eventCuration;
    const analysis = classifyLibraryEventFolders(state.folders, ec.draftsByFolderId);
    const { summary, years, nonYearTop, events, nested } = analysis;
    const subfolderAudit = classifyEventSubfolders(nested, events, ec.draftsByFolderId);

    const folderDenom = summary.totalFolders || summary.totalEvents || 0;
    const canonPct = folderDenom
      ? Math.round((summary.canonicalCount / folderDenom) * 100)
      : 0;
    const readmeDone = summary.readmeReadyCount + summary.readmeDraftCount;
    const readmePct = folderDenom ? Math.round((readmeDone / folderDenom) * 100) : 0;
    const geoPct = folderDenom ? Math.round((summary.geotaggedCount / folderDenom) * 100) : 0;
    const peoplePct = folderDenom ? Math.round((summary.withPeopleCount / folderDenom) * 100) : 0;

    const q = ec.search.trim().toLowerCase();
    const filtered = events.filter((e) => {
      if (ec.filterYear && e.year !== ec.filterYear) return false;
      if (ec.filterStatus === "needs_rename" && !e.parsed.needsRename) return false;
      if (ec.filterStatus === "auto" && !e.parsed.autoTransferable) return false;
      if (ec.filterStatus === "single_day" && e.eventKind !== "single_day") return false;
      if (ec.filterStatus === "multi_day" && e.eventKind !== "multi_day") return false;
      if (ec.filterStatus === "year_collection" && !e.isYearCollection) return false;
      if (ec.filterStatus === "easy_single" && e.parsed.category !== "easy_single") return false;
      if (ec.filterStatus === "easy_range" && e.parsed.category !== "easy_range") return false;
      if (ec.filterStatus === "month_only" && e.parsed.category !== "month_only") return false;
      if (ec.filterStatus === "special_yearwide" && e.parsed.category !== "special_yearwide") return false;
      if (ec.filterStatus === "manual" && e.parsed.category !== "manual") return false;
      if (ec.filterStatus === "canonical" && e.parsed.category !== "canonical") return false;
      if (ec.filterReadme === "missing" && e.readmeStatus !== "missing") return false;
      if (ec.filterReadme === "draft" && e.readmeStatus !== "draft") return false;
      if (ec.filterReadme === "ready" && e.readmeStatus !== "ready") return false;
      if (ec.filterGeo === "has" && !e.hasGeo) return false;
      if (ec.filterGeo === "missing" && e.hasGeo) return false;
      if (ec.filterPeople === "has" && !e.hasPeople) return false;
      if (ec.filterPeople === "missing" && e.hasPeople) return false;
      if (q) {
        const hay = `${e.relPath} ${e.targetFolderName} ${e.title} ${e.location} ${e.geo} ${(e.people || []).join(" ")} ${(e.tags || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const filteredAutoRename = filtered.filter(
      (e) => e.parsed.autoTransferable && e.targetFolderName && e.targetFolderName !== e.currentName
    );
    const allNeedsRename = events.filter((e) => e.parsed.needsRename);
    const allMissingReadme = events.filter((e) => e.readmeStatus === "missing");
    const allMissingGeo = events.filter((e) => !e.hasGeo);
    const yearMismatchEntries = events.filter(
      (e) => e.dateStart && /^\d{4}/.test(e.dateStart) && e.dateStart.slice(0, 4) !== e.year
    );
    const idMismatchEntries = events.filter(
      (e) => e.draft && e.targetIsCanonical && e.eventId && e.eventId !== e.targetFolderName
    );
    const totalPages = Math.max(1, Math.ceil(filtered.length / ec.pageSize));
    if (ec.page > totalPages) ec.page = totalPages;
    if (ec.page < 1) ec.page = 1;
    const startIdx = (ec.page - 1) * ec.pageSize;
    const pageRows = filtered.slice(startIdx, startIdx + ec.pageSize);

    const yearsHtml = ec.showYears
      ? `<div class="table-wrap" style="margin-bottom:0.9rem;max-height:280px;overflow:auto;">
           <table class="event-year-grid">
             <thead>
               <tr>
                 <th>Year</th>
                 <th>Events</th>
                 <th>Canonical</th>
                 <th>Easy Single</th>
                 <th>Easy Range</th>
                 <th>Month Only</th>
                 <th>123x / Manual</th>
                 <th>README Done</th>
                 <th>Missing README</th>
                 <th>Files</th>
               </tr>
             </thead>
             <tbody>
               ${years
                 .map((y) => {
                   const activeCls = ec.filterYear === y.year ? " active" : "";
                   const manualTot = y.specialYearwideCount + y.manualCount;
                   const rmDone = y.readmeReadyCount + y.readmeDraftCount;
                   return `<tr class="event-year-row${activeCls}" data-ev-year-row="${esc(y.year)}" title="Click to filter ${esc(y.year)}">
                     <td class="mono"><strong>${esc(y.year)}</strong></td>
                     <td>${y.eventCount}</td>
                     <td>${y.canonicalCount ? `<span class="badge ok">${y.canonicalCount}</span>` : "0"}</td>
                     <td>${y.easySingleCount || "—"}</td>
                     <td>${y.easyRangeCount || "—"}</td>
                     <td>${y.monthOnlyCount || "—"}</td>
                     <td>${manualTot ? `<span class="badge warn">${manualTot}</span>` : "—"}</td>
                     <td>${rmDone ? `<span class="badge info">${rmDone}</span>` : "0"}</td>
                     <td>${y.readmeMissingCount}</td>
                     <td class="muted">${y.totalFiles.toLocaleString()}</td>
                   </tr>`;
                 })
                 .join("")}
             </tbody>
           </table>
         </div>`
      : "";

    const fixableSubfolders = subfolderAudit.items.filter(
      (i) => i.parsed.autoTransferable && i.targetFolderName !== i.currentName
    );
    const missingSubReadmeItems = subfolderAudit.items.filter(
      (i) => i.readmeStatus === "missing"
    );
    const subReadmeDone =
      subfolderAudit.summary.readmeReadyCount + subfolderAudit.summary.readmeDraftCount;
    const subReadmePct = subfolderAudit.summary.total
      ? Math.round((subReadmeDone / subfolderAudit.summary.total) * 100)
      : 100;
    const extraHtml = ec.showExtra
      ? `<div class="panel" style="margin-top:0.9rem;">
           <div class="section-heading" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;">
             <span>Non-Year Top Folders (${nonYearTop.length}) &amp; Nested Sub-Folders (${nested.length})</span>
             <span style="display:inline-flex;gap:0.4rem;align-items:center;flex-wrap:wrap;">
               <span class="badge ok">${subfolderAudit.summary.canonicalCount} YYYY-MM-DD</span>
               <span class="badge ${subfolderAudit.summary.readmeMissingCount ? "warn" : "ok"}">${subReadmeDone}/${subfolderAudit.summary.total} README (${subReadmePct}%)</span>
               ${subfolderAudit.summary.fixableCount ? `<span class="badge warn">${subfolderAudit.summary.fixableCount} rename fixable</span>` : ""}
               ${subfolderAudit.summary.manualCount ? `<span class="badge muted">${subfolderAudit.summary.manualCount} manual</span>` : ""}
               ${missingSubReadmeItems.length ? `<button type="button" class="icon-btn" id="btnFixMissingSubReadmes">Fix Missing Subfolder READMEs (${missingSubReadmeItems.length})</button>` : ""}
               ${missingSubReadmeItems.length ? `<button type="button" class="secondary icon-btn" id="btnExportSubReadmeBundle" title="Download a JSON bundle of missing day-level README.md templates (for Drive owner / Apps Script upload)">Export README Bundle</button>` : ""}
               ${fixableSubfolders.length ? `<button type="button" class="secondary icon-btn" id="btnQueueFixableSubfolders">Queue ${fixableSubfolders.length} Rename Fixes</button>` : ""}
             </span>
           </div>
           <p class="muted" style="font-size:0.8rem;margin-bottom:0.65rem;">
             Multi-day event subfolders are checked against <span class="mono">YYYY-MM-DD_event-slug</span> and day-level <span class="mono">README.md</span> (location, GPS, and optional <em>## Story</em>). Click <strong>Check README.md on Drive</strong> above to refresh Drive presence.
           </p>
           <div class="summary-chips" style="margin-bottom:0.65rem;">
             ${nonYearTop
               .map(
                 (n) =>
                   `<span class="summary-chip mono">${esc(n.relPath)} <strong>${n.totalFiles.toLocaleString()}</strong></span>`
               )
               .join("")}
           </div>
           <div class="table-wrap" style="max-height:400px;overflow:auto;">
             <table>
               <thead><tr><th>Nested Path</th><th>Name Status</th><th>README</th><th>Suggested Name</th><th>Files</th><th>Action</th></tr></thead>
               <tbody>
                 ${subfolderAudit.items
                   .slice(0, 200)
                   .map(
                     (n) => `<tr>
                       <td class="mono" style="word-break:break-word;">${esc(n.relPath)}</td>
                       <td>${
                         n.parsed.category === "canonical"
                           ? `<span class="badge ok">canonical</span>`
                           : n.parsed.category === "fixable"
                           ? `<span class="badge warn">fixable</span>`
                           : `<span class="badge muted">manual</span>`
                       }</td>
                       <td>${readmeStatusBadge(n.readmeStatus)}${n.hasGeo ? ` <span class="badge ok" title="Has location/GPS">geo</span>` : ""}</td>
                       <td class="mono" style="word-break:break-word;">${
                         n.targetFolderName !== n.currentName ? esc(n.targetFolderName) : "—"
                       }</td>
                       <td>${n.totalFiles.toLocaleString()}</td>
                       <td style="white-space:nowrap;display:flex;gap:0.3rem;flex-wrap:wrap;">
                         <button type="button" class="secondary icon-btn" data-curate-sub="${esc(n.folderId)}" title="Edit day-level README.md frontmatter, location, GPS &amp; story">Curate</button>
                         ${n.readmeStatus === "missing" ? `<button type="button" class="secondary icon-btn" data-dl-sub-readme="${esc(n.folderId)}" title="Download README.md template for this day">README.md</button>` : ""}
                         ${
                           n.targetFolderName !== n.currentName && n.parsed.autoTransferable
                             ? ec.driveEditConfig.enabled
                               ? `<button type="button" class="icon-btn" data-live-rename-sub="${esc(n.folderId)}">Rename Now</button>`
                               : `<button type="button" class="secondary icon-btn" data-queue-rename-sub="${esc(n.folderId)}">Queue</button>`
                             : ""
                         }
                       </td>
                     </tr>`
                   )
                   .join("")}
               </tbody>
             </table>
           </div>
           ${subfolderAudit.items.length > 200 ? `<p class="muted" style="font-size:0.76rem;margin-top:0.4rem;">Showing first 200 of ${subfolderAudit.items.length} event sub-folders.</p>` : ""}
         </div>`
      : "";

    viewContent.innerHTML = `
      <div class="prompt-strip">
        <span>
          <strong>Event Curation (ADR-0010):</strong>
          Standardize <span class="mono">library/YYYY/</span> folders to <span class="mono">YYYY-MM-DD_event-slug</span>, <span class="mono">YYYY-00-00_event-slug</span> (generic year bucket), or <span class="mono">YYYY-MM-DD_to_MM-DD_event-slug</span>, curate <span class="mono">README.md</span> frontmatter &amp; visibility, and export <span class="mono">data/catalog.json</span>.
        </span>
      </div>

      <div class="edit-mode-bar${ec.driveEditConfig.enabled ? " enabled" : ""}">
        <label class="switch-toggle" for="evDriveEditToggle">
          <input id="evDriveEditToggle" type="checkbox" ${ec.driveEditConfig.enabled ? "checked" : ""} />
          <span>Drive Edit Mode (Service Account): ${ec.driveEditConfig.enabled ? `<span class="badge warn">ON — Edit Enabled</span>` : `<span class="badge muted">OFF — Read-only</span>`}</span>
        </label>
        <span class="muted" style="font-size:0.78rem;">
          ${
            ec.driveEditConfig.enabled
              ? `Active (enforced server-side via <span class="mono">syncState/drive_edit</span>). Can rename existing folders &amp; update existing <span class="mono">README.md</span> files when <span class="mono">indexer@photo-gc.iam.gserviceaccount.com</span> has <strong>Editor</strong> access. Cannot create new files.`
              : `Read-only default. Enable deliberately to allow renaming existing folders and updating existing <span class="mono">README.md</span> files via the service account (cannot create new files).`
          }
        </span>
      </div>

      <section class="catalog-status-card" aria-label="catalog.json status and actions">
        <div class="catalog-status-meta">
          <strong style="font-size:0.9rem;">Sync &amp; <span class="mono">data/catalog.json</span></strong>
          <div class="muted" style="font-size:0.78rem;">
            ${
              ec.statsDoc
                ? `Last README sync: <strong>${esc(formatTimestamp(ec.statsDoc.lastReadmeSyncAt))}</strong> · Last folder check: <strong>${esc(formatTimestamp(ec.statsDoc.lastFolderCheckAt))}</strong> · Catalog snapshot: <strong>${esc(formatTimestamp(ec.statsDoc.lastCatalogUpdatedAt || ec.statsDoc.updatedAt))}</strong>`
                : `No <span class="mono">stats/events</span> snapshot yet — click <strong>Check README.md on Drive</strong> to detect &amp; parse all existing <span class="mono">README.md</span> files.`
            }
          </div>
          <div class="chip-row" style="margin-top:0.2rem;">
            <span class="badge ok">README on Drive: ${summary.readmeReadyCount}</span>
            <span class="badge info">Canonical: ${summary.canonicalCount}/${summary.totalFolders}</span>
            <span class="badge ${summary.geotaggedCount ? "ok" : "warn"}">Geotagged: ${summary.geotaggedCount}/${summary.totalFolders}</span>
            <span class="badge ${summary.withPeopleCount ? "ok" : "warn"}">People: ${summary.withPeopleCount}/${summary.totalFolders}</span>
            <span class="badge muted">Public: ${events.filter((e) => e.visibility === "public").length} · Shared: ${events.filter((e) => e.visibility === "shared").length} · Private: ${events.filter((e) => e.visibility === "private").length}</span>
          </div>
        </div>
        <div class="chip-row">
          <button id="btnSyncReadmesDrive" type="button" class="icon-btn" title="Check all README.md files in Google Drive and parse their YAML frontmatter into Firestore (read-only)">Check README.md on Drive</button>
          <button id="btnRefreshEventFoldersDrive" type="button" class="secondary icon-btn" title="Re-fetch folder names directly from Google Drive to refresh canonical naming status (read-only)">Check Folder Names</button>
          <button id="btnUpdateEventCatalog" type="button" class="secondary icon-btn" title="Compute and save catalog summary snapshot to Firestore stats/events">Update catalog.json</button>
          <button id="btnExportEventCatalog" type="button" class="secondary icon-btn" title="Download portable data/catalog.json">Download catalog.json</button>
        </div>
      </section>

      <section class="kpi-grid" aria-label="Event curation statistics">
        <div class="card">
          <div class="card-label">Years in Library</div>
          <div class="card-value">${summary.totalYears}</div>
          <div class="card-sub">${summary.nonEmptyYears} with content &middot; ${summary.emptyYears.length} empty${summary.emptyYears.length ? ` (${esc(summary.emptyYears.join(", "))})` : ""}</div>
        </div>
        <div class="card">
          <div class="card-label">Events</div>
          <div class="card-value">${summary.totalEvents.toLocaleString()}</div>
          <div class="card-sub">${summary.singleDayEventCount} single-day &middot; ${summary.multiDayEventCount} multi-day</div>
        </div>
        <div class="card">
          <div class="card-label">Year Collections</div>
          <div class="card-value">${summary.yearCollectionCount.toLocaleString()}</div>
          <div class="card-sub">Excluded from event count</div>
        </div>
        <div class="card">
          <div class="card-label">Canonical Names</div>
          <div class="card-value">${summary.canonicalCount.toLocaleString()}</div>
          <div class="card-sub">${summary.autoTransferableCount} easy &middot; ${summary.needsManualReviewCount} manual</div>
        </div>
        <div class="card">
          <div class="card-label">README.md Ready</div>
          <div class="card-value">${summary.readmeReadyCount.toLocaleString()}</div>
          <div class="card-sub">${summary.readmeMissingCount} missing &middot; ${summary.readmeDraftCount} drafts</div>
        </div>
        <div class="card">
          <div class="card-label">Geotagged Events</div>
          <div class="card-value">${summary.geotaggedCount.toLocaleString()}</div>
          <div class="card-sub">${summary.missingGeoCount} missing location/geo (${geoPct}%)</div>
        </div>
        <div class="card">
          <div class="card-label">Events w/ People</div>
          <div class="card-value">${summary.withPeopleCount.toLocaleString()}</div>
          <div class="card-sub">${summary.missingPeopleCount} missing people (${peoplePct}%)</div>
        </div>
      </section>

      <div class="event-progress-row">
        <div class="card">
          <div class="item-row" style="margin-bottom:0.35rem;gap:0.35rem;flex-wrap:wrap;">
            <strong style="font-size:0.82rem;">Folder Standardization</strong>
            <span style="display:inline-flex;gap:0.35rem;align-items:center;">
              <button type="button" class="link-btn mono muted" data-ev-quick-filter="needs_rename" title="Show folders that still need renaming">${summary.canonicalCount} / ${summary.totalFolders} (${canonPct}%)</button>
              ${allNeedsRename.length ? `<button id="btnFixNonCanonicalCard" type="button" class="icon-btn" style="padding:0.12rem 0.48rem;font-size:0.72rem;" title="Open Review &amp; Rename Studio for all non-canonical folders">Fix (${allNeedsRename.length})</button>` : ""}
            </span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${Math.max(0, canonPct)}%;"></div></div>
        </div>
        <div class="card">
          <div class="item-row" style="margin-bottom:0.35rem;gap:0.35rem;flex-wrap:wrap;">
            <strong style="font-size:0.82rem;">README.md Coverage (Draft + Drive)</strong>
            <span style="display:inline-flex;gap:0.35rem;align-items:center;">
              <button type="button" class="link-btn mono muted" data-ev-quick-filter="readme_missing" title="Show folders missing README.md">${readmeDone} / ${summary.totalFolders} (${readmePct}%)</button>
              ${allMissingReadme.length ? `<button id="btnFixMissingReadmeCard" type="button" class="secondary icon-btn" style="padding:0.12rem 0.48rem;font-size:0.72rem;" title="Open Event Curate modal for folders missing README.md">Fix (${allMissingReadme.length})</button>` : ""}
            </span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${Math.max(0, readmePct)}%;"></div></div>
        </div>
        <div class="card">
          <div class="item-row" style="margin-bottom:0.35rem;gap:0.35rem;flex-wrap:wrap;">
            <strong style="font-size:0.82rem;">Geotagged (Location / Geo)</strong>
            <span style="display:inline-flex;gap:0.35rem;align-items:center;">
              <button type="button" class="link-btn mono muted" data-ev-quick-filter="missing_geo" title="Show folders missing location or GPS">${summary.geotaggedCount} / ${summary.totalFolders} (${geoPct}%)</button>
              ${allMissingGeo.length ? `<button id="btnFixMissingGeoCard" type="button" class="icon-btn" style="padding:0.12rem 0.48rem;font-size:0.72rem;" title="Open large Geotag Studio with map, Google Maps paste &amp; place search">Fix (${allMissingGeo.length})</button>` : ""}
            </span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${Math.max(0, geoPct)}%;"></div></div>
        </div>
        <div class="card">
          <div class="item-row" style="margin-bottom:0.35rem;">
            <strong style="font-size:0.82rem;">People Tagged</strong>
            <span class="mono muted">${summary.withPeopleCount} / ${summary.totalFolders} (${peoplePct}%)</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${Math.max(0, peoplePct)}%;"></div></div>
        </div>
      </div>

      <div class="toolbar">
        <button id="btnToggleEventYears" type="button" class="secondary icon-btn">${ec.showYears ? "Hide" : "Show"} Year Breakdown</button>
        <button id="btnToggleEventExtra" type="button" class="secondary icon-btn">${ec.showExtra ? "Hide" : "Show"} Subfolders &amp; Nested (${subfolderAudit.summary.total})</button>
        <button id="btnReloadEventsLocal" type="button" class="secondary icon-btn">Refresh Local</button>
        <button id="btnDlReadmeTemplate" type="button" class="secondary icon-btn">Download README Template</button>
        <button id="btnQueueFilteredRenames" type="button" class="secondary icon-btn" ${filteredAutoRename.length ? "" : "disabled"}>Queue Auto Renames (${filteredAutoRename.length})</button>
      </div>
      <div class="summary-chips" style="margin-bottom:0.65rem;">
        <span class="summary-chip">Subfolders (YYYY): <strong>${subfolderAudit.summary.canonicalCount}/${subfolderAudit.summary.total}</strong> canonical${subfolderAudit.summary.autoFixableCount ? ` · <button type="button" class="link-btn" id="btnJumpSubfolderAudit"><strong>${subfolderAudit.summary.autoFixableCount} rename fixable</strong></button>` : ""}${subfolderAudit.summary.collectionSubCount ? ` · ${subfolderAudit.summary.collectionSubCount} in _collections/` : ""}</span>
        <span class="summary-chip">Multi-day Subfolder READMEs: <strong>${subReadmeDone}/${subfolderAudit.summary.total}</strong> (${subReadmePct}%)${subfolderAudit.summary.readmeMissingCount ? ` · <button type="button" class="link-btn" id="btnJumpMissingSubReadmes"><strong>Fix ${subfolderAudit.summary.readmeMissingCount} missing</strong></button>` : ""}</span>
        <span class="summary-chip">Year mismatch: <strong>${yearMismatchEntries.length}</strong></span>
        <span class="summary-chip">ID mismatch: <strong>${idMismatchEntries.length}</strong></span>
        <span class="summary-chip">Empty years: <strong>${summary.emptyYears.length}</strong></span>
        <button id="btnToggleCoherencePanel" type="button" class="secondary icon-btn" style="padding:0.15rem 0.55rem;font-size:0.74rem;">${ec.showCoherence ? "Hide" : "Check"} Coherence (6 checks)</button>
      </div>
      ${
        ec.showCoherence
          ? (() => {
              const c = state.coherenceDoc;
              const libDups = state.zoneStats?.zones?.canonical?.multiplicity?.duplicateGroupCount ?? null;
              return `<div class="panel" style="margin-bottom:0.75rem;padding:0.85rem;">
                <div class="section-heading" style="flex-wrap:wrap;gap:0.4rem;">
                  <span>Archive Coherence Checks (1–6)</span>
                  <button id="btnRunCoherenceCheck" type="button" class="icon-btn">Run Coherence Check (Firestore only)</button>
                </div>
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>#</th><th>Check</th><th>Status</th><th>Action</th></tr></thead>
                    <tbody>
                      <tr><td>1</td><td>Stale Firestore folders vs Drive</td><td class="muted">Auto-pruned on refresh</td><td><button type="button" class="secondary icon-btn" id="btnCohFolders">Check Folder Names</button></td></tr>
                      <tr><td>2</td><td>Broken <code>cover:</code> references in README drafts</td><td>${c ? `<span class="badge ${c.brokenCoverCount ? "warn" : "ok"}">${c.brokenCoverCount} broken</span>` : `<span class="muted">Not run</span>`}</td><td class="muted">${c?.brokenCoverSamples?.slice(0, 2).map((s) => esc(`${s.relPath} (${s.cover})`)).join(", ") || "—"}</td></tr>
                      <tr><td>3</td><td>YAML frontmatter (<code>id</code> / year mismatch)</td><td><span class="badge ${yearMismatchEntries.length + idMismatchEntries.length ? "warn" : "ok"}">${yearMismatchEntries.length} year · ${idMismatchEntries.length} id</span></td><td><button type="button" class="secondary icon-btn" data-ev-quick-filter="needs_rename">Review</button></td></tr>
                      <tr><td>4</td><td>EXIF <code>takenAt</code> year vs folder <code>library/YYYY/</code></td><td>${c ? `<span class="badge ${c.exifYearMismatchCount ? "warn" : "ok"}">${c.exifYearMismatchCount.toLocaleString()} mismatch</span> · <span class="badge muted">${c.missingExifDateCount.toLocaleString()} undated</span>` : `<span class="muted">Not run</span>`}</td><td class="muted" style="font-size:0.74rem;">${c?.exifYearMismatchSamples?.slice(0, 2).map((s) => esc(`${s.relPath} (EXIF ${s.takenYear} vs ${s.folderYear})`)).join(" · ") || "—"}</td></tr>
                      <tr><td>5</td><td>Library exact SHA-256 duplicates</td><td>${libDups !== null ? `<span class="badge ${libDups ? "warn" : "ok"}">${libDups.toLocaleString()} groups</span>` : `<span class="muted">Run Analyze Overlap</span>`}</td><td><button type="button" class="secondary icon-btn" id="btnCohDups">Open Duplicates</button></td></tr>
                      <tr><td>6</td><td>Missing thumbnails &amp; <code>rootRole</code> integrity</td><td>${c ? `<span class="badge ${c.missingThumbCount ? "info" : "ok"}">${c.missingThumbCount.toLocaleString()} missing thumbs</span> · <span class="badge ${c.invalidRootRoleCount ? "err" : "ok"}">${c.invalidRootRoleCount} bad role</span>` : `<span class="muted">Not run</span>`}</td><td class="muted">${c ? `of ${c.validImageCount.toLocaleString()} images` : "—"}</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>`;
            })()
          : ""
      }
      <div id="eventActionMsg" class="muted" style="font-size:0.8rem;margin-bottom:0.65rem;"></div>

      ${yearsHtml}

      <div class="toolbar">
        <select id="evFilterYear" aria-label="Filter by year">
          <option value="">All years (${summary.totalYears})</option>
          ${years
            .slice()
            .reverse()
            .map(
              (y) =>
                `<option value="${esc(y.year)}" ${ec.filterYear === y.year ? "selected" : ""}>${esc(y.year)} (${y.eventCount})</option>`
            )
            .join("")}
        </select>
        <select id="evFilterStatus" aria-label="Filter by naming status">
          <option value="all" ${ec.filterStatus === "all" ? "selected" : ""}>All folders (${summary.totalFolders})</option>
          <option value="single_day" ${ec.filterStatus === "single_day" ? "selected" : ""}>Single-day events (${summary.singleDayEventCount})</option>
          <option value="multi_day" ${ec.filterStatus === "multi_day" ? "selected" : ""}>Multi-day events (${summary.multiDayEventCount})</option>
          <option value="year_collection" ${ec.filterStatus === "year_collection" ? "selected" : ""}>Year collections (${summary.yearCollectionCount})</option>
          <option value="needs_rename" ${ec.filterStatus === "needs_rename" ? "selected" : ""}>Needs rename (${summary.needsRenameCount})</option>
          <option value="auto" ${ec.filterStatus === "auto" ? "selected" : ""}>Auto-transferable (${summary.autoTransferableCount})</option>
          <option value="easy_single" ${ec.filterStatus === "easy_single" ? "selected" : ""}>Easy single (${summary.easySingleCount})</option>
          <option value="easy_range" ${ec.filterStatus === "easy_range" ? "selected" : ""}>Easy range (${summary.easyRangeCount})</option>
          <option value="month_only" ${ec.filterStatus === "month_only" ? "selected" : ""}>Month only (${summary.monthOnlyCount})</option>
          <option value="special_yearwide" ${ec.filterStatus === "special_yearwide" ? "selected" : ""}>123x year-wide (${summary.specialYearwideCount})</option>
          <option value="manual" ${ec.filterStatus === "manual" ? "selected" : ""}>Manual / other (${summary.manualCount})</option>
          <option value="canonical" ${ec.filterStatus === "canonical" ? "selected" : ""}>Already canonical (${summary.canonicalCount})</option>
        </select>
        <select id="evFilterReadme" aria-label="Filter by README status">
          <option value="all" ${ec.filterReadme === "all" ? "selected" : ""}>All README states</option>
          <option value="missing" ${ec.filterReadme === "missing" ? "selected" : ""}>Missing README (${summary.readmeMissingCount})</option>
          <option value="draft" ${ec.filterReadme === "draft" ? "selected" : ""}>Draft saved (${summary.readmeDraftCount})</option>
          <option value="ready" ${ec.filterReadme === "ready" ? "selected" : ""}>On Drive (${summary.readmeReadyCount})</option>
        </select>
        <select id="evFilterGeo" aria-label="Filter by geotag status">
          <option value="all" ${ec.filterGeo === "all" ? "selected" : ""}>All geo states</option>
          <option value="has" ${ec.filterGeo === "has" ? "selected" : ""}>Geotagged (${summary.geotaggedCount})</option>
          <option value="missing" ${ec.filterGeo === "missing" ? "selected" : ""}>Missing geo (${summary.missingGeoCount})</option>
        </select>
        <select id="evFilterPeople" aria-label="Filter by people status">
          <option value="all" ${ec.filterPeople === "all" ? "selected" : ""}>All people states</option>
          <option value="has" ${ec.filterPeople === "has" ? "selected" : ""}>Has people (${summary.withPeopleCount})</option>
          <option value="missing" ${ec.filterPeople === "missing" ? "selected" : ""}>Missing people (${summary.missingPeopleCount})</option>
        </select>
        <input id="evSearch" type="search" placeholder="Search folder, title, location, people, tag…" value="${esc(ec.search)}" />
        <span class="muted" style="font-size:0.8rem;">${filtered.length.toLocaleString()} matching</span>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Current Folder</th>
              <th>Status</th>
              <th>Suggested Canonical Name</th>
              <th>Title</th>
              <th>Files</th>
              <th>README</th>
              <th>Visibility</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${
              pageRows.length
                ? pageRows
                    .map(
                      (e) => `<tr>
                        <td class="mono" style="word-break:break-word;">${esc(e.year)}/${esc(e.currentName)}</td>
                        <td>${eventCategoryBadge(e.parsed.category)}</td>
                        <td class="mono" style="word-break:break-word;">${esc(e.targetFolderName)}${e.targetIsCanonical ? "" : ` <span class="badge warn" title="Edit to valid YYYY-MM-DD_slug">!</span>`}</td>
                        <td>${esc(e.title)}</td>
                        <td>${e.totalFiles.toLocaleString()}</td>
                        <td>${readmeStatusBadge(e.readmeStatus)}</td>
                        <td>${visibilityBadge(e.visibility)}</td>
                        <td style="white-space:nowrap;">
                          <button type="button" class="secondary icon-btn" data-curate-event="${esc(e.folderId)}">Curate</button>
                          ${
                            e.targetFolderName !== e.currentName
                              ? ec.driveEditConfig.enabled
                                ? `<button type="button" class="icon-btn" data-live-rename-event="${esc(e.folderId)}" title="Rename directly on Google Drive via Service Account Edit Mode">Rename Now</button>`
                                : `<button type="button" class="secondary icon-btn" data-queue-event-rename="${esc(e.folderId)}" title="Queue pending folder rename in Review → Operations">Rename</button>`
                              : ""
                          }
                        </td>
                      </tr>`
                    )
                    .join("")
                : `<tr><td colspan="8" class="muted" style="text-align:center;padding:1.5rem;">No event folders match your filter.</td></tr>`
            }
          </tbody>
        </table>
      </div>

      <div class="toolbar" style="justify-content:space-between;margin-top:0.75rem;">
        <span class="muted" style="font-size:0.8rem;">Page ${ec.page} of ${totalPages} (${pageRows.length} shown)</span>
        <div style="display:flex;gap:0.4rem;">
          <button id="evPrevPage" type="button" class="secondary icon-btn" ${ec.page <= 1 ? "disabled" : ""}>Prev</button>
          <button id="evNextPage" type="button" class="secondary icon-btn" ${ec.page >= totalPages ? "disabled" : ""}>Next</button>
        </div>
      </div>

      ${extraHtml}`;

    document.getElementById("evDriveEditToggle")?.addEventListener("change", async (e) => {
      const nextEnabled = Boolean(e.target.checked);
      const msg = document.getElementById("eventActionMsg");
      if (nextEnabled) {
        const confirmed = window.confirm(
          "Activate Drive Edit Mode (Service Account)?\n\n" +
            "• Allows renaming existing Drive folders and updating existing README.md files directly from the UI.\n" +
            "• Enforced server-side via syncState/drive_edit.enabled.\n" +
            "• Requires Editor permission for indexer@photo-gc.iam.gserviceaccount.com on the Drive folder.\n" +
            "• Still CANNOT create new files in personal My Drive (0 GB SA quota)."
        );
        if (!confirmed) {
          e.target.checked = false;
          return;
        }
      }
      try {
        ec.driveEditConfig = await catalog.setDriveEditMode(nextEnabled, auth.currentUser?.email || null);
        drawEventCurationView();
        const afterMsg = document.getElementById("eventActionMsg");
        if (afterMsg) {
          afterMsg.textContent = nextEnabled
            ? "Drive Edit Mode ON (enforced in syncState/drive_edit). Ready to rename folders and update existing README.md files."
            : "Drive Edit Mode OFF — back to read-only.";
        }
      } catch (err) {
        e.target.checked = !nextEnabled;
        if (msg) msg.textContent = `Could not toggle Drive Edit Mode: ${err.message}`;
      }
    });

    document.getElementById("btnSyncReadmesDrive")?.addEventListener("click", async () => {
      const btn = document.getElementById("btnSyncReadmesDrive");
      const msg = document.getElementById("eventActionMsg");
      if (btn) btn.disabled = true;
      if (msg) msg.textContent = "Scanning Google Drive for README.md files and parsing YAML frontmatter…";
      try {
        const res = await catalog.syncEventReadmesFromDrive({ parseContent: true });
        ec.draftsLoaded = false;
        ec.statsLoaded = false;
        ec.draftsByFolderId = await catalog.fetchEventDrafts().catch(() => ({}));
        ec.draftsLoaded = true;
        state.folders = await catalog.fetchFolders().catch(() => state.folders);
        ec.statsDoc = await catalog.fetchEventStats().catch(() => res.summary || null);
        ec.statsLoaded = true;
        drawEventCurationView();
        const afterMsg = document.getElementById("eventActionMsg");
        const s = res.summary || {};
        if (afterMsg) {
          afterMsg.textContent = `README sync complete in ${((res.elapsedMs || 0) / 1000).toFixed(1)}s · Found ${s.readmeFoundCount || 0}/${s.totalEventFolders || 0} README.md (${s.readmeParsedCount || 0} parsed, ${s.geotaggedCount || 0} geotagged, ${s.withPeopleCount || 0} w/ people).`;
        }
      } catch (err) {
        if (msg) msg.textContent = `README sync failed: ${err.message}`;
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById("btnRefreshEventFoldersDrive")?.addEventListener("click", async () => {
      const btn = document.getElementById("btnRefreshEventFoldersDrive");
      const msg = document.getElementById("eventActionMsg");
      if (btn) btn.disabled = true;
      if (msg) msg.textContent = "Checking latest folder names directly on Google Drive…";
      try {
        const res = await catalog.refreshEventFoldersFromDrive();
        state.folders = await catalog.fetchFolders().catch(() => state.folders);
        ec.statsDoc = await catalog.fetchEventStats().catch(() => ec.statsDoc);
        drawEventCurationView();
        const afterMsg = document.getElementById("eventActionMsg");
        if (afterMsg) {
          afterMsg.textContent = `Folder check complete in ${((res.elapsedMs || 0) / 1000).toFixed(1)}s · ${res.renamedDetected || 0} renamed folder(s) synced (${res.foldersChecked || 0} checked).`;
        }
      } catch (err) {
        if (msg) msg.textContent = `Folder check failed: ${err.message}`;
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById("btnReloadEventsLocal")?.addEventListener("click", async () => {
      state.folders = await catalog.fetchFolders().catch(() => state.folders);
      ec.draftsByFolderId = await catalog.fetchEventDrafts().catch(() => ec.draftsByFolderId);
      ec.statsDoc = await catalog.fetchEventStats().catch(() => ec.statsDoc);
      drawEventCurationView();
    });

    document.getElementById("btnUpdateEventCatalog")?.addEventListener("click", async () => {
      const msg = document.getElementById("eventActionMsg");
      const cat = buildEventCatalogJson(events);
      const now = new Date().toISOString();
      try {
        ec.statsDoc = await catalog.saveEventStats({
          ...cat.summary,
          canonicalCount: summary.canonicalCount,
          needsRenameCount: summary.needsRenameCount,
          readmeReadyCount: summary.readmeReadyCount,
          readmeMissingCount: summary.readmeMissingCount,
          lastCatalogUpdatedAt: now,
        });
        drawEventCurationView();
        const afterMsg = document.getElementById("eventActionMsg");
        if (afterMsg) {
          afterMsg.textContent = `Updated catalog.json summary in Firestore stats/events (${cat.events.length} events).`;
        }
      } catch (err) {
        if (msg) msg.textContent = `Catalog update failed: ${err.message}`;
      }
    });

    document.getElementById("btnFixNonCanonicalCard")?.addEventListener("click", () => {
      if (allNeedsRename.length) {
        openRenameReviewModal(allNeedsRename, 0, () => drawEventCurationView());
      }
    });
    document.getElementById("btnFixMissingReadmeCard")?.addEventListener("click", () => {
      if (allMissingReadme.length) {
        openEventEditorDrawer(allMissingReadme, 0, () => drawEventCurationView());
      }
    });
    document.getElementById("btnFixMissingGeoCard")?.addEventListener("click", () => {
      if (allMissingGeo.length) {
        openGeotagFixModal(allMissingGeo, 0, () => drawEventCurationView());
      }
    });
    document.getElementById("btnToggleCoherencePanel")?.addEventListener("click", async () => {
      ec.showCoherence = !ec.showCoherence;
      if (ec.showCoherence && !state.coherenceDoc) {
        state.coherenceDoc = await catalog.fetchCoherenceReport().catch(() => null);
      }
      if (ec.showCoherence && !state.zoneStats) {
        state.zoneStats = await catalog.fetchZoneStats().catch(() => null);
      }
      drawEventCurationView();
    });
    document.getElementById("btnRunCoherenceCheck")?.addEventListener("click", () => triggerScanRequest("curation"));
    document.getElementById("btnCohFolders")?.addEventListener("click", () => document.getElementById("btnRefreshEventFoldersDrive")?.click());
    document.getElementById("btnCohDups")?.addEventListener("click", () => {
      state.reviewSubTab = "duplicates";
      switchTab("review");
    });
    document.getElementById("btnJumpSubfolderAudit")?.addEventListener("click", () => {
      ec.showExtra = true;
      drawEventCurationView();
      document.getElementById("btnQueueFixableSubfolders")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    document.getElementById("btnJumpMissingSubReadmes")?.addEventListener("click", () => {
      ec.showExtra = true;
      drawEventCurationView();
      document.getElementById("btnFixMissingSubReadmes")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });

    document.getElementById("btnToggleEventYears")?.addEventListener("click", () => {
      ec.showYears = !ec.showYears;
      drawEventCurationView();
    });
    document.getElementById("btnToggleEventExtra")?.addEventListener("click", () => {
      ec.showExtra = !ec.showExtra;
      drawEventCurationView();
    });

    const subById = new Map(subfolderAudit.items.map((s) => [s.folderId, s]));
    const parentEventByRel = new Map(events.map((e) => [e.relPath, e]));
    document.getElementById("btnFixMissingSubReadmes")?.addEventListener("click", () => {
      if (missingSubReadmeItems.length) {
        const prepared = missingSubReadmeItems.map((s) => {
          const parentEv = parentEventByRel.get(s.parentRelPath) || null;
          return Object.assign({}, s, {
            location: s.location || parentEv?.location || "",
            geo: s.geo || parentEv?.geo || "",
            body:
              s.body && String(s.body).trim()
                ? s.body
                : `# ${s.title || s.currentName}\n\n## Story\n\n_Short story or highlights from this day._\n`,
          });
        });
        openEventEditorDrawer(prepared, 0, () => drawEventCurationView());
      }
    });
    document.getElementById("btnExportSubReadmeBundle")?.addEventListener("click", () => {
      const bundle = {
        schema: "photo-gc-subfolder-readmes-v1",
        generatedAt: new Date().toISOString(),
        count: missingSubReadmeItems.length,
        files: missingSubReadmeItems.map((s) => {
          const parentEv = parentEventByRel.get(s.parentRelPath) || null;
          return {
            folderId: s.folderId,
            relPath: `${s.relPath}/README.md`,
            content: buildSubfolderReadmeTemplate(s, parentEv),
          };
        }),
      };
      downloadJsonFile("subfolder-readmes-bundle.json", bundle);
      const msg = document.getElementById("eventActionMsg");
      if (msg) msg.textContent = `Downloaded subfolder-readmes-bundle.json (${bundle.count} missing day README.md templates).`;
    });
    viewContent.querySelectorAll("[data-curate-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = subById.get(btn.dataset.curateSub);
        if (!s) return;
        const parentEv = parentEventByRel.get(s.parentRelPath) || null;
        const enriched = Object.assign({}, s, {
          location: s.location || parentEv?.location || "",
          geo: s.geo || parentEv?.geo || "",
          body:
            s.body && String(s.body).trim()
              ? s.body
              : `# ${s.title || s.currentName}\n\n## Story\n\n_Short story or highlights from this day._\n`,
        });
        openEventEditorDrawer(enriched, () => drawEventCurationView());
      });
    });
    viewContent.querySelectorAll("[data-dl-sub-readme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = subById.get(btn.dataset.dlSubReadme);
        if (!s) return;
        const parentEv = parentEventByRel.get(s.parentRelPath) || null;
        downloadTextFile("README.md", buildSubfolderReadmeTemplate(s, parentEv));
      });
    });
    document.getElementById("btnQueueFixableSubfolders")?.addEventListener("click", async () => {
      const msg = document.getElementById("eventActionMsg");
      if (!fixableSubfolders.length) return;
      const ok = window.confirm(
        `Queue ${fixableSubfolders.length} subfolder rename op(s) into Review → Operations?\n\nExample: ${fixableSubfolders[0].relPath} → ${fixableSubfolders[0].targetFolderName}`
      );
      if (!ok) return;
      let queued = 0;
      try {
        for (const s of fixableSubfolders) {
          await catalog.queueOperation({
            type: "rename",
            targetType: "folder",
            driveFileId: s.folderId,
            fromRootId: "primary",
            fromRootRole: "canonical",
            fromState: "present",
            fromRelPath: s.relPath,
            fromName: s.currentName,
            targetName: s.targetFolderName,
            targetRelPath: `${s.parentRelPath}/${s.targetFolderName}`,
            reason: `Multi-day event subfolder standardization: ${s.currentName} -> ${s.targetFolderName}`,
            requestedBy: auth.currentUser?.email || null,
          });
          queued += 1;
        }
        if (msg) msg.textContent = `Queued ${queued} subfolder rename op(s) in Review → Operations.`;
      } catch (err) {
        if (msg) msg.textContent = `Subfolder queue failed after ${queued}: ${err.message}`;
      }
    });
    viewContent.querySelectorAll("[data-queue-rename-sub]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const s = subById.get(btn.dataset.queueRenameSub);
        if (!s) return;
        const msg = document.getElementById("eventActionMsg");
        try {
          await catalog.queueOperation({
            type: "rename",
            targetType: "folder",
            driveFileId: s.folderId,
            fromRootId: "primary",
            fromRootRole: "canonical",
            fromState: "present",
            fromRelPath: s.relPath,
            fromName: s.currentName,
            targetName: s.targetFolderName,
            targetRelPath: `${s.parentRelPath}/${s.targetFolderName}`,
            reason: `Multi-day event subfolder standardization: ${s.currentName} -> ${s.targetFolderName}`,
            requestedBy: auth.currentUser?.email || null,
          });
          if (msg) msg.textContent = `Queued subfolder rename: ${s.currentName} → ${s.targetFolderName}.`;
        } catch (err) {
          if (msg) msg.textContent = `Subfolder queue failed: ${err.message}`;
        }
      });
    });
    viewContent.querySelectorAll("[data-live-rename-sub]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const s = subById.get(btn.dataset.liveRenameSub);
        if (!s) return;
        const msg = document.getElementById("eventActionMsg");
        const ok = window.confirm(
          `Rename subfolder directly on Google Drive?\n\n${s.relPath}\n→ ${s.parentRelPath}/${s.targetFolderName}`
        );
        if (!ok) return;
        if (msg) msg.textContent = `Renaming ${s.currentName}…`;
        try {
          const res = await catalog.renameDriveFolderLive(s.folderId, s.targetFolderName);
          const fHit = state.folders.find((f) => String(f.folderId || f.id) === s.folderId);
          if (fHit) {
            fHit.name = res.newName;
            fHit.relPath = res.newRelPath;
          }
          drawEventCurationView();
          const afterMsg = document.getElementById("eventActionMsg");
          if (afterMsg) afterMsg.textContent = `Renamed subfolder: ${res.previousName} → ${res.newName}.`;
        } catch (err) {
          if (msg) msg.textContent = `Subfolder rename failed: ${err.message}`;
        }
      });
    });
    document.getElementById("btnDlReadmeTemplate")?.addEventListener("click", () => {
      downloadTextFile("README.md", buildBlankReadmeTemplate());
    });
    document.getElementById("btnExportEventCatalog")?.addEventListener("click", () => {
      const cat = buildEventCatalogJson(events);
      downloadJsonFile("catalog.json", cat);
      const msg = document.getElementById("eventActionMsg");
      if (msg) msg.textContent = `Exported data/catalog.json (${cat.events.length} events).`;
    });

    document.getElementById("btnQueueFilteredRenames")?.addEventListener("click", async () => {
      const msg = document.getElementById("eventActionMsg");
      if (!filteredAutoRename.length) return;
      const confirmed = window.confirm(
        `Queue ${filteredAutoRename.length} pending folder rename operation(s) in Review → Operations?\n\nNothing is modified on Google Drive until you approve them and run \`photo-gc apply-ops\`.`
      );
      if (!confirmed) return;
      try {
        const count = await catalog.queueFolderRenamesBulk(filteredAutoRename, {
          requestedBy: auth.currentUser?.email || null,
        });
        if (msg) {
          msg.textContent = `Queued ${count} pending folder rename op(s). Review and approve in Review → Operations.`;
        }
      } catch (err) {
        if (msg) msg.textContent = `Queue failed: ${err.message}`;
      }
    });

    viewContent.querySelectorAll("[data-ev-quick-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.evQuickFilter;
        if (mode === "needs_rename") {
          ec.filterStatus = "needs_rename";
          ec.filterReadme = "all";
        } else if (mode === "readme_missing") {
          ec.filterReadme = "missing";
          ec.filterStatus = "all";
        } else if (mode === "missing_geo") {
          ec.filterGeo = "missing";
          ec.filterStatus = "all";
        }
        ec.page = 1;
        drawEventCurationView();
      });
    });

    viewContent.querySelectorAll("[data-ev-year-row]").forEach((row) => {
      row.addEventListener("click", () => {
        const yr = row.dataset.evYearRow;
        ec.filterYear = ec.filterYear === yr ? "" : yr;
        ec.page = 1;
        drawEventCurationView();
      });
    });

    document.getElementById("evFilterYear")?.addEventListener("change", (e) => {
      ec.filterYear = e.target.value;
      ec.page = 1;
      drawEventCurationView();
    });
    document.getElementById("evFilterStatus")?.addEventListener("change", (e) => {
      ec.filterStatus = e.target.value;
      ec.page = 1;
      drawEventCurationView();
    });
    document.getElementById("evFilterReadme")?.addEventListener("change", (e) => {
      ec.filterReadme = e.target.value;
      ec.page = 1;
      drawEventCurationView();
    });
    document.getElementById("evFilterGeo")?.addEventListener("change", (e) => {
      ec.filterGeo = e.target.value;
      ec.page = 1;
      drawEventCurationView();
    });
    document.getElementById("evFilterPeople")?.addEventListener("change", (e) => {
      ec.filterPeople = e.target.value;
      ec.page = 1;
      drawEventCurationView();
    });
    document.getElementById("evSearch")?.addEventListener("input", (e) => {
      ec.search = e.target.value;
      ec.page = 1;
      drawEventCurationView();
    });
    document.getElementById("evPrevPage")?.addEventListener("click", () => {
      ec.page = Math.max(1, ec.page - 1);
      drawEventCurationView();
    });
    document.getElementById("evNextPage")?.addEventListener("click", () => {
      ec.page = Math.min(totalPages, ec.page + 1);
      drawEventCurationView();
    });

    const entryById = new Map(events.map((e) => [e.folderId, e]));
    viewContent.querySelectorAll("[data-curate-event]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fid = btn.dataset.curateEvent;
        const idxInFiltered = filtered.findIndex((x) => x.folderId === fid);
        if (idxInFiltered >= 0) {
          openEventEditorDrawer(filtered, idxInFiltered, () => drawEventCurationView());
        } else {
          const entry = entryById.get(fid);
          if (entry) openEventEditorDrawer(entry, () => drawEventCurationView());
        }
      });
    });
    viewContent.querySelectorAll("[data-live-rename-event]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const entry = entryById.get(btn.dataset.liveRenameEvent);
        if (!entry) return;
        const msg = document.getElementById("eventActionMsg");
        const ok = window.confirm(
          `Rename folder directly on Google Drive?\n\n${entry.currentName}  →  ${entry.targetFolderName}\n\nUses service account Edit Mode.`
        );
        if (!ok) return;
        if (msg) msg.textContent = `Renaming ${entry.currentName}…`;
        try {
          const res = await catalog.renameDriveFolderLive(entry.folderId, entry.targetFolderName);
          const fHit = state.folders.find((f) => String(f.folderId || f.id) === entry.folderId);
          if (fHit) {
            const oldPrefix = fHit.relPath ? `${fHit.relPath}/` : "";
            fHit.name = res.newName;
            fHit.relPath = res.newRelPath;
            if (oldPrefix && res.newRelPath) {
              for (const c of state.folders) {
                if (c !== fHit && typeof c.relPath === "string" && c.relPath.startsWith(oldPrefix)) {
                  c.relPath = `${res.newRelPath}/${c.relPath.slice(oldPrefix.length)}`;
                }
              }
            }
          }
          drawEventCurationView();
          const afterMsg = document.getElementById("eventActionMsg");
          if (afterMsg) {
            afterMsg.textContent = `Renamed on Drive: ${res.previousName} → ${res.newName}.`;
          }
        } catch (err) {
          if (msg) msg.textContent = `Live rename failed: ${err.message}`;
        }
      });
    });

    viewContent.querySelectorAll("[data-queue-event-rename]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const entry = entryById.get(btn.dataset.queueEventRename);
        if (!entry) return;
        const msg = document.getElementById("eventActionMsg");
        try {
          const op = await catalog.queueOperation({
            type: "rename",
            targetType: "folder",
            driveFileId: entry.folderId,
            fromRootId: "primary",
            fromRootRole: "canonical",
            fromState: "present",
            fromParentId: entry.parentId || "",
            fromRelPath: entry.relPath,
            fromName: entry.currentName,
            targetName: entry.targetFolderName,
            targetRelPath: `library/${entry.year}/${entry.targetFolderName}`,
            reason: `Event folder standardization (ADR-0010): ${entry.currentName} -> ${entry.targetFolderName}`,
            requestedBy: auth.currentUser?.email || null,
          });
          if (msg) msg.textContent = `Queued rename op ${op.id} for ${entry.currentName} → ${entry.targetFolderName}.`;
        } catch (err) {
          if (msg) msg.textContent = `Queue failed: ${err.message}`;
        }
      });
    });
  }

  async function renderEventCuration() {
    viewContent.innerHTML = `<p class="muted">Loading library event folders &amp; README drafts…</p>`;
    const [folders, drafts, editCfg, statsDoc] = await Promise.all([
      state.folders.length ? Promise.resolve(state.folders) : catalog.fetchFolders(),
      state.eventCuration.draftsLoaded
        ? Promise.resolve(state.eventCuration.draftsByFolderId)
        : catalog.fetchEventDrafts().catch(() => ({})),
      state.eventCuration.driveEditLoaded
        ? Promise.resolve(state.eventCuration.driveEditConfig)
        : catalog.fetchDriveEditConfig().catch(() => ({ enabled: false, mode: "service_account_edit" })),
      state.eventCuration.statsLoaded
        ? Promise.resolve(state.eventCuration.statsDoc)
        : catalog.fetchEventStats().catch(() => null),
    ]);
    state.folders = folders;
    state.eventCuration.draftsByFolderId = drafts;
    state.eventCuration.draftsLoaded = true;
    state.eventCuration.driveEditConfig = editCfg;
    state.eventCuration.driveEditLoaded = true;
    state.eventCuration.statsDoc = statsDoc;
    state.eventCuration.statsLoaded = true;
    drawEventCurationView();
  }

  // --- Tab 3: Review (Duplicates / Bursts & Proposals / Quarantine / Tombstones / Findings / Operations) ---

  function reviewSubtabsHtml() {
    const dupCount = state.stats?.duplicateGroupCount ?? 0;
    const qCount = state.stats?.quarantinedFiles ?? 0;
    const tombCount = state.stats?.tombstoneCount ?? 0;
    const findCount = state.stats?.findingsCount ?? 0;
    return `
      <div class="subtabs" role="tablist" aria-label="Review sections">
        <button class="subtab-btn ${state.reviewSubTab === "duplicates" ? "active" : ""}" type="button" data-review-tab="duplicates">Duplicates${dupCount ? ` (${dupCount})` : ""}</button>
        <button class="subtab-btn ${state.reviewSubTab === "bursts" ? "active" : ""}" type="button" data-review-tab="bursts">Bursts &amp; Stacks</button>
        <button class="subtab-btn ${state.reviewSubTab === "quarantine" ? "active" : ""}" type="button" data-review-tab="quarantine">Quarantine${qCount ? ` (${qCount})` : ""}</button>
        <button class="subtab-btn ${state.reviewSubTab === "tombstones" ? "active" : ""}" type="button" data-review-tab="tombstones">Tombstones${tombCount ? ` (${tombCount})` : ""}</button>
        <button class="subtab-btn ${state.reviewSubTab === "findings" ? "active" : ""}" type="button" data-review-tab="findings">Findings${findCount ? ` (${findCount})` : ""}</button>
        <button class="subtab-btn ${state.reviewSubTab === "operations" ? "active" : ""}" type="button" data-review-tab="operations">Operations</button>
      </div>
      <div id="reviewBody"></div>`;
  }

  async function renderDuplicatesInto(container) {
    container.innerHTML = `<p class="muted">Loading duplicate groups…</p>`;
    const res = await catalog.fetchDuplicates({ pageSize: 40 });
    state.duplicates.items = res.items;

    const sz = state.review.thumbSize;
    const hasRelationField = res.items.some((g) => typeof g.relation === "string");
    const relFilter = state.duplicates.filterRelation || "all";
    const visibleDupItems = hasRelationField && relFilter !== "all"
      ? res.items.filter((g) => g.relation === relFilter)
      : res.items;

    const headerBar = `
      <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">
        <div class="chip-row" style="align-items:center;flex-wrap:wrap;">
          <button type="button" class="icon-btn" id="btnRunCurationAnalyze">Analyze Overlap &amp; Duplicates</button>
          <select id="dupRelationFilter" aria-label="Filter duplicate relation">
            <option value="canonical_dup" ${relFilter === "canonical_dup" ? "selected" : ""}>Library Duplicates</option>
            <option value="staging_dup" ${relFilter === "staging_dup" ? "selected" : ""}>Sources Duplicates</option>
            <option value="imported_copy" ${relFilter === "imported_copy" ? "selected" : ""}>Imported Copies (RAW ↔ Library)</option>
            <option value="all" ${relFilter === "all" ? "selected" : ""}>All Groups</option>
          </select>
          <span class="muted" style="font-size:0.8rem;">Copies in both Sources &amp; Library are <strong>Imported</strong>, not duplicates.</span>
        </div>
        <div class="chip-row" style="align-items:center;">
          <span class="muted" style="font-size:0.76rem;">Preview size:</span>
          ${[120, 180, 260]
            .map(
              (w) =>
                `<button type="button" class="${sz === w ? "" : "secondary"} icon-btn" data-dup-size="${w}">${w}px</button>`
            )
            .join("")}
        </div>
      </div>
      ${
        res.items.length && !hasRelationField
          ? `<div class="banner warn" style="margin-bottom:0.75rem;font-size:0.82rem;">These duplicate groups were created before <strong>v1.5.2</strong> (before distinguishing <em>Imported</em> from <em>Duplicates</em>). Click <strong>Analyze Overlap &amp; Duplicates</strong> (zero Drive calls) to refresh.</div>`
          : ""
      }`;

    if (!visibleDupItems.length) {
      container.innerHTML = `${headerBar}<div class="panel muted">No groups match this filter on the current page. Click <strong>Analyze Overlap &amp; Duplicates</strong> after deploying v1.5.2/v1.5.3 to refresh.</div>`;
      document.getElementById("btnRunCurationAnalyze")?.addEventListener("click", () => triggerScanRequest("curation"));
      document.getElementById("dupRelationFilter")?.addEventListener("change", (e) => {
        state.duplicates.filterRelation = e.target.value;
        renderDuplicatesInto(container);
      });
      return;
    }

    // Hydrate file metadata for groups created before v1.1.0 if `filesMeta` is absent,
    // and share any ready WebP (or canonical `thumbs/{sha256}.webp`) across all copies.
    const cardsHtml = [];
    const allDupFiles = [];
    for (const g of visibleDupItems) {
      const copies = Array.isArray(g.filesMeta) && g.filesMeta.length
        ? g.filesMeta
        : (g.fileIds || []).map((id) => ({ driveFileId: id, relPath: id, rootRole: "staging" }));
      const kept = copies[0];
      const boxH = Math.round(sz * 0.75);
      const groupSha = String(g.sha256 || "").trim().toLowerCase();

      const copyCards = copies
        .map((c, idx) => {
          const isKept = idx === 0;
          const resolvedThumbPath = resolveDuplicateCopyThumbPath(g, c);
          const inferredMime = inferImageMime(c);
          allDupFiles.push(
            Object.assign({}, c, {
              mimeType: inferredMime,
              thumbPath: resolvedThumbPath || c.thumbPath || null,
            })
          );
          const shaAttr = groupSha ? ` data-thumb-sha="${esc(groupSha)}"` : "";
          const forAttr = ` data-thumb-for="${esc(c.driveFileId)}"`;
          const thumbHtml = resolvedThumbPath
            ? `<span data-thumb-path="${esc(resolvedThumbPath)}"${shaAttr}${forAttr}>${esc((c.name || c.driveFileId).slice(0, 8))}</span>`
            : `<span${shaAttr}${forAttr}>${esc((c.name || c.driveFileId).slice(0, 8))}</span>`;
          return `
            <div class="dup-copy-card ${isKept ? "is-kept" : ""}" style="width:${sz + 22}px;">
              <div class="dup-thumb-box" style="width:${sz}px;height:${boxH}px;" data-dup-file="${esc(c.driveFileId)}">${thumbHtml}</div>
              <div class="chip-row">
                ${isKept ? `<span class="badge ok">✓ Keep</span>` : `<span class="badge warn">Candidate</span>`}
                ${roleBadge(c.rootRole)}
              </div>
              <div class="mono" style="font-size:0.73rem;overflow-wrap:anywhere;">${esc(c.relPath || c.driveFileId)}</div>
              <div class="muted" style="font-size:0.7rem;">
                ${c.width && c.height ? `${c.width}×${c.height} · ` : ""}${c.sizeBytes ? esc(formatBytes(c.sizeBytes)) : ""}
              </div>
              ${
                !isKept
                  ? `<button type="button" class="warn-btn icon-btn" data-queue-dup-q="${esc(c.driveFileId)}" data-kept-id="${esc(kept.driveFileId)}" data-kept-rel="${esc(kept.relPath || "")}" data-cand-rel="${esc(c.relPath || "")}" data-cand-parent="${esc(c.parentId || "")}" data-kept-parent="${esc(kept.parentId || "")}" data-sha="${esc(g.sha256)}">Queue Quarantine</button>`
                  : `<button type="button" class="secondary icon-btn" data-dup-file="${esc(c.driveFileId)}">Inspect</button>`
              }
            </div>`;
        })
        .join("");

      cardsHtml.push(`
        <div class="panel" style="margin-bottom:0;">
          <div class="item-row">
            <span class="mono" style="font-size:0.78rem;">SHA-256: ${esc((g.sha256 || "").slice(0, 20))}…</span>
            <div class="chip-row">
              <span class="badge info">${esc(g.count)} copies</span>
              <span class="badge muted">${esc(formatBytes(g.extraBytes))} reclaimable</span>
              ${g.hasConflict ? `<span class="badge err">EXIF time conflict</span>` : ""}
            </div>
          </div>
          <div class="dup-compare-row">${copyCards}</div>
        </div>`);
    }

    container.innerHTML = `${headerBar}<div class="list-stack">${cardsHtml.join("")}</div>`;
    hydrateThumbPlaceholders(container, { autoGenerate: true, fileList: allDupFiles });

    document.getElementById("btnRunCurationAnalyze")?.addEventListener("click", () => triggerScanRequest("curation"));
    document.getElementById("dupRelationFilter")?.addEventListener("change", (e) => {
      state.duplicates.filterRelation = e.target.value;
      renderDuplicatesInto(container);
    });
    container.querySelectorAll("[data-dup-size]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.review.thumbSize = Number(btn.dataset.dupSize);
        renderDuplicatesInto(container);
      });
    });
    container.querySelectorAll("[data-dup-file]").forEach((el) => {
      el.addEventListener("click", () => showFileDetail(el.dataset.dupFile));
    });
    container.querySelectorAll("[data-queue-dup-q]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const op = await catalog.queueOperation({
            type: "quarantine",
            status: "pending",
            driveFileId: btn.dataset.queueDupQ,
            fromParentId: btn.dataset.candParent || "",
            fromRelPath: btn.dataset.candRel || "",
            expectedSha256: btn.dataset.sha || null,
            keptDriveFileId: btn.dataset.keptId || null,
            keptParentId: btn.dataset.keptParent || "",
            keptRelPath: btn.dataset.keptRel || "",
            reason: `Exact SHA-256 duplicate of ${btn.dataset.keptRel || btn.dataset.keptId}`,
          });
          btn.textContent = "Queued ✓";
          showScanNotice(
            `<span>Queued duplicate quarantine op <strong>${esc(op.id)}</strong> (you can Swap kept/quarantined or Approve in Review → Operations).</span>`,
            "ok"
          );
        } catch (err) {
          btn.disabled = false;
          showScanNotice(`<span>Queue failed: ${esc(err.message)}</span>`, "err");
        }
      });
    });
  }

  function openImportCollisionModal({
    sourceName = "",
    pile = {},
    rawFiles = null,
    existingEvents = [],
    libFiles = null,
    onResolved = null,
  } = {}) {
    const backdrop = document.createElement("div");
    backdrop.className = "ev-modal-backdrop";
    backdrop.style.zIndex = "1100";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    document.body.appendChild(backdrop);

    const closeModal = () => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); closeModal(); }
    };
    document.addEventListener("keydown", onKey);

    const primaryEv = existingEvents[0] || null;
    let activeTab = "new"; // "new" | "upgrade" | "keep" | "exact"
    let report = null;
    const selectedIds = new Set();

    const drawShell = () => {
      backdrop.innerHTML = `
        <div class="ev-modal geo-studio-modal" style="max-width:1260px;height:88vh;">
          <div class="ev-modal-header">
            <div style="display:flex;align-items:center;gap:0.55rem;flex-wrap:wrap;">
              <strong style="font-size:1rem;">Same-Day Collision &amp; Partial Import</strong>
              <span class="badge warn">${esc(pile.key || "")}</span>
              ${primaryEv ? `<span class="mono muted" style="font-size:0.78rem;">→ ${esc(primaryEv.relPath)}</span>` : ""}
            </div>
            <button id="colClose" type="button" class="secondary icon-btn">Close (Esc)</button>
          </div>
          <div class="ev-modal-body" id="colBody" style="padding:0.9rem;overflow-y:auto;">
            <p class="muted">Comparing RAW files against existing <code>library/</code> files on ${esc(pile.key || "")}…</p>
          </div>
          <div class="ev-modal-footer" id="colFooter">
            <span class="muted" style="font-size:0.78rem;">Loading comparison…</span>
          </div>
        </div>`;
      document.getElementById("colClose")?.addEventListener("click", closeModal);
    };

    const renderReport = () => {
      if (!report) return;
      const body = document.getElementById("colBody");
      const footer = document.getElementById("colFooter");
      if (!body || !footer) return;
      const s = report.summary;
      const editOn = Boolean(state.eventCuration.driveEditConfig?.enabled);

      const upgrades = report.collisions.filter((c) => c.recommendation === "upgrade_raw");
      const keeps = report.collisions.filter((c) => c.recommendation !== "upgrade_raw");

      let rowsHtml = "";
      const fmtDims = (f) => (f && f.width && f.height ? `${f.width}×${f.height}` : "—");
      const fmtGps = (f) => (f && f.hasGps ? `<span class="badge ok">GPS</span>` : `<span class="muted">—</span>`);
      const fmtCam = (f) => esc([f?.cameraMake, f?.cameraModel].filter(Boolean).join(" ") || "—");

      if (activeTab === "new") {
        rowsHtml = report.trulyNew.length
          ? `<thead><tr><th style="width:32px;"></th><th>RAW File</th><th>Dims</th><th>Size</th><th>GPS</th><th>Camera</th><th>Status</th></tr></thead>
             <tbody>${report.trulyNew
               .map((f) => {
                 const fid = String(f.driveFileId || f.id);
                 return `<tr>
                   <td><input type="checkbox" data-col-chk="${esc(fid)}" ${selectedIds.has(fid) ? "checked" : ""} /></td>
                   <td class="mono">${esc(f.name || fid)}</td>
                   <td class="mono muted">${fmtDims(f)}</td>
                   <td class="muted">${esc(formatBytes(f.sizeBytes))}</td>
                   <td>${fmtGps(f)}</td>
                   <td class="muted">${fmtCam(f)}</td>
                   <td><span class="badge info">New filename</span></td>
                 </tr>`;
               })
               .join("")}</tbody>`
          : `<tbody><tr><td class="muted" style="padding:1.25rem;text-align:center;">No truly new filenames on this date.</td></tr></tbody>`;
      } else if (activeTab === "exact") {
        rowsHtml = report.exactDupes.length
          ? `<thead><tr><th>RAW File</th><th>Matches in Library</th><th>Size</th><th>GPS (RAW / Lib)</th></tr></thead>
             <tbody>${report.exactDupes
               .map(
                 (p) => `<tr>
                   <td class="mono">${esc(p.raw.name)}</td>
                   <td class="mono muted">${esc(p.lib.relPath || p.lib.name)}</td>
                   <td class="muted">${esc(formatBytes(p.raw.sizeBytes))}</td>
                   <td>${fmtGps(p.raw)} / ${fmtGps(p.lib)}</td>
                 </tr>`
               )
               .join("")}</tbody>`
          : `<tbody><tr><td class="muted" style="padding:1.25rem;text-align:center;">No exact SHA-256 duplicates found.</td></tr></tbody>`;
      } else {
        const list = activeTab === "upgrade" ? upgrades : keeps;
        rowsHtml = list.length
          ? `<thead><tr><th style="width:32px;"></th><th>RAW File</th><th>Library Match</th><th>Size (RAW vs Lib)</th><th>Dims</th><th>GPS (RAW / Lib)</th><th>Comparison</th></tr></thead>
             <tbody>${list
               .map((c) => {
                 const fid = String(c.raw.driveFileId || c.raw.id);
                 const recBadge =
                   c.recommendation === "upgrade_raw"
                     ? `<span class="badge ok">RAW better</span>`
                     : c.recommendation === "keep_library"
                     ? `<span class="badge muted">Keep Library</span>`
                     : `<span class="badge warn">Review</span>`;
                 return `<tr>
                   <td><input type="checkbox" data-col-chk="${esc(fid)}" ${selectedIds.has(fid) ? "checked" : ""} /></td>
                   <td class="mono">${esc(c.raw.name)}</td>
                   <td class="mono muted">${esc(c.lib.name)}</td>
                   <td class="mono" style="white-space:nowrap;">${esc(formatBytes(c.raw.sizeBytes))} <span class="muted">vs</span> ${esc(formatBytes(c.lib.sizeBytes))}</td>
                   <td class="mono muted" style="white-space:nowrap;">${fmtDims(c.raw)} / ${fmtDims(c.lib)}</td>
                   <td style="white-space:nowrap;">${fmtGps(c.raw)} / ${fmtGps(c.lib)}</td>
                   <td>${recBadge} <span class="muted" style="font-size:0.74rem;">${esc(c.reasons.join(" · "))}</span></td>
                 </tr>`;
               })
               .join("")}</tbody>`
          : `<tbody><tr><td class="muted" style="padding:1.25rem;text-align:center;">No items in this category.</td></tr></tbody>`;
      }

      body.innerHTML = `
        ${
          primaryEv
            ? `<div class="banner warn" style="margin-bottom:0.75rem;font-size:0.84rem;">
                 <strong>Existing event detected on ${esc(pile.key)}:</strong>
                 <code>${esc(primaryEv.relPath)}</code> (${Number(primaryEv.totalFiles || 0).toLocaleString()} files${primaryEv.readmeStatus === "ready" ? ", README.md present" : ""}).
                 Instead of creating a second event folder (0 templates wasted!), merge only the truly new or upgraded files into this event — or mark the day done.
               </div>`
            : `<div class="banner info" style="margin-bottom:0.75rem;font-size:0.84rem;">
                 Found existing <code>library/</code> files on ${esc(pile.key)} (no canonical event folder prefix yet).
               </div>`
        }

        <div class="kpi-grid" style="margin-bottom:0.75rem;">
          <button type="button" class="card" data-col-tab="new" style="text-align:left;cursor:pointer;${activeTab === "new" ? "border-color:var(--accent);" : ""}">
            <div class="card-label">Truly New</div>
            <div class="card-value">${s.newCount}</div>
            <div class="card-sub">Safe to partial-import</div>
          </button>
          <button type="button" class="card" data-col-tab="upgrade" style="text-align:left;cursor:pointer;${activeTab === "upgrade" ? "border-color:var(--accent);" : ""}">
            <div class="card-label">RAW Upgrades</div>
            <div class="card-value">${s.upgradeCount}</div>
            <div class="card-sub">${s.rawHasGpsOnlyCount} keep GPS · ${s.higherResCount} higher res</div>
          </button>
          <button type="button" class="card" data-col-tab="keep" style="text-align:left;cursor:pointer;${activeTab === "keep" ? "border-color:var(--accent);" : ""}">
            <div class="card-label">Keep Lib / Review</div>
            <div class="card-value">${s.keepLibraryCount + s.reviewCount}</div>
            <div class="card-sub">${s.formatDiffCount} format diff (e.g. HEIC/JPG)</div>
          </button>
          <button type="button" class="card" data-col-tab="exact" style="text-align:left;cursor:pointer;${activeTab === "exact" ? "border-color:var(--accent);" : ""}">
            <div class="card-label">Exact SHA-256</div>
            <div class="card-value">${s.exactCount}</div>
            <div class="card-sub">Already byte-identical</div>
          </button>
        </div>

        <div id="colTransferWrap" class="hidden" style="margin-bottom:0.65rem;">
          <div class="progress-track" style="height:8px;"><div id="colTransferBar" class="progress-fill" style="width:0%;"></div></div>
          <div id="colTransferText" class="mono muted" style="font-size:0.74rem;margin-top:0.2rem;"></div>
        </div>
        <div id="colActionMsg" class="muted" style="font-size:0.8rem;margin-bottom:0.5rem;"></div>

        <div class="table-wrap" style="max-height:46vh;overflow:auto;">
          <table>${rowsHtml}</table>
        </div>`;

      footer.innerHTML = `
        <div style="display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap;">
          <button id="colSelectNew" type="button" class="secondary icon-btn">Select All New (${s.newCount})</button>
          <button id="colSelectUpgrades" type="button" class="secondary icon-btn" ${s.upgradeCount ? "" : "disabled"}>+ Add Upgrades (${s.upgradeCount})</button>
          <button id="colClearSel" type="button" class="secondary icon-btn">Clear (${selectedIds.size})</button>
        </div>
        <div style="display:flex;gap:0.45rem;align-items:center;flex-wrap:wrap;">
          <button id="colMarkDone" type="button" class="secondary">Mark Day Done (Skip)</button>
          ${
            primaryEv
              ? `<button id="colImportSel" type="button" ${editOn && selectedIds.size > 0 ? "" : "disabled"} title="${editOn ? "Move selected files into existing event folder (0 templates used)" : "Turn ON Drive Edit Mode in Events"}">Partial Import Selected (${selectedIds.size}) → Existing Folder</button>`
              : ""
          }
        </div>`;

      body.querySelectorAll("[data-col-tab]").forEach((b) => {
        b.addEventListener("click", () => { activeTab = b.dataset.colTab; renderReport(); });
      });
      body.querySelectorAll("[data-col-chk]").forEach((chk) => {
        chk.addEventListener("change", (e) => {
          if (e.target.checked) selectedIds.add(chk.dataset.colChk);
          else selectedIds.delete(chk.dataset.colChk);
          renderReport();
        });
      });
      document.getElementById("colSelectNew")?.addEventListener("click", () => {
        for (const f of report.trulyNew) selectedIds.add(String(f.driveFileId || f.id));
        renderReport();
      });
      document.getElementById("colSelectUpgrades")?.addEventListener("click", () => {
        for (const c of upgrades) selectedIds.add(String(c.raw.driveFileId || c.raw.id));
        renderReport();
      });
      document.getElementById("colClearSel")?.addEventListener("click", () => {
        selectedIds.clear();
        renderReport();
      });
      document.getElementById("colMarkDone")?.addEventListener("click", async () => {
        const planId = `import_${slugifyEventSegment(sourceName || "all")}_${slugifyEventSegment(pile.key)}`;
        try {
          await catalog.saveImportPlan(planId, {
            source: sourceName || "all",
            dateKey: pile.key,
            year: pile.year,
            targetFolderName: primaryEv?.currentName || "",
            targetRelPath: primaryEv?.relPath || "",
            status: "executed",
            note: "Marked handled via Collision Dialog",
            executedAt: new Date().toISOString(),
          });
        } catch (_e) {}
        if (!Array.isArray(state.importView.executedKeys)) state.importView.executedKeys = [];
        if (!state.importView.executedKeys.includes(pile.key)) state.importView.executedKeys.push(pile.key);
        closeModal();
        if (typeof onResolved === "function") onResolved("skipped");
      });
      document.getElementById("colImportSel")?.addEventListener("click", async () => {
        if (!primaryEv || !selectedIds.size) return;
        const ids = Array.from(selectedIds);
        const ok = window.confirm(
          `Move ${ids.length} selected file(s) into existing folder?\n\n${primaryEv.relPath}\n\n• Uses 0 template slots & keeps your existing README.md.\n• Moves files out of raw/ (0 extra Drive quota).`
        );
        if (!ok) return;
        const btn = document.getElementById("colImportSel");
        const wrap = document.getElementById("colTransferWrap");
        const bar = document.getElementById("colTransferBar");
        const txt = document.getElementById("colTransferText");
        const msg = document.getElementById("colActionMsg");
        if (btn) btn.disabled = true;
        if (wrap) wrap.classList.remove("hidden");

        let moved = 0;
        let failed = 0;
        let firstErr = "";
        const CHUNK = 30;
        const planId = `import_${slugifyEventSegment(sourceName || "all")}_${slugifyEventSegment(pile.key)}`;
        const transferId = `partial_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const startedAt = new Date().toISOString();
        try {
          await catalog.createOrUpdateTransferLog(transferId, {
            type: "partial_import",
            status: "in_progress",
            eventFolderId: primaryEv.folderId,
            eventRelPath: primaryEv.relPath,
            source: sourceName || "all",
            dateKey: pile.key,
            planId,
            requestedCount: ids.length,
            movedCount: 0,
            failedCount: 0,
            movedFiles: [],
            failedFiles: [],
            actor: auth.currentUser?.email || null,
            startedAt,
          });
          for (let i = 0; i < ids.length; i += CHUNK) {
            const slice = ids.slice(i, i + CHUNK);
            const pct = Math.round((i / ids.length) * 100);
            if (bar) bar.style.width = `${Math.max(3, pct)}%`;
            if (txt) txt.textContent = `Moving ${i + 1}–${Math.min(i + slice.length, ids.length)} / ${ids.length} (${moved} moved, ${failed} failed)…`;
            const res = await catalog.moveFilesToEventFolder({
              eventFolderId: primaryEv.folderId,
              eventRelPath: primaryEv.relPath,
              driveFileIds: slice,
              planId,
              transferId,
            });
            moved += Number(res.movedCount || 0);
            failed += Number(res.failedCount || 0);
            if (!firstErr && res.failedFiles && res.failedFiles[0]?.error) {
              firstErr = res.failedFiles[0].error;
            }
          }
          const finalStatus = failed && !moved ? "failed" : failed ? "partial" : "completed";
          await catalog.createOrUpdateTransferLog(transferId, {
            status: finalStatus,
            lastError: firstErr || null,
          });
          if (bar) bar.style.width = "100%";
          const summaryMsg = `${finalStatus === "failed" ? "FAILED" : finalStatus === "partial" ? "Partial" : "Done"}! Moved ${moved} / ${ids.length} file(s) into ${primaryEv.relPath}${failed ? ` (${failed} failed${firstErr ? `: ${firstErr}` : ""})` : ""}.`;
          if (txt) txt.textContent = summaryMsg;
          if (msg) msg.textContent = `${summaryMsg} Logged in Import → Transfer Log (${transferId}).`;
          if (moved > 0 || finalStatus === "completed") {
            await catalog.saveImportPlan(planId, {
              source: sourceName || "all",
              dateKey: pile.key,
              year: pile.year,
              targetFolderName: primaryEv.currentName,
              targetRelPath: primaryEv.relPath,
              transferId,
              status: finalStatus === "completed" ? "executed" : "partial",
              movedCount: moved,
              failedCount: failed,
              executedAt: new Date().toISOString(),
            }).catch(() => {});
            if (finalStatus === "completed") {
              if (!Array.isArray(state.importView.executedKeys)) state.importView.executedKeys = [];
              if (!state.importView.executedKeys.includes(pile.key)) state.importView.executedKeys.push(pile.key);
            }
            state.folders = [];
            if (typeof onResolved === "function") onResolved("partial_imported");
          } else {
            if (btn) btn.disabled = false;
          }
        } catch (err) {
          if (msg) msg.textContent = `Partial import failed: ${err.message}`;
          if (btn) btn.disabled = false;
        }
      });
    };

    drawShell();

    (async () => {
      const [rawList, existingList] = await Promise.all([
        rawFiles ? Promise.resolve(rawFiles) : catalog.fetchImportPileAll({ source: sourceName, dateKey: pile.key, year: pile.year, maxFiles: 1500 }).then((r) => r.allFiles),
        libFiles ? Promise.resolve(libFiles) : catalog.fetchLibraryFilesForDate(pile.key, pile.year),
      ]);
      report = classifyImportCollisions(rawList, existingList);
      for (const f of report.trulyNew) selectedIds.add(String(f.driveFileId || f.id));
      if (report.summary.newCount === 0 && report.summary.upgradeCount > 0) activeTab = "upgrade";
      renderReport();
    })().catch((err) => {
      const body = document.getElementById("colBody");
      if (body) body.innerHTML = `<div class="banner err">Could not analyze collisions: ${esc(err.message)}</div>`;
    });
  }

  function openImportPileStudio(sourceName, piles = [], startIndex = 0, { onImported = null } = {}) {
    if (!piles.length) return;
    let idx = Math.max(0, Math.min(startIndex, piles.length - 1));
    let impMap = null;
    let impPin = null;
    let impGpsLayer = null;
    let stepToken = 0;
    let savedSplitPct = 52;
    let savedThumbSize = 132;
    try {
      const sp = Number(localStorage.getItem("photo-gc-imp-split"));
      if (Number.isFinite(sp) && sp >= 25 && sp <= 75) savedSplitPct = sp;
      const ts = Number(localStorage.getItem("photo-gc-imp-thumb-size"));
      if (Number.isFinite(ts) && ts >= 76 && ts <= 260) savedThumbSize = ts;
    } catch (_e) {}

    const backdrop = document.createElement("div");
    backdrop.className = "ev-modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    document.body.appendChild(backdrop);

    const destroyMap = () => {
      if (impMap) {
        try { impMap.remove(); } catch (_e) {}
        impMap = null;
        impPin = null;
        impGpsLayer = null;
      }
    };
    const closeModal = () => {
      stepToken += 1;
      document.removeEventListener("keydown", onKey);
      destroyMap();
      backdrop.remove();
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); closeModal(); return; }
      const tag = ev.target?.tagName?.toLowerCase() || "";
      if (tag === "input" || tag === "textarea") return;
      if (ev.key.toLowerCase() === "s" || ev.key === "ArrowRight") {
        if (idx < piles.length - 1) { idx += 1; renderStep(); }
      } else if (ev.key === "ArrowLeft") {
        if (idx > 0) { idx -= 1; renderStep(); }
      }
    };
    document.addEventListener("keydown", onKey);

    const renderStep = () => {
      destroyMap();
      const myToken = ++stepToken;
      const pile = piles[idx];
      const activeSource = sourceName || pile.source || "";
      const activeSourceDisplay = activeSource ? `raw/${activeSource}` : "raw/ (all sources)";
      const fileCreateEnabled = Boolean(state.importView.fileCreateConfig?.enabled);
      const initialFolder = suggestImportFolderName(pile, "", "");
      const initialTitle =
        pile.key && /^\d{4}-\d{2}-\d{2}$/.test(pile.key)
          ? `Event ${pile.key}`
          : `Import ${pile.key}`;
      const isDateFull = /^\d{4}-\d{2}-\d{2}$/.test(String(pile.key || ""));
      const dStart = isDateFull
        ? pile.key
        : /^\d{4}-\d{2}$/.test(String(pile.key || ""))
        ? `${pile.key}-01`
        : `${pile.year || "2026"}-00-00`;
      let userEditedFolder = false;
      let userEditedTitle = false;
      let activeGpsPoints = [];
      let selectedAnchor =
        pile.centerLat !== null && pile.centerLng !== null
          ? { lat: Number(pile.centerLat), lng: Number(pile.centerLng) }
          : null;

      const extBadges = pile.extCounts
        ? Object.entries(pile.extCounts)
            .map(([k, v]) => `<span class="badge muted">${Number(v).toLocaleString()} ${esc(k)}</span>`)
            .join(" ")
        : "";
      const clueBadges = Array.isArray(pile.clues)
        ? pile.clues.map((c) => `<span class="badge info">clue: ${esc(c)}</span>`).join(" ")
        : "";

      backdrop.innerHTML = `
        <div class="ev-modal geo-studio-modal imp-studio-modal">
          <div class="ev-modal-header">
            <div style="display:flex;align-items:center;gap:0.6rem;min-width:0;flex-wrap:wrap;">
              <strong style="font-size:0.98rem;">Import Studio</strong>
              <span class="badge info">${idx + 1} / ${piles.length}</span>
              <span class="mono muted" style="font-size:0.8rem;">${esc(activeSourceDisplay)} · ${esc(pile.key)}</span>
              <span class="badge warn">${Number(pile.unimported || 0).toLocaleString()} unimported</span>
            </div>
            <div class="imp-split-controls">
              <label title="Adjust Images vs Map width (16:9 widescreen)">
                <span>Images / Map</span>
                <input id="impSplitSlider" type="range" min="25" max="75" step="1" value="${savedSplitPct}" />
                <span id="impSplitLabel" class="mono">${savedSplitPct}%</span>
              </label>
              <label title="Adjust thumbnail tile size">
                <span>Size</span>
                <input id="impThumbSlider" type="range" min="76" max="260" step="4" value="${savedThumbSize}" />
                <span id="impThumbLabel" class="mono">${savedThumbSize}px</span>
              </label>
              <button id="impClose" type="button" class="secondary icon-btn">Close (Esc)</button>
            </div>
          </div>
          <div class="ev-modal-body imp-studio-body">
            <div id="impStudioGrid" class="imp-studio-grid" style="--imp-img-fr:${savedSplitPct}fr;--imp-map-fr:${100 - savedSplitPct}fr;--imp-thumb-px:${savedThumbSize}px;">
              <div class="imp-meta-col">
                <div class="panel" style="margin:0;padding:0.65rem;">
                  <div class="chip-row">${extBadges}${clueBadges}</div>
                  <div class="muted" style="font-size:0.76rem;margin-top:0.3rem;">
                    ${Number(pile.total || 0).toLocaleString()} total · ${Number(pile.imported || 0).toLocaleString()} already in Library · ${esc(formatBytes(pile.unimportedBytes || pile.bytes || 0))}
                  </div>
                </div>

                <div class="form-field">
                  <label for="impTargetFolder" style="display:flex;justify-content:space-between;align-items:center;">
                    <span>Target Library Folder</span>
                    <span class="mono muted" style="font-size:0.7rem;">library/${esc(pile.year || "YYYY")}/</span>
                  </label>
                  <input id="impTargetFolder" type="text" class="mono" value="${esc(initialFolder)}" />
                  <div id="impFolderVal" class="ev-val-msg"></div>
                </div>

                <div class="form-field">
                  <label for="impTitle">Event Title</label>
                  <input id="impTitle" type="text" value="${esc(initialTitle)}" />
                </div>

                <div class="form-field">
                  <label for="impSearch">Search Place (OpenStreetMap)</label>
                  <div style="display:flex;gap:0.35rem;">
                    <input id="impSearch" type="search" placeholder="Search city or landmark…" style="flex:1;" />
                    <button id="impSearchBtn" type="button" class="secondary icon-btn">Search</button>
                  </div>
                  <div id="impSearchResults" class="geo-search-results"></div>
                </div>

                <div class="form-grid-2">
                  <div class="form-field">
                    <label for="impLocation">Location</label>
                    <input id="impLocation" type="text" placeholder="Auto-filled from GPS" />
                  </div>
                  <div class="form-field">
                    <label for="impGeo" style="display:flex;justify-content:space-between;align-items:center;">
                      <span>GPS</span>
                      <button id="impUseCentroid" type="button" class="secondary icon-btn" style="padding:0.06rem 0.35rem;font-size:0.68rem;" disabled>Centroid</button>
                    </label>
                    <input id="impGeo" type="text" class="mono" placeholder="lat, lng or GMaps URL" value="${selectedAnchor ? `${selectedAnchor.lat.toFixed(5)}, ${selectedAnchor.lng.toFixed(5)}` : ""}" />
                  </div>
                </div>

                <div class="panel" style="margin:0;padding:0.55rem 0.65rem;font-size:0.78rem;display:flex;flex-wrap:wrap;gap:0.75rem;align-items:center;">
                  <label style="display:inline-flex;gap:0.3rem;align-items:center;cursor:pointer;">
                    <input id="impExcludeVideos" type="checkbox" checked /> Skip videos
                  </label>
                  <label style="display:inline-flex;gap:0.3rem;align-items:center;cursor:pointer;">
                    <input type="radio" name="impActionMode" value="move" checked /> Move via Template Pool (0 quota)
                  </label>
                  <label style="display:inline-flex;gap:0.3rem;align-items:center;cursor:pointer;">
                    <input type="radio" name="impActionMode" value="copy" /> Plan copy (keep in raw/)
                  </label>
                </div>

                <div>
                  <div class="section-heading" style="margin-bottom:0.25rem;font-size:0.76rem;">README.md Preview</div>
                  <pre id="impReadmePreview" class="event-readme-preview" style="min-height:130px;max-height:180px;"></pre>
                </div>
                <div id="impCollisionAlert" class="hidden"></div>
                <div id="impSaveMsg" class="muted" style="font-size:0.78rem;"></div>
                <div id="impTransferWrap" class="hidden" style="display:flex;flex-direction:column;gap:0.25rem;">
                  <div class="progress-track" style="height:8px;"><div id="impTransferBar" class="progress-fill" style="width:0%;transition:width 0.2s ease;"></div></div>
                  <div id="impTransferText" class="mono muted" style="font-size:0.72rem;"></div>
                </div>
              </div>

              <div class="imp-photos-col">
                <div class="imp-pane-head">
                  <span style="font-weight:600;font-size:0.82rem;">Photos</span>
                  <div class="chip-row" style="align-items:center;">
                    <span id="impPreviewMeta" class="badge muted">Loading ${esc(activeSourceDisplay)}…</span>
                    <button id="impToggleAutoThumb" type="button" class="secondary icon-btn" style="padding:0.12rem 0.45rem;font-size:0.7rem;" title="Pause or resume background WebP thumbnail generation">Pause thumbs</button>
                  </div>
                </div>
                <div id="impPreviewStrip" class="imp-photo-grid">
                  <div class="muted" style="font-size:0.78rem;padding:0.75rem;grid-column:1 / -1;">Fetching photo list from Firestore…</div>
                </div>
              </div>

              <div class="imp-map-col">
                <div class="imp-pane-head">
                  <span style="font-weight:600;font-size:0.82rem;">Location Map</span>
                  <span id="impGpsSpread" class="badge muted">Loading GPS…</span>
                </div>
                <div id="impMapBox" class="geo-studio-map imp-map-box"></div>
                <div id="impPoolStatusBanner" class="banner ${state.eventCuration.driveEditConfig?.enabled && state.importView.templatePool?.availableCount > 0 ? "ok" : "warn"}" style="margin:0;padding:0.45rem 0.65rem;font-size:0.75rem;">
                  ${
                    state.eventCuration.driveEditConfig?.enabled && state.importView.templatePool?.availableCount > 0
                      ? `Ready! <strong>${state.importView.templatePool.availableCount}</strong> template(s) in <code>library/${esc(state.importView.templatePool.templateFolderName || "_template")}/</code> · Edit Mode <strong>ON</strong>.`
                      : state.importView.templatePoolLoading || state.importView.templatePool === null
                      ? `Checking template pool in <code>library/_template/</code>…`
                      : !state.eventCuration.driveEditConfig?.enabled
                      ? `Turn ON <strong>Drive Edit Mode</strong> in Events to enable live import.`
                      : `0 ready template slots found in <code>library/_template/</code>. Run the Apps Script generator, then click <strong>Check Pool</strong>.`
                  }
                </div>
              </div>
            </div>
          </div>
          <div class="ev-modal-footer">
            <div style="display:flex;gap:0.45rem;align-items:center;">
              <button id="impPrev" type="button" class="secondary" ${idx <= 0 ? "disabled" : ""}>← Prev</button>
              <span class="muted" style="font-size:0.78rem;">Auto reverse-geocodes GPS centroid to name folder</span>
            </div>
            <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
              <button id="impSkip" type="button" class="secondary">Skip (S)</button>
              <button id="impSaveNext" type="button" class="secondary">${idx < piles.length - 1 ? "Save Plan → Next" : "Save Plan &amp; Close"}</button>
              <button id="impExecuteNow" type="button" ${state.eventCuration.driveEditConfig?.enabled && (state.importView.templatePool?.availableCount ?? 0) > 0 ? "" : "disabled"} title="Consume 1 template folder in library/_template/, rename it, overwrite README.md, and move this day's files into library/">Import Now (Use 1 Template)</button>
            </div>
          </div>
        </div>`;

      const folderInp = document.getElementById("impTargetFolder");
      const folderVal = document.getElementById("impFolderVal");
      const titleInp = document.getElementById("impTitle");
      const locInp = document.getElementById("impLocation");
      const geoInp = document.getElementById("impGeo");
      const searchInp = document.getElementById("impSearch");
      const searchRes = document.getElementById("impSearchResults");
      const centroidBtn = document.getElementById("impUseCentroid");
      const readmePre = document.getElementById("impReadmePreview");
      const saveMsg = document.getElementById("impSaveMsg");

      const refreshPreview = () => {
        const fName = (folderInp?.value || "").trim();
        const isCanon = isCanonicalEventFolderName(fName);
        if (folderVal) {
          folderVal.className = `ev-val-msg ${isCanon ? "ok" : "warn"}`;
          folderVal.textContent = isCanon ? "✓ Valid canonical folder name" : "⚠ Expected YYYY-MM-DD_event-slug";
        }
        const meta = {
          id: fName || initialFolder,
          title: (titleInp?.value || "").trim() || initialTitle,
          date_start: dStart,
          date_end: dStart,
          location: (locInp?.value || "").trim(),
          geo: (geoInp?.value || "").trim(),
          people: [],
          tags: ["imported", ...(activeSource ? [`source:${activeSource}`] : [])],
          cover: "",
          visibility: "private",
        };
        if (readmePre) readmePre.textContent = formatEventReadme(meta, `# ${meta.title}`);
      };

      const reverseLookup = async (lat, lng) => {
        try {
          const resp = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
            { headers: { Accept: "application/json" } }
          );
          if (!resp.ok) return { label: "", slugHint: "" };
          const data = await resp.json();
          const a = data.address || {};
          const city = a.city || a.town || a.village || a.suburb || a.county || "";
          const country = a.country || "";
          const landmark = a.tourism || a.amenity || a.attraction || a.park || a.neighbourhood || "";
          return {
            label: [city, country].filter(Boolean).join(", ") || data.display_name || "",
            slugHint: landmark && city ? `${city} ${landmark}` : city || country || "",
          };
        } catch (_e) {
          return { label: "", slugHint: "" };
        }
      };

      const applyLocationSuggestion = (label, slugHint) => {
        if (locInp && label) locInp.value = label;
        const proposedSlug = slugHint || label;
        if (!userEditedFolder && folderInp && proposedSlug) {
          folderInp.value = suggestImportFolderName(pile, proposedSlug, "");
        }
        if (!userEditedTitle && titleInp && proposedSlug) {
          titleInp.value = proposedSlug;
        }
        refreshPreview();
      };

      const setPin = async (lat, lng, { lookup = false, zoom = null } = {}) => {
        const latF = Number(lat).toFixed(5);
        const lngF = Number(lng).toFixed(5);
        selectedAnchor = { lat: Number(latF), lng: Number(lngF) };
        if (geoInp) geoInp.value = `${latF}, ${lngF}`;
        if (impMap && typeof L !== "undefined") {
          if (impPin) impPin.setLatLng([Number(latF), Number(lngF)]);
          else impPin = L.marker([Number(latF), Number(lngF)]).addTo(impMap);
          if (zoom) impMap.setView([Number(latF), Number(lngF)], zoom);
        }
        refreshPreview();
        if (lookup) {
          const place = await reverseLookup(lat, lng);
          if (myToken === stepToken && place.label) {
            applyLocationSuggestion(place.label, place.slugHint);
          }
        }
      };

      const mapBox = document.getElementById("impMapBox");
      if (mapBox && typeof L !== "undefined") {
        impMap = L.map(mapBox, { zoomControl: true }).setView(
          selectedAnchor ? [selectedAnchor.lat, selectedAnchor.lng] : [20, 10],
          selectedAnchor ? 12 : 2
        );
        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: "&copy; OpenStreetMap contributors",
        }).addTo(impMap);
        if (selectedAnchor) impPin = L.marker([selectedAnchor.lat, selectedAnchor.lng]).addTo(impMap);
        impMap.on("click", (ev) => setPin(ev.latlng.lat, ev.latlng.lng, { lookup: true }));
        setTimeout(() => { if (impMap) impMap.invalidateSize(); }, 80);
      }

      folderInp?.addEventListener("input", () => {
        userEditedFolder = Boolean(folderInp.value.trim());
        refreshPreview();
      });
      titleInp?.addEventListener("input", () => {
        userEditedTitle = true;
        if (!userEditedFolder && folderInp) {
          folderInp.value = buildEventFolderNameFromDates(dStart, dStart, titleInp.value);
        }
        refreshPreview();
      });
      locInp?.addEventListener("input", refreshPreview);
      geoInp?.addEventListener("input", () => {
        const p = parseGoogleMapsInput(geoInp.value);
        if (p.valid && !p.empty && p.source !== "coords") {
          setPin(p.lat, p.lng, { lookup: true, zoom: 13 });
        } else {
          refreshPreview();
        }
      });

      document.getElementById("impClose")?.addEventListener("click", closeModal);
      document.getElementById("impPrev")?.addEventListener("click", () => { if (idx > 0) { idx -= 1; renderStep(); } });
      document.getElementById("impSkip")?.addEventListener("click", () => { if (idx < piles.length - 1) { idx += 1; renderStep(); } else closeModal(); });

      document.getElementById("impSearchBtn")?.addEventListener("click", async () => {
        const q = (searchInp?.value || "").trim();
        if (!q || !searchRes) return;
        searchRes.innerHTML = `<div class="muted" style="font-size:0.74rem;">Searching…</div>`;
        try {
          const resp = await fetch(
            `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`,
            { headers: { Accept: "application/json" } }
          );
          const list = resp.ok ? await resp.json() : [];
          if (myToken !== stepToken) return;
          searchRes.innerHTML = (list || [])
            .map((r, i) => `<button type="button" class="geo-search-item" data-imp-res="${i}"><strong>${esc(r.name || (r.display_name || "").split(",")[0])}</strong><span class="muted" style="font-size:0.7rem;">${esc(r.display_name || "")}</span></button>`)
            .join("") || `<div class="muted" style="font-size:0.74rem;">No results.</div>`;
          searchRes.querySelectorAll("[data-imp-res]").forEach((b) => {
            b.addEventListener("click", () => {
              const r = list[Number(b.dataset.impRes)];
              if (!r) return;
              const shortName = String(r.name || (r.display_name || "").split(",")[0]).trim();
              setPin(Number(r.lat), Number(r.lon), { lookup: false, zoom: 13 });
              applyLocationSuggestion(r.display_name || shortName, shortName);
              searchRes.innerHTML = "";
            });
          });
        } catch (_e) {
          if (myToken === stepToken) searchRes.innerHTML = `<div class="muted" style="font-size:0.74rem;">Search failed.</div>`;
        }
      });

      centroidBtn?.addEventListener("click", () => {
        const sum = summarizeGeotaggedPoints(activeGpsPoints, null);
        if (sum.centroid) setPin(sum.centroid.lat, sum.centroid.lng, { lookup: true, zoom: 13 });
      });

      document.getElementById("impSaveNext")?.addEventListener("click", async () => {
        const targetFolderName = (folderInp?.value || "").trim();
        if (!targetFolderName) return;
        const mode = backdrop.querySelector(`input[name="impActionMode"]:checked`)?.value || "copy";
        const excludeVideos = Boolean(document.getElementById("impExcludeVideos")?.checked);
        const planId = `import_${slugifyEventSegment(activeSource || "all")}_${slugifyEventSegment(pile.key)}`;
        try {
          await catalog.saveImportPlan(planId, {
            source: activeSource || "all",
            dateKey: pile.key,
            year: pile.year,
            targetFolderName,
            targetRelPath: `library/${pile.year || dStart.slice(0, 4)}/${targetFolderName}`,
            title: (titleInp?.value || "").trim() || initialTitle,
            date_start: dStart,
            date_end: dStart,
            location: (locInp?.value || "").trim(),
            geo: (geoInp?.value || "").trim(),
            excludeVideos,
            actionMode: mode,
            unimportedCount: Number(pile.unimported || 0),
            requestedBy: auth.currentUser?.email || null,
          });
          if (saveMsg) saveMsg.textContent = `Saved import plan: ${planId}`;
          if (idx < piles.length - 1) { idx += 1; renderStep(); }
          else closeModal();
        } catch (err) {
          if (saveMsg) saveMsg.textContent = `Save failed: ${err.message}`;
        }
      });

      document.getElementById("impExecuteNow")?.addEventListener("click", async () => {
        const targetFolderName = (folderInp?.value || "").trim();
        const yearStr = /^\d{4}/.test(targetFolderName) ? targetFolderName.slice(0, 4) : String(pile.year || dStart.slice(0, 4));
        if (!targetFolderName || !/^\d{4}$/.test(yearStr)) {
          if (saveMsg) saveMsg.textContent = "Target folder must start with YYYY-MM-DD_...";
          return;
        }
        const excludeVideos = Boolean(document.getElementById("impExcludeVideos")?.checked);
        const execBtn = document.getElementById("impExecuteNow");
        const ok = window.confirm(
          `Execute live import using 1 template slot?\n\n` +
            `• Moves next event-NNN from library/_template/ → library/${yearStr}/${targetFolderName}\n` +
            `• Overwrites its README.md\n` +
            `• Moves matching RAW files${excludeVideos ? " (skipping videos)" : ""} into library/${yearStr}/${targetFolderName}\n` +
            `• Uses 0 extra Drive quota (single canonical copy).`
        );
        if (!ok) return;
        if (execBtn) execBtn.disabled = true;
        const tWrap = document.getElementById("impTransferWrap");
        const tBar = document.getElementById("impTransferBar");
        const tText = document.getElementById("impTransferText");
        const setTransferProgress = (pct, text) => {
          if (tWrap) tWrap.classList.remove("hidden");
          if (tBar) tBar.style.width = `${Math.max(2, Math.min(100, Math.round(pct)))}%`;
          if (tText) tText.textContent = text;
        };
        setTransferProgress(4, "Collecting matching RAW file IDs…");
        if (saveMsg) saveMsg.textContent = "";
        try {
          const { driveFileIds, truncated } = await catalog.fetchImportPileFileIds({
            source: activeSource,
            dateKey: pile.key,
            year: pile.year,
            excludeVideos,
            maxFiles: 1500,
          });
          if (!driveFileIds.length) {
            if (saveMsg) saveMsg.textContent = "No matching unimported RAW files found for this pile.";
            if (tWrap) tWrap.classList.add("hidden");
            if (execBtn) execBtn.disabled = false;
            return;
          }
          const meta = {
            id: targetFolderName,
            title: (titleInp?.value || "").trim() || initialTitle,
            date_start: dStart,
            date_end: dStart,
            location: (locInp?.value || "").trim(),
            geo: (geoInp?.value || "").trim(),
            people: [],
            tags: ["imported", ...(activeSource ? [`source:${activeSource}`] : [])],
            cover: "",
            visibility: "private",
          };
          const readmeContent = formatEventReadme(meta, `# ${meta.title}`);
          const planId = `import_${slugifyEventSegment(activeSource || "all")}_${slugifyEventSegment(pile.key)}`;
          const transferId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

          // Step 1: Consume 1 template slot (move, rename & overwrite README.md in ~1s)
          setTransferProgress(10, `Creating library/${yearStr}/${targetFolderName} from template…`);
          const initRes = await catalog.consumeTemplateAndImport({
            year: yearStr,
            targetFolderName,
            readmeContent,
            driveFileIds: [],
            source: activeSource || "all",
            dateKey: pile.key,
            planId,
            transferId,
            expectedTotal: driveFileIds.length,
            meta,
          });
          if (state.importView.templatePool) {
            state.importView.templatePool.availableCount = Number(
              initRes.remainingTemplates ?? Math.max(0, (state.importView.templatePool.availableCount || 1) - 1)
            );
          }

          // Step 2: Move files in chunks of 30 with live progress bar + persistent transfer log
          const CHUNK_SIZE = 30;
          let totalMoved = 0;
          let totalFailed = 0;
          let firstError = "";
          for (let offset = 0; offset < driveFileIds.length; offset += CHUNK_SIZE) {
            const chunk = driveFileIds.slice(offset, offset + CHUNK_SIZE);
            const pct = 10 + Math.round((offset / driveFileIds.length) * 90);
            setTransferProgress(
              pct,
              `Moving ${offset + 1}–${Math.min(offset + chunk.length, driveFileIds.length)} / ${driveFileIds.length} files (${totalMoved} moved, ${totalFailed} failed)…`
            );
            const chunkRes = await catalog.moveFilesToEventFolder({
              eventFolderId: initRes.eventFolderId,
              eventRelPath: initRes.eventRelPath,
              driveFileIds: chunk,
              planId,
              transferId,
            });
            totalMoved += Number(chunkRes.movedCount || 0);
            totalFailed += Number(chunkRes.failedCount || 0);
            if (!firstError && chunkRes.failedFiles && chunkRes.failedFiles[0]?.error) {
              firstError = chunkRes.failedFiles[0].error;
            }
            const donePct = 10 + Math.round((Math.min(offset + chunk.length, driveFileIds.length) / driveFileIds.length) * 90);
            setTransferProgress(donePct, `Moved ${totalMoved} / ${driveFileIds.length} file(s)${totalFailed ? ` · ${totalFailed} failed` : ""}…`);
          }

          const finalStatus = totalFailed && !totalMoved ? "failed" : totalFailed ? "partial" : "completed";
          await catalog.createOrUpdateTransferLog(transferId, {
            status: finalStatus,
            lastError: firstError || null,
          }).catch(() => {});
          await catalog.saveImportPlan(planId, {
            status: finalStatus === "completed" ? "executed" : finalStatus,
            transferId,
            movedCount: totalMoved,
            failedCount: totalFailed,
          }).catch(() => {});

          // Step 3: Only hide pile when ALL moves succeeded — keep failed/partial visible & logged!
          state.folders = []; // force fresh Events/Folders reload next visit
          if (finalStatus === "completed") {
            if (!Array.isArray(state.importView.executedKeys)) state.importView.executedKeys = [];
            if (!state.importView.executedKeys.includes(pile.key)) state.importView.executedKeys.push(pile.key);
            if (activeSource && !state.importView.executedKeys.includes(`${activeSource.toLowerCase()}::${pile.key}`)) {
              state.importView.executedKeys.push(`${activeSource.toLowerCase()}::${pile.key}`);
            }
          }
          pile.imported = Number(pile.imported || 0) + totalMoved;
          pile.unimported = Math.max(0, Number(pile.unimported || 0) - totalMoved);
          if (state.importsDoc && totalMoved > 0) {
            state.importsDoc.totalImported = Number(state.importsDoc.totalImported || 0) + totalMoved;
            state.importsDoc.totalUnimported = Math.max(0, Number(state.importsDoc.totalUnimported || 0) - totalMoved);
          }

          catalog.getTemplatePoolStatus().then((pRes) => {
            state.importView.templatePool = pRes;
            if (typeof onImported === "function") onImported(pile.key);
          }).catch(() => {});
          if (typeof onImported === "function") onImported(pile.key);

          const msgText =
            finalStatus === "failed"
              ? `Folder created (${initRes.eventRelPath}, ${initRes.usedTemplateName}), but 0 / ${driveFileIds.length} files moved (${totalFailed} failed). ${firstError || "See Import → Transfer Log."}`
              : `Imported ${totalMoved} / ${driveFileIds.length} file(s) into ${initRes.eventRelPath} (used ${initRes.usedTemplateName}, ${initRes.remainingTemplates} templates left)` +
                (totalFailed ? ` · ${totalFailed} failed (check Transfer Log)` : "") +
                (truncated ? " · capped at 1,500 files" : "");
          setTransferProgress(100, msgText);
          if (saveMsg) saveMsg.textContent = msgText;
          showScanNotice(`<span><strong>${esc(msgText)}</strong></span>`, finalStatus === "failed" ? "err" : totalFailed ? "warn" : "ok");

          if (finalStatus === "completed") {
            piles.splice(idx, 1);
            if (idx < piles.length) {
              setTimeout(() => { if (backdrop.isConnected) renderStep(); }, 900);
            } else {
              setTimeout(() => { if (backdrop.isConnected) closeModal(); }, 900);
            }
          } else if (execBtn) {
            execBtn.disabled = false;
          }
        } catch (err) {
          if (saveMsg) saveMsg.textContent = `Live import failed: ${err.message}`;
          if (execBtn) execBtn.disabled = false;
        }
      });

      const splitSlider = document.getElementById("impSplitSlider");
      const splitLabel = document.getElementById("impSplitLabel");
      const thumbSlider = document.getElementById("impThumbSlider");
      const thumbLabel = document.getElementById("impThumbLabel");
      const studioGrid = document.getElementById("impStudioGrid");
      const toggleAutoBtn = document.getElementById("impToggleAutoThumb");
      let autoThumbsActive = true;

      splitSlider?.addEventListener("input", () => {
        savedSplitPct = Number(splitSlider.value) || 52;
        if (splitLabel) splitLabel.textContent = `${savedSplitPct}%`;
        if (studioGrid) {
          studioGrid.style.setProperty("--imp-img-fr", `${savedSplitPct}fr`);
          studioGrid.style.setProperty("--imp-map-fr", `${100 - savedSplitPct}fr`);
        }
        try { localStorage.setItem("photo-gc-imp-split", String(savedSplitPct)); } catch (_e) {}
        if (impMap) impMap.invalidateSize();
      });

      thumbSlider?.addEventListener("input", () => {
        savedThumbSize = Number(thumbSlider.value) || 132;
        if (thumbLabel) thumbLabel.textContent = `${savedThumbSize}px`;
        if (studioGrid) {
          studioGrid.style.setProperty("--imp-thumb-px", `${savedThumbSize}px`);
        }
        try { localStorage.setItem("photo-gc-imp-thumb-size", String(savedThumbSize)); } catch (_e) {}
      });

      // Auto-check template pool & Drive Edit Mode so "Import Now" enables without manual click
      const syncExecuteBtnState = () => {
        const execBtnEl = document.getElementById("impExecuteNow");
        const poolBannerEl = document.getElementById("impPoolStatusBanner");
        const editOnNow = Boolean(state.eventCuration.driveEditConfig?.enabled);
        const tpNow = state.importView.templatePool;
        const avail = Number(tpNow?.availableCount || 0);
        const ready = editOnNow && avail > 0;
        if (execBtnEl) {
          execBtnEl.disabled = !ready;
          execBtnEl.title = ready
            ? `Consume 1 template folder (${avail} left) and move this day's files into library/`
            : !editOnNow
            ? "Disabled: Turn ON Drive Edit Mode in Events"
            : state.importView.templatePoolLoading || tpNow === null
            ? "Checking template pool in library/_template/…"
            : "Disabled: 0 ready template slots in library/_template/ (run Apps Script)";
        }
        if (poolBannerEl) {
          if (ready) {
            poolBannerEl.className = "banner ok";
            poolBannerEl.innerHTML = `Ready! <strong>${avail}</strong> template(s) in <code>library/${esc(tpNow?.templateFolderName || "_template")}/</code> · Edit Mode <strong>ON</strong>.`;
          } else if (state.importView.templatePoolLoading || tpNow === null) {
            poolBannerEl.className = "banner info";
            poolBannerEl.innerHTML = `Checking template pool in <code>library/_template/</code>…`;
          } else if (!editOnNow) {
            poolBannerEl.className = "banner warn";
            poolBannerEl.innerHTML = `Turn ON <strong>Drive Edit Mode</strong> in Events to enable <strong>Import Now</strong> (${avail} template(s) available).`;
          } else {
            poolBannerEl.className = "banner warn";
            poolBannerEl.innerHTML = `0 ready template slots found in <code>library/_template/</code>. Run the Apps Script generator, then click <strong>Check Pool</strong>.`;
          }
        }
      };
      syncExecuteBtnState();
      if (!state.eventCuration.driveEditLoaded || state.importView.templatePool === null) {
        Promise.all([
          state.eventCuration.driveEditLoaded
            ? Promise.resolve(state.eventCuration.driveEditConfig)
            : catalog.fetchDriveEditConfig().catch(() => ({ enabled: false })),
          state.importView.templatePool !== null
            ? Promise.resolve(state.importView.templatePool)
            : catalog.getTemplatePoolStatus().catch((err) => ({ found: false, availableCount: 0, totalSlots: 0, error: err?.message })),
        ]).then(([editCfgRes, poolRes]) => {
          state.eventCuration.driveEditConfig = editCfgRes;
          state.eventCuration.driveEditLoaded = true;
          state.importView.templatePool = poolRes;
          if (myToken === stepToken && backdrop.isConnected) {
            syncExecuteBtnState();
          }
        });
      }

      // Detect existing same-day Library event (e.g. 2016-10-06_angkor-wat) early!
      const libEventsCache = state.folders.length
        ? classifyLibraryEventFolders(state.folders, state.eventCuration.draftsByFolderId || {}).events
        : [];
      const sameDayMatches = findSameDayLibraryEvents(pile.key, libEventsCache);
      const colAlertEl = document.getElementById("impCollisionAlert");
      if (colAlertEl && sameDayMatches.length) {
        const firstEv = sameDayMatches[0];
        colAlertEl.className = "banner warn";
        colAlertEl.style.cssText = "margin:0;padding:0.5rem 0.65rem;font-size:0.76rem;display:flex;flex-direction:column;gap:0.35rem;";
        colAlertEl.innerHTML = `
          <div><strong>⚠ Existing event on ${esc(pile.key)}:</strong> <code>${esc(firstEv.relPath)}</code> (${Number(firstEv.totalFiles || 0).toLocaleString()} files).</div>
          <button type="button" class="icon-btn" id="btnOpenStudioCollision">Compare / Partial Import (0 templates)</button>`;
        document.getElementById("btnOpenStudioCollision")?.addEventListener("click", () => {
          openImportCollisionModal({
            sourceName: activeSource,
            pile,
            rawFiles: loadedImages.length ? loadedImages : null,
            existingEvents: sameDayMatches,
            onResolved: () => {
              piles.splice(idx, 1);
              if (typeof onImported === "function") onImported(pile.key);
              if (idx < piles.length) renderStep();
              else closeModal();
            },
          });
        });
      }

      refreshPreview();

      // If we already have a centroid from stats/imports, auto reverse-geocode immediately!
      if (selectedAnchor) {
        reverseLookup(selectedAnchor.lat, selectedAnchor.lng).then((place) => {
          if (myToken === stepToken && place.label) {
            applyLocationSuggestion(place.label, place.slugHint);
          }
        });
      }

      // Progressive loader: fetches ALL files & ALL GPS coordinates for this date/pile
      const strip = document.getElementById("impPreviewStrip");
      const metaEl = document.getElementById("impPreviewMeta");
      const spreadEl = document.getElementById("impGpsSpread");
      let loadedImages = [];
      let didInitialFit = false;
      let didAutoGeocode = Boolean(selectedAnchor);

      const buildTileHtml = (f) => {
        const fid = String(f.driveFileId || f.id);
        const extLabel = String(f.ext || "").toUpperCase() || (String(f.name || "").split(".").pop() || "IMG").toUpperCase().slice(0, 4);
        const shaAttr = f.sha256 ? ` data-thumb-sha="${esc(String(f.sha256).toLowerCase())}"` : "";
        const ph =
          f.thumbStatus === "ready" && f.thumbPath
            ? `<span class="imp-tile-ph" data-thumb-path="${esc(f.thumbPath)}" data-thumb-for="${esc(fid)}"${shaAttr}>${esc(extLabel)}</span>`
            : `<span class="imp-tile-ph" data-thumb-for="${esc(fid)}"${shaAttr}>${esc(extLabel)}</span>`;
        const gpsDot = f.hasGps && f.gps ? `<span class="imp-tile-gps" title="Has EXIF GPS">📍</span>` : "";
        return `
          <button type="button" class="imp-photo-tile" data-imp-open-file="${esc(fid)}" title="${esc(f.name || fid)}">
            <div class="imp-tile-media">${ph}${gpsDot}</div>
            <div class="imp-tile-name">${esc(f.name || fid)}</div>
          </button>`;
      };

      const renderGpsDots = (gpsList, totalFilesCount) => {
        activeGpsPoints = gpsList.map((f) => ({
          name: f.name || f.id,
          lat: Number(f.gps.lat),
          lng: Number(f.gps.lng),
        }));
        if (spreadEl) {
          if (activeGpsPoints.length) {
            const sum = summarizeGeotaggedPoints(activeGpsPoints, null);
            const pct = totalFilesCount ? Math.round((activeGpsPoints.length / totalFilesCount) * 100) : 100;
            spreadEl.className = "badge ok";
            spreadEl.textContent = `${activeGpsPoints.length} / ${totalFilesCount} GPS (${pct}%) · spread ${formatDistance(sum.maxSpreadKm)}`;
            if (!didAutoGeocode && sum.centroid) {
              didAutoGeocode = true;
              setPin(sum.centroid.lat, sum.centroid.lng, { lookup: true });
            }
          } else {
            spreadEl.className = "badge muted";
            spreadEl.textContent = `0 / ${totalFilesCount} GPS`;
          }
        }
        if (centroidBtn) centroidBtn.disabled = !activeGpsPoints.length;
        if (!impMap || typeof L === "undefined" || !activeGpsPoints.length) return;
        if (impGpsLayer) {
          try { impMap.removeLayer(impGpsLayer); } catch (_e) {}
          impGpsLayer = null;
        }
        const useCluster = activeGpsPoints.length > 150 && typeof L.markerClusterGroup === "function";
        const grp = useCluster ? L.markerClusterGroup({ maxClusterRadius: 42 }) : L.layerGroup();
        const bounds = [];
        for (const p of activeGpsPoints) {
          const cm = L.circleMarker([p.lat, p.lng], {
            radius: activeGpsPoints.length > 120 ? 5 : 6,
            color: "#38bdf8",
            fillColor: "#38bdf8",
            fillOpacity: 0.78,
            weight: 1.5,
          });
          cm.bindTooltip(esc(p.name));
          cm.on("click", () => setPin(p.lat, p.lng, { lookup: true, zoom: 14 }));
          grp.addLayer(cm);
          bounds.push([p.lat, p.lng]);
        }
        grp.addTo(impMap);
        impGpsLayer = grp;
        if (!didInitialFit && bounds.length) {
          didInitialFit = true;
          if (bounds.length === 1) impMap.setView(bounds[0], 13);
          else impMap.fitBounds(bounds, { padding: [32, 32], maxZoom: 14 });
        }
      };

      const wireTileClicks = () => {
        if (!strip) return;
        strip.querySelectorAll("[data-imp-open-file]:not([data-wired])").forEach((b) => {
          b.dataset.wired = "1";
          b.addEventListener("click", () => lightbox.open(loadedImages, b.dataset.impOpenFile));
        });
      };

      toggleAutoBtn?.addEventListener("click", () => {
        autoThumbsActive = !autoThumbsActive;
        toggleAutoBtn.textContent = autoThumbsActive ? "Pause thumbs" : "Resume thumbs";
        if (autoThumbsActive && strip) {
          hydrateThumbPlaceholders(strip, {
            autoGenerate: true,
            fileList: loadedImages,
            shouldStop: () => !autoThumbsActive || myToken !== stepToken || !backdrop.isConnected,
          });
        }
      });

      catalog
        .fetchImportPileAll({
          source: activeSource,
          dateKey: pile.key,
          year: pile.year,
          maxFiles: 1500,
          shouldCancel: () => myToken !== stepToken || !backdrop.isConnected,
          onBatch: ({ allFiles, images, gpsFiles, newImages, done }) => {
            if (myToken !== stepToken) return;
            loadedImages = images;
            if (metaEl) {
              const gpsPct = allFiles.length ? Math.round((gpsFiles.length / allFiles.length) * 100) : 0;
              metaEl.className = images.length ? "badge info" : "badge muted";
              metaEl.textContent = `${images.length} photos · ${gpsFiles.length}/${allFiles.length} GPS (${gpsPct}%)${done ? "" : " · loading…"}`;
            }
            if (strip && newImages.length) {
              if (strip.dataset.hasTiles !== "1") {
                strip.innerHTML = "";
                strip.dataset.hasTiles = "1";
              }
              strip.insertAdjacentHTML("beforeend", newImages.map(buildTileHtml).join(""));
              wireTileClicks();
              hydrateThumbPlaceholders(strip, {
                autoGenerate: autoThumbsActive,
                fileList: loadedImages,
                shouldStop: () => !autoThumbsActive || myToken !== stepToken || !backdrop.isConnected,
              });
            }
            renderGpsDots(gpsFiles, allFiles.length);
          },
        })
        .then(({ allFiles, images, gpsFiles }) => {
          if (myToken !== stepToken) return;
          loadedImages = images;
          if (metaEl) {
            const gpsPct = allFiles.length ? Math.round((gpsFiles.length / allFiles.length) * 100) : 0;
            metaEl.className = images.length ? "badge ok" : "badge warn";
            metaEl.textContent = `${images.length} photos · ${gpsFiles.length}/${allFiles.length} GPS (${gpsPct}%)`;
          }
          if (strip && !images.length) {
            strip.innerHTML = `<div class="muted" style="font-size:0.78rem;padding:0.75rem;grid-column:1 / -1;">No matching images found for ${esc(pile.key)} in ${esc(activeSourceDisplay)}.</div>`;
          } else if (strip) {
            wireTileClicks();
            hydrateThumbPlaceholders(strip, { autoGenerate: autoThumbsActive, fileList: loadedImages });
          }
          renderGpsDots(gpsFiles, allFiles.length);
        })
        .catch(() => {
          if (metaEl && myToken === stepToken) metaEl.textContent = "Load failed";
        });
    };

    renderStep();
  }

  async function renderImportHelperInto(container) {
    container.innerHTML = `<p class="muted">Loading RAW import helper summary…</p>`;
    const [impDoc, fcCfg, editCfg, execKeys, foldersLoaded] = await Promise.all([
      state.importsDoc ? Promise.resolve(state.importsDoc) : catalog.fetchImportStats().catch(() => null),
      state.importView.fileCreateLoaded
        ? Promise.resolve(state.importView.fileCreateConfig)
        : catalog.fetchFileCreateConfig().catch(() => ({ enabled: false, mode: "owner_oauth_or_gas" })),
      state.eventCuration.driveEditLoaded
        ? Promise.resolve(state.eventCuration.driveEditConfig)
        : catalog.fetchDriveEditConfig().catch(() => ({ enabled: false, mode: "service_account_edit" })),
      state.importView.executedKeysLoaded
        ? Promise.resolve(state.importView.executedKeys)
        : catalog.fetchExecutedImportKeys().catch(() => []),
      state.folders.length ? Promise.resolve(state.folders) : catalog.fetchFolders().catch(() => []),
    ]);
    state.importsDoc = impDoc;
    state.importView.fileCreateConfig = fcCfg;
    state.importView.fileCreateLoaded = true;
    state.eventCuration.driveEditConfig = editCfg;
    state.eventCuration.driveEditLoaded = true;
    state.importView.executedKeys = Array.isArray(execKeys) ? execKeys : [];
    state.importView.executedKeysLoaded = true;
    if (!state.folders.length && Array.isArray(foldersLoaded) && foldersLoaded.length) {
      state.folders = foldersLoaded;
    }

    // Auto-check template pool on first load so "Import Now" is ready right away
    if (state.importView.templatePool === null && !state.importView.templatePoolLoading && functions) {
      state.importView.templatePoolLoading = true;
      catalog
        .getTemplatePoolStatus()
        .then((res) => {
          state.importView.templatePool = res;
        })
        .catch(() => {
          state.importView.templatePool = { found: false, availableCount: 0, totalSlots: 0 };
        })
        .finally(() => {
          state.importView.templatePoolLoading = false;
          if (state.activeTab === "import" && typeof drawImportView === "function") {
            drawImportView();
          }
        });
    }
    const doc = state.importsDoc;
    if (!doc || !Array.isArray(doc.sources) || !doc.sources.length) {
      container.innerHTML = `
        <div class="panel">
          <div class="section-heading">Import from RAW Helper</div>
          <p class="muted" style="font-size:0.86rem;margin-bottom:0.75rem;">
            No pre-aggregated <code>stats/imports</code> snapshot yet. Click <strong>Analyze Overlap</strong> to compute per-source coverage (<em>already imported</em> vs <em>not yet imported</em>) and group unimported RAW photos into date piles (day / month) in a single pass over Firestore.
          </p>
          <button type="button" id="btnBuildImportStats">Analyze Overlap &amp; Build Import Piles</button>
        </div>`;
      container.querySelector("#btnBuildImportStats")?.addEventListener("click", () => triggerScanRequest("curation"));
      return;
    }

    const drawImportView = () => {
      const iv = state.importView;
      const sources = doc.sources || [];
      const nonFrozen = sources.filter((s) => !s.isFrozenBaseline);
      const isAllMode = iv.source === "__all__";
      if (!isAllMode && (!iv.source || !sources.some((s) => s.source === iv.source))) {
        iv.source = nonFrozen.length > 1 ? "__all__" : (nonFrozen[0]?.source || sources[0]?.source || "");
      }
      const allModeActive = iv.source === "__all__";
      const activeSrc = allModeActive ? null : sources.find((s) => s.source === iv.source) || sources[0];
      const allYearTotals = {};
      if (allModeActive) {
        for (const s of nonFrozen) {
          for (const [y, ys] of Object.entries(s.byYear || {})) {
            if (!allYearTotals[y]) allYearTotals[y] = { total: 0, imported: 0, unimported: 0 };
            allYearTotals[y].total += Number(ys.total || 0);
            allYearTotals[y].imported += Number(ys.imported || 0);
            allYearTotals[y].unimported += Number(ys.unimported || 0);
          }
        }
      }
      const yearMap = allModeActive ? allYearTotals : activeSrc?.byYear || {};
      const years = Object.keys(yearMap).sort((a, b) => b.localeCompare(a));
      const rawPiles = allModeActive
        ? mergeImportSourcePiles(nonFrozen, iv.granularity)
        : iv.granularity === "month"
        ? activeSrc?.monthPiles || []
        : activeSrc?.dayPiles || [];
      const executedSet = new Set(Array.isArray(iv.executedKeys) ? iv.executedKeys : []);
      const filteredPiles = filterAndSortImportPiles(rawPiles, {
        year: iv.year,
        status: iv.status,
        sortBy: iv.sortBy,
        dateQuality: iv.dateQuality || "dated",
        extFilter: iv.extFilter || "all",
      });
      const piles =
        iv.status === "unimported"
          ? filteredPiles.filter((p) => !executedSet.has(p.key))
          : filteredPiles;

      const totalNonFrozenFiles = nonFrozen.reduce((s, x) => s + Number(x.totalFiles || 0), 0);
      const totalNonFrozenImported = nonFrozen.reduce((s, x) => s + Number(x.importedCount || 0), 0);
      const totalNonFrozenUnimp = nonFrozen.reduce((s, x) => s + Number(x.unimportedCount || 0), 0);
      const totalNonFrozenBytes = nonFrozen.reduce((s, x) => s + Number(x.totalBytes || 0), 0);
      const totalNonFrozenPct = totalNonFrozenFiles ? Math.round((totalNonFrozenImported / totalNonFrozenFiles) * 100) : 0;

      const allCard =
        nonFrozen.length > 1
          ? `<button type="button" class="import-source-card${allModeActive ? " is-active" : ""}" data-import-src="__all__">
               <div style="display:flex;justify-content:space-between;align-items:center;gap:0.35rem;">
                 <strong class="mono">All RAW sources</strong>
                 <span class="badge info">merged</span>
               </div>
               <div style="font-size:0.78rem;margin:0.25rem 0;display:flex;gap:0.5rem;flex-wrap:wrap;">
                 <span class="badge ok">${totalNonFrozenImported.toLocaleString()} imported</span>
                 <span class="badge ${totalNonFrozenUnimp > 0 ? "warn" : "muted"}">${totalNonFrozenUnimp.toLocaleString()} remaining</span>
               </div>
               <div class="progress-track"><div class="progress-fill" style="width:${totalNonFrozenPct}%;"></div></div>
               <div class="muted" style="font-size:0.72rem;margin-top:0.2rem;">
                 ${totalNonFrozenFiles.toLocaleString()} total · ${esc(formatBytes(totalNonFrozenBytes))} (${totalNonFrozenPct}% in LIBRARY)
               </div>
             </button>`
          : "";

      const srcCards = allCard + sources
        .map((s) => {
          const pct = s.totalFiles ? Math.round((s.importedCount / s.totalFiles) * 100) : 0;
          const active = activeSrc && s.source === activeSrc.source ? " is-active" : "";
          return `<button type="button" class="import-source-card${active}" data-import-src="${esc(s.source)}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.35rem;">
              <strong class="mono">raw/${esc(s.source)}</strong>
              ${s.isFrozenBaseline ? `<span class="badge info">baseline</span>` : ""}
            </div>
            <div style="font-size:0.78rem;margin:0.25rem 0;display:flex;gap:0.5rem;flex-wrap:wrap;">
              <span class="badge ok">${s.importedCount.toLocaleString()} imported</span>
              <span class="badge ${s.unimportedCount > 0 ? "warn" : "muted"}">${s.unimportedCount.toLocaleString()} remaining</span>
              ${s.noHashCount ? `<span class="badge muted">${s.noHashCount.toLocaleString()} no hash</span>` : ""}
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
            <div class="muted" style="font-size:0.72rem;margin-top:0.2rem;">
              ${s.totalFiles.toLocaleString()} total · ${esc(formatBytes(s.totalBytes))} (${pct}% in LIBRARY)
              ${typeof s.exifCount === "number" ? `<br/>EXIF/filename dated: <strong>${s.exifCount.toLocaleString()}</strong> · fallback: ${Number(s.fallbackDateCount || 0).toLocaleString()}${s.videoCount ? ` · ${s.videoCount.toLocaleString()} videos` : ""}` : ""}
            </div>
          </button>`;
        })
        .join("");

      const libEventsForCollisions = state.folders.length
        ? classifyLibraryEventFolders(state.folders, state.eventCuration.draftsByFolderId || {}).events
        : [];
      const rows = piles
        .slice(0, 100)
        .map((p, idx) => {
          const proposed = suggestImportFolderName(p, "", "");
          const dayHits = findSameDayLibraryEvents(p.key, libEventsForCollisions);
          const dayBadge = dayHits.length
            ? `<div><span class="badge warn" style="font-size:0.65rem;" title="Existing event on same date: ${esc(dayHits[0].relPath)}">⚠ exists: ${esc(dayHits[0].currentName)}</span></div>`
            : "";
          const gmap =
            p.centerLat !== null && p.centerLng !== null
              ? `https://www.google.com/maps?q=${encodeURIComponent(`${p.centerLat},${p.centerLng}`)}`
              : "";
          const extBadges = p.extCounts
            ? Object.entries(p.extCounts)
                .map(([k, v]) => `<span class="badge muted" style="font-size:0.65rem;">${Number(v).toLocaleString()} ${esc(k)}</span>`)
                .join(" ")
            : "";
          const clueBadges = Array.isArray(p.clues) && p.clues.length
            ? p.clues.map((c) => `<span class="badge info" style="font-size:0.65rem;">clue: ${esc(c)}</span>`).join(" ")
            : "";
          const dqBadge =
            p.dateQuality === "fallback"
              ? `<span class="badge warn" style="font-size:0.65rem;" title="Date came from Drive upload/export time, not EXIF or filename">upload date</span>`
              : p.filenameDateCount > 0 && p.exifCount === 0
              ? `<span class="badge info" style="font-size:0.65rem;" title="Date extracted from filename">filename date</span>`
              : "";
          return `<tr data-pile-idx="${idx}">
            <td class="mono" style="white-space:nowrap;"><strong>${esc(p.key)}</strong><div>${dqBadge}</div>${dayBadge}</td>
            <td><strong>${p.unimported.toLocaleString()}</strong></td>
            <td class="muted">${p.imported.toLocaleString()}</td>
            <td class="muted">${p.total.toLocaleString()}</td>
            <td class="muted" style="white-space:nowrap;">${esc(formatBytes(p.unimportedBytes || p.bytes))}</td>
            <td style="font-size:0.76rem;word-break:break-word;">
              <div class="mono">${esc(p.folderHint || "—")}${gmap ? ` · <a href="${gmap}" target="_blank" rel="noopener">📍 Map</a>` : ""}</div>
              <div style="display:flex;gap:0.25rem;flex-wrap:wrap;margin-top:0.2rem;">${extBadges}${clueBadges}</div>
            </td>
            <td style="min-width:210px;">
              <input type="text" class="mono import-target-input" data-pile-target="${idx}" value="${esc(proposed)}" style="width:100%;font-size:0.76rem;padding:0.25rem 0.45rem;" />
            </td>
            <td style="white-space:nowrap;">
              ${dayHits.length ? `<button type="button" class="warn-btn icon-btn" data-compare-collision="${idx}" title="Compare same-day collision &amp; partial import into ${esc(dayHits[0].relPath)}">Compare</button>` : ""}
              <button type="button" class="secondary icon-btn" data-copy-import-name="${idx}" title="Copy proposed folder name">Copy</button>
              ${p.parentId ? `<button type="button" class="secondary icon-btn" data-open-import-folder="${esc(p.parentId)}" title="Open Import Studio">Open</button>` : ""}
            </td>
          </tr>`;
        })
        .join("");

      const fcEnabled = Boolean(iv.fileCreateConfig?.enabled);
      const tp = iv.templatePool;
      const editOn = Boolean(state.eventCuration.driveEditConfig?.enabled);
      const tpBadge = iv.templatePoolLoading
        ? `<span class="badge muted">Checking…</span>`
        : !tp
        ? `<span class="badge muted">Not checked</span>`
        : !tp.found
        ? `<span class="badge warn">Folder missing</span>`
        : tp.availableCount > 0
        ? `<span class="badge ok">${tp.availableCount} ready</span>`
        : `<span class="badge err">0 left — refill</span>`;
      container.innerHTML = `
        <div class="edit-mode-bar${fcEnabled ? " enabled" : ""}" style="margin-bottom:0.6rem;">
          <label class="switch-toggle" for="impFileCreateToggle">
            <input id="impFileCreateToggle" type="checkbox" ${fcEnabled ? "checked" : ""} />
            <span>Template Pool Mode (Option B): ${tpBadge}</span>
          </label>
          <div class="chip-row" style="align-items:center;flex-wrap:wrap;">
            <span class="muted" style="font-size:0.78rem;">
              ${
                tp?.found
                  ? `<code>library/${esc(tp.templateFolderName || "_template")}/</code> (${tp.availableCount}/${tp.totalSlots} with README.md${tp.sampleNames?.length ? ` · next: <strong>${esc(tp.sampleNames[0])}</strong>` : ""})`
                  : `Create 100 slots in <code>library/_template/event-001</code> via Google Apps Script`
              }
              · Edit Mode: <strong>${editOn ? "ON" : "OFF"}</strong>
            </span>
            <button type="button" class="secondary icon-btn" id="btnCheckTemplatePool" ${iv.templatePoolLoading ? "disabled" : ""}>Check Pool</button>
            <button type="button" class="secondary icon-btn" id="btnOpenAppsScriptModal">Apps Script (100 slots)</button>
          </div>
        </div>

        <div class="stats-meta" style="margin-bottom:0.75rem;">
          <span class="muted">
            <strong>LIBRARY baseline:</strong> ${Number(doc.canonicalTotalFiles || 0).toLocaleString()} files (${Number(doc.canonicalUniqueSha || 0).toLocaleString()} unique SHA-256) ·
            <strong>RAW total:</strong> ${Number(doc.totalRawFiles || 0).toLocaleString()}
            (<span class="badge ok">${Number(doc.totalImported || 0).toLocaleString()} imported</span>
            <span class="badge warn">${Number(doc.totalUnimported || 0).toLocaleString()} not yet imported</span>)
          </span>
          <div class="chip-row">
            <button type="button" class="icon-btn" id="btnOpenImportStudio" ${piles.length ? "" : "disabled"}>Review &amp; Import (${piles.length})</button>
            <button type="button" class="secondary icon-btn" id="btnRefreshImportStats">Rebuild Import Stats</button>
          </div>
        </div>

        <div class="import-source-grid">${srcCards}</div>

        <div class="toolbar" style="margin-top:0.85rem;">
          <select id="impGranularity" aria-label="Group piles by day or month">
            <option value="day" ${iv.granularity === "day" ? "selected" : ""}>Group by Day</option>
            <option value="month" ${iv.granularity === "month" ? "selected" : ""}>Group by Month</option>
          </select>
          <select id="impYear" aria-label="Filter by year">
            <option value="">All years (${years.length})</option>
            ${years.map((y) => {
              const ys = yearMap[y] || {};
              return `<option value="${esc(y)}" ${iv.year === y ? "selected" : ""}>${esc(y)} (${Number(ys.unimported || 0).toLocaleString()} left / ${Number(ys.total || 0).toLocaleString()})</option>`;
            }).join("")}
          </select>
          <select id="impStatus" aria-label="Filter by import status">
            <option value="unimported" ${iv.status === "unimported" ? "selected" : ""}>Not yet imported</option>
            <option value="imported" ${iv.status === "imported" ? "selected" : ""}>Already imported</option>
            <option value="all" ${iv.status === "all" ? "selected" : ""}>All piles</option>
          </select>
          <select id="impDateQuality" aria-label="Filter by date source">
            <option value="exif_only" ${iv.dateQuality === "exif_only" ? "selected" : ""}>EXIF dates only</option>
            <option value="dated" ${(iv.dateQuality || "dated") === "dated" ? "selected" : ""}>EXIF &amp; filename dates</option>
            <option value="all" ${iv.dateQuality === "all" ? "selected" : ""}>All (incl. upload-date dumps)</option>
            <option value="fallback" ${iv.dateQuality === "fallback" ? "selected" : ""}>Upload-date fallback only</option>
          </select>
          <select id="impExtFilter" aria-label="Filter by file type">
            <option value="all" ${(iv.extFilter || "all") === "all" ? "selected" : ""}>All types</option>
            <option value="heic_raw" ${iv.extFilter === "heic_raw" ? "selected" : ""}>HEIC / DNG / RAW</option>
            <option value="jpg_only" ${iv.extFilter === "jpg_only" ? "selected" : ""}>JPG only</option>
            <option value="no_video" ${iv.extFilter === "no_video" ? "selected" : ""}>Exclude video-only piles</option>
          </select>
          <select id="impSort" aria-label="Sort import piles">
            <option value="unimported_desc" ${iv.sortBy === "unimported_desc" ? "selected" : ""}>Sort: Largest unimported</option>
            <option value="total_desc" ${iv.sortBy === "total_desc" ? "selected" : ""}>Sort: Most photos</option>
            <option value="date_desc" ${iv.sortBy === "date_desc" ? "selected" : ""}>Sort: Newest date</option>
            <option value="date_asc" ${iv.sortBy === "date_asc" ? "selected" : ""}>Sort: Oldest date</option>
          </select>
          <span class="muted" style="font-size:0.8rem;">${piles.length} pile${piles.length === 1 ? "" : "s"} shown (of ${allModeActive ? rawPiles.length : iv.granularity === "month" ? activeSrc.monthPileCount : activeSrc.dayPileCount})</span>
        </div>

        <div id="importActionMsg" class="muted" style="font-size:0.8rem;margin-bottom:0.45rem;"></div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>${iv.granularity === "month" ? "Month" : "Date"}</th>
                <th>Not imported</th>
                <th>Imported</th>
                <th>Total</th>
                <th>Size</th>
                <th>Folder / GPS</th>
                <th>Proposed Library Folder</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="8" class="muted" style="text-align:center;padding:1.25rem;">No piles match this filter.</td></tr>`}
            </tbody>
          </table>
        </div>
        ${activeSrc?.truncated ? `<p class="muted" style="font-size:0.76rem;margin-top:0.4rem;">Note: showing top piles kept under Firestore 1 MiB document budget.</p>` : ""}`;

      container.querySelectorAll("[data-import-src]").forEach((btn) => {
        btn.addEventListener("click", () => {
          iv.source = btn.dataset.importSrc;
          iv.year = "";
          drawImportView();
        });
      });
      container.querySelector("#impGranularity")?.addEventListener("change", (e) => {
        iv.granularity = e.target.value;
        drawImportView();
      });
      container.querySelector("#impYear")?.addEventListener("change", (e) => {
        iv.year = e.target.value;
        drawImportView();
      });
      container.querySelector("#impStatus")?.addEventListener("change", (e) => {
        iv.status = e.target.value;
        drawImportView();
      });
      container.querySelector("#impDateQuality")?.addEventListener("change", (e) => {
        iv.dateQuality = e.target.value;
        drawImportView();
      });
      container.querySelector("#impExtFilter")?.addEventListener("change", (e) => {
        iv.extFilter = e.target.value;
        drawImportView();
      });
      container.querySelector("#impSort")?.addEventListener("change", (e) => {
        iv.sortBy = e.target.value;
        drawImportView();
      });
      container.querySelector("#btnRefreshImportStats")?.addEventListener("click", () => triggerScanRequest("curation"));
      container.querySelector("#btnCheckTemplatePool")?.addEventListener("click", async () => {
        iv.templatePoolLoading = true;
        drawImportView();
        try {
          iv.templatePool = await catalog.getTemplatePoolStatus();
        } catch (err) {
          iv.templatePool = { found: false, availableCount: 0, totalSlots: 0 };
          const msg = container.querySelector("#importActionMsg");
          if (msg) msg.textContent = `Template pool check failed: ${err.message}`;
        } finally {
          iv.templatePoolLoading = false;
          drawImportView();
        }
      });
      container.querySelector("#btnOpenAppsScriptModal")?.addEventListener("click", () => {
        const scriptHref = "https://github.com/kreier/photo-gc/blob/main/scripts/google_apps_script_templates.js";
        openDrawer(
          "Google Apps Script — Create 100 Template Folders",
          `<div class="panel" style="margin:0;">
             <p class="muted" style="font-size:0.84rem;margin-bottom:0.65rem;">
               Run this script as the Google Drive owner to create <strong>100</strong> user-owned slots (<code>library/_template/event-001</code> … <code>event-100</code>), each with a <code>README.md</code>. Re-run anytime to add 100 more (<code>event-101</code> … <code>event-200</code>).
             </p>
             <ol style="font-size:0.84rem;padding-left:1.25rem;display:flex;flex-direction:column;gap:0.35rem;margin-bottom:0.75rem;">
               <li>Open <a href="https://script.google.com" target="_blank" rel="noopener">script.google.com</a> → <strong>New project</strong>.</li>
               <li>Copy <a href="${scriptHref}" target="_blank" rel="noopener"><code>scripts/google_apps_script_templates.js</code></a> into <code>Code.gs</code> and save.</li>
               <li>Select <code>createTemplateBatch</code> and click <strong>Run</strong> (takes ~1 min).</li>
               <li>Back here, click <strong>Check Pool</strong> and enable <strong>Drive Edit Mode</strong> in the <strong>Events</strong> tab.</li>
             </ol>
             <div class="chip-row">
               <button type="button" class="icon-btn" id="btnFetchCopyGas">Copy Script to Clipboard</button>
               <a href="${scriptHref}" target="_blank" rel="noopener" class="btn secondary icon-btn">Open in GitHub ↗</a>
             </div>
             <div id="gasCopyMsg" class="muted" style="font-size:0.78rem;margin-top:0.45rem;"></div>
           </div>`
        );
        document.getElementById("btnFetchCopyGas")?.addEventListener("click", async () => {
          const msg = document.getElementById("gasCopyMsg");
          try {
            const resp = await fetch(
              "https://raw.githubusercontent.com/kreier/photo-gc/main/scripts/google_apps_script_templates.js"
            );
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const text = await resp.text();
            await navigator.clipboard.writeText(text);
            if (msg) msg.textContent = "Copied Apps Script to clipboard!";
          } catch (err) {
            if (msg) msg.textContent = `Could not auto-fetch from GitHub (${err.message}). Open scripts/google_apps_script_templates.js locally or on GitHub.`;
          }
        });
      });
      container.querySelectorAll("[data-copy-import-name]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const inp = container.querySelector(`[data-pile-target="${btn.dataset.copyImportName}"]`);
          const val = inp ? inp.value.trim() : "";
          if (!val) return;
          const yr = val.slice(0, 4);
          const fullPath = /^\d{4}$/.test(yr) ? `library/${yr}/${val}` : val;
          try {
            await navigator.clipboard.writeText(fullPath);
            const msg = container.querySelector("#importActionMsg");
            if (msg) msg.textContent = `Copied: ${fullPath}`;
          } catch (_e) {}
        });
      });
      container.querySelector("#impFileCreateToggle")?.addEventListener("change", async (e) => {
        const nextEnabled = Boolean(e.target.checked);
        if (nextEnabled) {
          const ok = window.confirm(
            "Activate File Creation Mode?\n\n" +
              "• Persisted server-side in syncState/file_create.enabled.\n" +
              "• Marks saved Import Plans ready for creating library/YYYY/... folders, README.md files, and copying/moving photos.\n" +
              "• Execution requires the Drive owner (kreier.sync@gmail.com OAuth2 or Apps Script) — the Service Account still has 0 GB personal Drive quota."
          );
          if (!ok) {
            e.target.checked = false;
            return;
          }
        }
        try {
          iv.fileCreateConfig = await catalog.setFileCreateMode(nextEnabled, auth.currentUser?.email || null);
          drawImportView();
        } catch (err) {
          e.target.checked = !nextEnabled;
          const msg = container.querySelector("#importActionMsg");
          if (msg) msg.textContent = `Could not toggle File Creation Mode: ${err.message}`;
        }
      });
      container.querySelector("#btnOpenImportStudio")?.addEventListener("click", () => {
        if (piles.length) {
          openImportPileStudio(allModeActive ? "" : activeSrc.source, piles.slice(), 0, {
            onImported: () => drawImportView(),
          });
        }
      });
      container.querySelectorAll("[data-compare-collision]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const rowIdx = Number(btn.dataset.compareCollision || 0);
          const pile = piles[rowIdx];
          if (!pile) return;
          const dayHits = findSameDayLibraryEvents(pile.key, libEventsForCollisions);
          openImportCollisionModal({
            sourceName: allModeActive ? (pile.source || "") : activeSrc.source,
            pile,
            existingEvents: dayHits,
            onResolved: () => drawImportView(),
          });
        });
      });
      container.querySelectorAll("[data-open-import-folder]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const rowIdx = Number(btn.closest("tr")?.dataset?.pileIdx || 0);
          openImportPileStudio(allModeActive ? (piles[rowIdx]?.source || "") : activeSrc.source, piles.slice(), rowIdx, {
            onImported: () => drawImportView(),
          });
        });
      });
    };

    drawImportView();
  }

  async function renderBurstsInto(container) {
    container.innerHTML = `<p class="muted">Loading burst proposals &amp; active stacks…</p>`;
    const [proposals, stacks] = await Promise.all([
      catalog.fetchProposals({ status: "pending", limitCount: 30 }).catch(() => []),
      catalog.fetchStacks(30).catch(() => []),
    ]);

    const propCards = [];
    for (const p of proposals) {
      const files = await catalog.fetchFilesByIds((p.memberFileIds || []).slice(0, 12));
      const thumbsHtml = files
        .map((f) => {
          const fid = f.driveFileId || f.id;
          const isRec = (f.photoId || fid) === p.recommendedPrimaryPhotoId;
          const tHtml =
            f.thumbStatus === "ready" && f.thumbPath
              ? `<span data-thumb-path="${esc(f.thumbPath)}">${esc(f.name)}</span>`
              : `<span>${esc(f.ext || "img")}</span>`;
          return `
            <div class="dup-copy-card ${isRec ? "is-kept" : ""}" style="width:152px;">
              <div class="dup-thumb-box" style="width:134px;height:100px;" data-dup-file="${esc(fid)}">${tHtml}</div>
              <label style="font-size:0.72rem;display:flex;align-items:center;gap:0.3rem;cursor:pointer;">
                <input type="radio" name="win_${esc(p.id)}" value="${esc(fid)}" ${isRec ? "checked" : ""} />
                ${isRec ? "★ Suggested Pick" : "Pick this shot"}
              </label>
              <div class="mono muted" style="font-size:0.68rem;">${esc(f.name)}</div>
            </div>`;
        })
        .join("");

      propCards.push(`
        <div class="panel" data-prop-card="${esc(p.id)}">
          <div class="item-row">
            <strong>${esc(p.label || "Burst Proposal")}</strong>
            <div class="chip-row">
              <button type="button" class="ok-btn icon-btn" data-accept-prop="${esc(p.id)}">Accept Burst Stack</button>
              <button type="button" class="secondary icon-btn" data-dismiss-prop="${esc(p.id)}">Dismiss (Remember)</button>
            </div>
          </div>
          <div class="muted" style="font-size:0.8rem;margin-top:0.2rem;">${esc(p.reason || "")}</div>
          <div class="dup-compare-row">${thumbsHtml}</div>
        </div>`);
    }

    const stackRows = stacks
      .map(
        (s) => `
        <div class="item-card">
          <div class="item-row">
            <strong>⧉ ${esc(s.label || s.stackId)}</strong>
            <div class="chip-row">
              <span class="badge info">${(s.memberFileIds || []).length} shots</span>
              <button type="button" class="secondary icon-btn" data-open-stack="${esc(s.stackId || s.id)}">Compare &amp; Pick Winner</button>
              <button type="button" class="secondary icon-btn" data-dissolve-stack="${esc(s.stackId || s.id)}">Ungroup</button>
            </div>
          </div>
          <div class="muted" style="font-size:0.76rem;">${esc(s.cameraModel || "")} · Primary file: <span class="mono">${esc(s.primaryFileId || s.primaryPhotoId || "—")}</span></div>
        </div>`
      )
      .join("");

    container.innerHTML = `
      <div class="toolbar" style="justify-content:space-between;">
        <span class="muted" style="font-size:0.82rem;">All frames of a Burst Stack stay preserved in your canonical archive; only the ★ Pick frame exports to iCloud &amp; Google Photos.</span>
        <button type="button" class="icon-btn" id="btnBurstAnalyze">Detect Rapid Bursts</button>
      </div>
      <div class="section-heading">Pending Burst Proposals (${proposals.length})</div>
      ${propCards.join("") || `<div class="panel muted">No pending burst proposals. Click <strong>Detect Rapid Bursts</strong> or multi-select photos in Library → <strong>Group Burst</strong>.</div>`}
      <div class="section-heading" style="margin-top:1rem;">Active Burst &amp; Series Stacks (${stacks.length})</div>
      <div class="list-stack">${stackRows || `<div class="panel muted">No active stacks yet.</div>`}</div>`;

    hydrateThumbPlaceholders(container);
    document.getElementById("btnBurstAnalyze")?.addEventListener("click", () => triggerScanRequest("curation"));
    container.querySelectorAll("[data-dup-file]").forEach((el) => {
      el.addEventListener("click", () => showFileDetail(el.dataset.dupFile));
    });

    container.querySelectorAll("[data-accept-prop]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.dataset.acceptProp;
        const prop = proposals.find((x) => x.id === pid);
        if (!prop) return;
        const card = container.querySelector(`[data-prop-card="${CSS.escape(pid)}"]`);
        const chosenRadio = card?.querySelector(`input[name="win_${CSS.escape(pid)}"]:checked`);
        const files = await catalog.fetchFilesByIds(prop.memberFileIds || []);
        await catalog.createBurstStack({
          fileItems: files,
          primaryFileId: chosenRadio?.value || "",
          type: "burst",
          label: prop.label,
          proposalId: prop.id,
        });
        showScanNotice(`<span>Accepted burst stack <strong>${esc(prop.label)}</strong>.</span>`, "ok");
        renderBurstsInto(container);
      });
    });

    container.querySelectorAll("[data-dismiss-prop]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await catalog.dismissProposal(btn.dataset.dismissProp);
        showScanNotice(`<span>Dismissed proposal (dedupeKey remembered — won't suggest again).</span>`, "ok");
        renderBurstsInto(container);
      });
    });

    container.querySelectorAll("[data-open-stack]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const members = await catalog.fetchStackMembers(btn.dataset.openStack);
        if (members.length) {
          const primary = members.find((m) => m.isStackPrimary || m.pickStatus === "pick") || members[0];
          lightbox.open(members, primary.driveFileId || primary.id);
        }
      });
    });

    container.querySelectorAll("[data-dissolve-stack]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await catalog.dissolveStack(btn.dataset.dissolveStack);
        showScanNotice(`<span>Ungrouped stack (all photos kept intact).</span>`, "ok");
        renderBurstsInto(container);
      });
    });
  }

  async function renderQuarantineInto(container) {
    container.innerHTML = `<p class="muted">Loading quarantine inventory…</p>`;
    const [qItemsRes, qFilesRes] = await Promise.all([
      catalog.fetchQuarantineItems({ state: "quarantined", pageSize: 50 }).catch(() => ({ items: [] })),
      catalog.fetchFiles({ state: "quarantined", pageSize: 50 }).catch(() => ({ items: [] })),
    ]);

    const byFileId = new Map();
    for (const qi of qItemsRes.items) {
      byFileId.set(qi.driveFileId, qi);
    }
    for (const qf of qFilesRes.items) {
      const fid = qf.driveFileId || qf.id;
      if (!byFileId.has(fid)) {
        byFileId.set(fid, {
          quarantineItemId: null,
          driveFileId: fid,
          originalRelPath: qf.relPath,
          originalName: qf.name,
          quarantineRelPath: qf.relPath,
          sha256: qf.sha256,
          thumbPath: qf.thumbPath,
          sizeBytes: qf.sizeBytes,
          quarantinedAt: qf.lastSeenAt,
          state: "quarantined",
        });
      }
    }

    const items = Array.from(byFileId.values());
    const reasonOpts = DELETE_REASONS.map(
      (r) => `<option value="${esc(r.code)}">${esc(r.label)}</option>`
    ).join("");

    const cards = items
      .map((q) => {
        const thumbHtml = q.thumbPath
          ? `<span class="thumb-placeholder" data-thumb-path="${esc(q.thumbPath)}" data-thumb-cls="thumb-mini">…</span>`
          : `<span class="thumb-placeholder">QUAR</span>`;
        return `
          <div class="item-card" data-q-card="${esc(q.driveFileId)}">
            <div class="item-row">
              <div class="file-cell">
                ${thumbHtml}
                <div>
                  <button type="button" class="link-btn mono" data-q-file="${esc(q.driveFileId)}">${esc(q.originalRelPath || q.originalName || q.driveFileId)}</button>
                  <div class="muted" style="font-size:0.75rem;">
                    In <code>${esc(q.quarantineRelPath || "_quarantine")}</code> · ${esc(formatBytes(q.sizeBytes))} · SHA-256: <span class="mono">${esc((q.sha256 || "").slice(0, 14))}…</span>
                    ${q.keptRelPath ? ` · Kept duplicate: <code>${esc(q.keptRelPath)}</code>` : ""}
                  </div>
                </div>
              </div>
              ${stateBadge("quarantined")}
            </div>
            <div class="chip-row" style="margin-top:0.35rem;align-items:center;">
              ${
                q.originalParentId
                  ? `<button type="button" class="secondary icon-btn" data-q-restore="${esc(q.driveFileId)}" data-orig-parent="${esc(q.originalParentId)}" data-orig-name="${esc(q.originalName || "")}" data-orig-rel="${esc(q.originalRelPath || "")}" data-q-id="${esc(q.quarantineItemId || "")}" data-sha="${esc(q.sha256 || "")}">Queue Restore</button>`
                  : ""
              }
              <select class="q-reason-sel" style="padding:0.28rem 0.5rem;font-size:0.76rem;">
                ${reasonOpts}
              </select>
              <input type="text" class="q-reason-note" placeholder="Optional deletion note…" style="width:180px;padding:0.28rem 0.5rem;font-size:0.76rem;" />
              <button type="button" class="err-btn icon-btn" data-q-purge="${esc(q.driveFileId)}" data-orig-rel="${esc(q.originalRelPath || "")}" data-orig-name="${esc(q.originalName || "")}" data-q-id="${esc(q.quarantineItemId || "")}" data-sha="${esc(q.sha256 || "")}">Move to _to_purge + Tombstone</button>
            </div>
          </div>`;
      })
      .join("");

    container.innerHTML = `
      <div class="panel">
        <div class="section-heading">Two-Stage Quarantine &amp; _to_purge Workflow (ADR-0008)</div>
        <p class="muted" style="font-size:0.82rem;">
          Quarantined files stay safely isolated outside DS216+II sync. Choosing <strong>Move to _to_purge + Tombstone</strong> queues a verified <code>purge_quarantined</code> operation that records an eternal Firestore tombstone (remembering path, SHA-256, retained thumbnail, timestamp, and reason) and moves the file into <code>_quarantine/_to_purge/</code>.
        </p>
      </div>
      <div class="list-stack">${cards || `<div class="panel muted">Quarantine is empty.</div>`}</div>`;

    hydrateThumbPlaceholders(container);
    container.querySelectorAll("[data-q-file]").forEach((b) => {
      b.addEventListener("click", () => showFileDetail(b.dataset.qFile));
    });
    container.querySelectorAll("[data-q-restore]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        await catalog.queueOperation({
          type: "revert",
          status: "pending",
          driveFileId: btn.dataset.qRestore,
          targetParentId: btn.dataset.origParent,
          targetName: btn.dataset.origName,
          targetRelPath: btn.dataset.origRel,
          quarantineItemId: btn.dataset.qId || null,
          expectedSha256: btn.dataset.sha || null,
          restoreState: "present",
          reason: `Restore quarantined file to ${btn.dataset.origRel}`,
        });
        btn.textContent = "Restore Queued ✓";
        showScanNotice(`<span>Queued restore operation (approve in Review → Operations).</span>`, "ok");
      });
    });
    container.querySelectorAll("[data-q-purge]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const card = btn.closest("[data-q-card]");
        const reasonCode = card?.querySelector(".q-reason-sel")?.value || "exact_duplicate";
        const reasonNote = (card?.querySelector(".q-reason-note")?.value || "").trim();
        btn.disabled = true;
        await catalog.queueOperation({
          type: "purge_quarantined",
          status: "pending",
          driveFileId: btn.dataset.qPurge,
          fromState: "quarantined",
          originalRelPath: btn.dataset.origRel,
          originalName: btn.dataset.origName,
          quarantineItemId: btn.dataset.qId || null,
          expectedSha256: btn.dataset.sha || null,
          reasonCode,
          reasonNote: reasonNote || null,
          reason: reasonNote || `Approved purge (${reasonCode})`,
          requestedBy: auth.currentUser?.email || null,
        });
        btn.textContent = "_to_purge Queued ✓";
        showScanNotice(
          `<span>Queued <strong>purge_quarantined</strong> (_to_purge + tombstone: ${esc(reasonCode)}). Approve in Review → Operations.</span>`,
          "ok"
        );
      });
    });
  }

  async function renderTombstonesInto(container) {
    container.innerHTML = `<p class="muted">Loading eternal tombstone ledger…</p>`;
    const [tombRes, reappearRes] = await Promise.all([
      catalog.fetchTombstones({ pageSize: 50 }).catch(() => ({ items: [] })),
      catalog.fetchFiles({ curationFilter: "previously_deleted", pageSize: 20 }).catch(() => ({ items: [] })),
    ]);

    const reappearBanner = reappearRes.items.length
      ? `<div class="banner err">
           <strong>⚠ Previously-Deleted Reappearance Alert (${reappearRes.items.length}):</strong>
           Active Drive file(s) match a deleted SHA-256 tombstone and are blocked from automatic Curated promotion:
           <div class="chip-row" style="margin-top:0.4rem;">
             ${reappearRes.items
               .map(
                 (f) =>
                   `<button type="button" class="secondary icon-btn mono" data-tomb-file="${esc(f.driveFileId || f.id)}">${esc(f.relPath || f.name)}</button>`
               )
               .join("")}
           </div>
         </div>`
      : "";

    const rows = tombRes.items
      .map((t) => {
        const origins = Array.isArray(t.origins) ? t.origins : [];
        const pathsText = origins.map((o) => `${o.relPath || o.name} (${o.scanRootId || "root"})`).join(" · ") || "—";
        const thumbHtml = t.thumbPath
          ? `<span class="thumb-placeholder" data-thumb-path="${esc(t.thumbPath)}" data-thumb-cls="thumb-mini">…</span>`
          : `<span class="thumb-placeholder">DEL</span>`;
        return `
          <div class="item-card">
            <div class="item-row">
              <div class="file-cell">
                ${thumbHtml}
                <div>
                  <div class="chip-row">
                    <span class="badge err">${esc(t.reasonCode || "deleted")}</span>
                    <span class="mono" style="font-size:0.78rem;">SHA-256: ${esc((t.sha256 || t.id || "").slice(0, 20))}…</span>
                  </div>
                  <div class="mono" style="font-size:0.76rem;margin-top:0.2rem;">Where it was: ${esc(pathsText)}</div>
                  ${t.reasonNote ? `<div class="muted" style="font-size:0.75rem;">Why: ${esc(t.reasonNote)}</div>` : ""}
                </div>
              </div>
              <div style="text-align:right;font-size:0.74rem;" class="muted">
                <div>Deleted ${esc(formatTimestamp(t.deletedAt))}</div>
                <div>${esc(formatBytes(t.sizeBytes))} · ${esc(t.deletedBy || "")}</div>
              </div>
            </div>
          </div>`;
      })
      .join("");

    container.innerHTML = `
      ${reappearBanner}
      <div class="panel">
        <div class="section-heading">Eternal Deletion Tombstone Ledger (ADR-0008)</div>
        <p class="muted" style="font-size:0.82rem;">
          Even after files in <code>_quarantine/_to_purge/</code> are permanently deleted from Google Drive, their SHA-256 fingerprint, retained WebP thumbnail, original folder location, deletion date, and reason remain remembered here forever so future scans recognize them immediately.
        </p>
      </div>
      <div class="list-stack">${rows || `<div class="panel muted">No tombstones recorded yet.</div>`}</div>`;

    hydrateThumbPlaceholders(container);
    container.querySelectorAll("[data-tomb-file]").forEach((b) => {
      b.addEventListener("click", () => showFileDetail(b.dataset.tombFile));
    });
  }

  async function renderFindingsInto(container) {
    container.innerHTML = `<p class="muted">Loading findings…</p>`;
    const res = await catalog.fetchFindings({ state: state.findings.filterState, pageSize: 50 });
    if (!res.items.length) {
      container.innerHTML = `<div class="panel muted">No unclassified findings recorded.</div>`;
      return;
    }
    container.innerHTML = `<div class="list-stack">${res.items
      .map(
        (f) => `
        <div class="item-card">
          <div class="item-row">
            <strong class="mono">${esc(f.relPath || f.name)}</strong>
            <div class="chip-row">${stateBadge(f.state)} <span class="badge warn">${esc(f.classification)}</span></div>
          </div>
          <div class="muted" style="font-size:0.78rem;">${esc(f.mimeType)} &middot; ${esc(formatBytes(f.sizeBytes))}</div>
        </div>`
      )
      .join("")}</div>`;
  }

  async function renderOperationsInto(container) {
    container.innerHTML = `<p class="muted">Loading operations queue…</p>`;
    const res = await catalog.fetchOperations({
      status: state.operations.filterStatus,
      pageSize: 50,
    });
    state.operations.items = res.items;

    const pendingOnPage = res.items.filter((o) => o.status === "pending");
    const statuses = ["all", "pending", "approved", "completed", "failed", "cancelled"];
    const opts = statuses
      .map(
        (s) =>
          `<option value="${esc(s)}" ${state.operations.filterStatus === s ? "selected" : ""}>${s === "all" ? "All statuses" : s}</option>`
      )
      .join("");

    const cards = state.operations.items
      .map((op) => {
        const actions = [];
        const canCheck = op.status === "pending";
        const isChecked = state.review.checkedOpIds.has(op.id);
        if (op.status === "pending") {
          actions.push(
            `<button class="ok-btn icon-btn" data-op-approve="${esc(op.id)}">Approve</button>`
          );
          if (op.type === "quarantine" && op.keptDriveFileId) {
            actions.push(
              `<button class="secondary icon-btn" data-op-swap="${esc(op.id)}" title="Swap which duplicate copy is kept vs. quarantined">⇄ Swap Kept/Quarantine</button>`
            );
          }
          actions.push(
            `<button class="secondary icon-btn" data-op-cancel="${esc(op.id)}">Cancel</button>`
          );
        } else if (op.status === "approved") {
          actions.push(
            `<button class="secondary icon-btn" data-op-cancel="${esc(op.id)}">Cancel</button>`
          );
        } else if (
          op.status === "completed" &&
          op.type !== "purge_quarantined" &&
          op.type !== "mark_deleted" &&
          (op.previousParentId || op.previousName)
        ) {
          actions.push(
            `<button class="warn-btn icon-btn" data-op-revert="${esc(op.id)}">Queue Revert</button>`
          );
        }
        return `
          <div class="item-card">
            <div class="item-row">
              <div class="chip-row" style="align-items:center;">
                ${canCheck ? `<input type="checkbox" data-op-check="${esc(op.id)}" ${isChecked ? "checked" : ""} />` : ""}
                <span class="badge info">${esc(op.type)}</span>
                ${stateBadge(op.status)}
                ${op.reasonCode ? `<span class="badge err">${esc(op.reasonCode)}</span>` : ""}
                ${op.verified ? `<span class="badge ok">SHA-256 verified</span>` : ""}
              </div>
              <span class="muted" style="font-size:0.75rem;">${esc(formatTimestamp(op.createdAt))}</span>
            </div>
            <div class="mono" style="font-size:0.8rem;">
              <button class="link-btn mono" data-op-file="${esc(op.driveFileId)}">${esc(op.fromRelPath || op.driveFileId)}</button>
              ${op.targetRelPath ? ` &rarr; ${esc(op.targetRelPath)}` : op.type === "purge_quarantined" ? ` &rarr; _quarantine/_to_purge/ (+ tombstone)` : op.type === "quarantine" ? ` &rarr; _quarantine/` : ""}
            </div>
            ${op.keptRelPath ? `<div class="muted" style="font-size:0.75rem;">Keeping copy: <code class="mono">${esc(op.keptRelPath)}</code></div>` : ""}
            ${op.reason ? `<div class="muted" style="font-size:0.75rem;">${esc(op.reason)}</div>` : ""}
            ${op.error ? `<div class="muted" style="color:var(--err);font-size:0.78rem;">${esc(op.error)}</div>` : ""}
            ${actions.length ? `<div class="chip-row" style="margin-top:0.2rem;">${actions.join("")}</div>` : ""}
          </div>`;
      })
      .join("");

    container.innerHTML = `
      <div class="panel">
        <div class="section-heading">Approval-Gated Operations Worker (ADR-0008)</div>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.5rem;">
          Approved operations execute via <code>kreier.sync@gmail.com</code> OAuth2 with pre- and post-flight SHA-256 verification. Direct delete is disabled; <code>purge_quarantined</code> commits <code>tombstones/{sha256}</code> first and moves files into <code>_quarantine/_to_purge/</code>.
        </p>
        <pre class="json-box">PYTHONPATH=src .venv/bin/python -m photo_gc apply-ops --root-folder-id &lt;FOLDER_ID&gt; --execute</pre>
      </div>
      <div class="toolbar" style="justify-content:space-between;">
        <div class="chip-row" style="align-items:center;">
          <select id="opStatusFilter">${opts}</select>
          <span class="muted" style="font-size:0.8rem;">${state.operations.items.length} operation(s)</span>
        </div>
        ${
          pendingOnPage.length
            ? `<div class="chip-row">
                 <button type="button" class="secondary icon-btn" id="btnOpSelectPending">Select Pending (${pendingOnPage.length})</button>
                 ${
                   state.review.checkedOpIds.size
                     ? `<button type="button" class="ok-btn icon-btn" id="btnOpBulkApprove">Approve Selected (${state.review.checkedOpIds.size})</button>
                        <button type="button" class="secondary icon-btn" id="btnOpBulkCancel">Cancel Selected</button>`
                     : ""
                 }
               </div>`
            : ""
        }
      </div>
      <div class="list-stack">${cards || `<div class="panel muted">No operations queued yet.</div>`}</div>`;

    document.getElementById("opStatusFilter")?.addEventListener("change", (e) => {
      state.operations.filterStatus = e.target.value;
      state.review.checkedOpIds.clear();
      renderOperationsInto(container);
    });
    container.querySelectorAll("[data-op-check]").forEach((chk) => {
      chk.addEventListener("change", (e) => {
        if (e.target.checked) state.review.checkedOpIds.add(chk.dataset.opCheck);
        else state.review.checkedOpIds.delete(chk.dataset.opCheck);
        renderOperationsInto(container);
      });
    });
    document.getElementById("btnOpSelectPending")?.addEventListener("click", () => {
      for (const o of pendingOnPage) state.review.checkedOpIds.add(o.id);
      renderOperationsInto(container);
    });
    document.getElementById("btnOpBulkApprove")?.addEventListener("click", async () => {
      const ids = Array.from(state.review.checkedOpIds);
      await catalog.bulkUpdateOperationStatus(ids, "approved", auth.currentUser?.email || null);
      state.review.checkedOpIds.clear();
      showScanNotice(`<span>Approved ${ids.length} operation(s).</span>`, "ok");
      renderOperationsInto(container);
    });
    document.getElementById("btnOpBulkCancel")?.addEventListener("click", async () => {
      const ids = Array.from(state.review.checkedOpIds);
      await catalog.bulkUpdateOperationStatus(ids, "cancelled");
      state.review.checkedOpIds.clear();
      renderOperationsInto(container);
    });
    container.querySelectorAll("[data-op-file]").forEach((b) => {
      b.addEventListener("click", () => showFileDetail(b.dataset.opFile));
    });
    container.querySelectorAll("[data-op-approve]").forEach((b) => {
      b.addEventListener("click", async () => {
        await catalog.updateOperationStatus(b.dataset.opApprove, "approved", {
          approvedBy: auth.currentUser?.email || null,
        });
        await renderOperationsInto(container);
      });
    });
    container.querySelectorAll("[data-op-swap]").forEach((b) => {
      b.addEventListener("click", async () => {
        const orig = state.operations.items.find((x) => x.id === b.dataset.opSwap);
        if (!orig) return;
        await catalog.swapDuplicateOperation(orig);
        showScanNotice(`<span>Swapped kept and quarantine-candidate duplicate paths.</span>`, "ok");
        await renderOperationsInto(container);
      });
    });
    container.querySelectorAll("[data-op-cancel]").forEach((b) => {
      b.addEventListener("click", async () => {
        await catalog.updateOperationStatus(b.dataset.opCancel, "cancelled");
        await renderOperationsInto(container);
      });
    });
    container.querySelectorAll("[data-op-revert]").forEach((b) => {
      b.addEventListener("click", async () => {
        const orig = state.operations.items.find((x) => x.id === b.dataset.opRevert);
        if (!orig) return;
        await catalog.queueOperation({
          type: "revert",
          status: "pending",
          driveFileId: orig.driveFileId,
          fromParentId: orig.resultParentId || "",
          fromRelPath: orig.targetRelPath || orig.fromRelPath || "",
          fromName: orig.resultName || orig.fromName || "",
          targetParentId: orig.previousParentId || "",
          targetName: orig.previousName || "",
          targetRelPath: orig.fromRelPath || "",
          expectedSha256: orig.verifiedSha256 || orig.expectedSha256 || null,
          restoreState: "present",
          reason: `Revert of op ${orig.id}`,
        });
        await renderOperationsInto(container);
      });
    });
  }

  async function renderReview() {
    if (state.reviewSubTab === "import") {
      state.reviewSubTab = "duplicates";
      await switchTab("import", { replaceHistory: true });
      return;
    }
    viewContent.innerHTML = reviewSubtabsHtml();
    viewContent.querySelectorAll("[data-review-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.reviewSubTab = btn.dataset.reviewTab;
        syncHistoryState();
        renderReview();
      });
    });
    const body = document.getElementById("reviewBody");
    if (state.reviewSubTab === "bursts") await renderBurstsInto(body);
    else if (state.reviewSubTab === "quarantine") await renderQuarantineInto(body);
    else if (state.reviewSubTab === "tombstones") await renderTombstonesInto(body);
    else if (state.reviewSubTab === "findings") await renderFindingsInto(body);
    else if (state.reviewSubTab === "operations") await renderOperationsInto(body);
    else await renderDuplicatesInto(body);
  }

  async function renderTransferLogsInto(container) {
    container.innerHTML = `<p class="muted">Loading transfer logs…</p>`;
    const logs = await catalog.fetchTransferLogs(80).catch(() => []);
    state.importView.transferLogs = logs;

    const totalFailedTransfers = logs.filter((l) => l.status === "failed" || l.status === "partial").length;
    const totalMovedAll = logs.reduce((s, l) => s + Number(l.movedCount || 0), 0);
    const totalFailedFiles = logs.reduce((s, l) => s + Number(l.failedCount || 0), 0);

    const drawLogs = () => {
      const rows = (state.importView.transferLogs || [])
        .map((log) => {
          const id = String(log.transferId || log.id);
          const expanded = state.importView.expandedLogIds.has(id);
          const movedList = Array.isArray(log.movedFiles) ? log.movedFiles : [];
          const failedList = Array.isArray(log.failedFiles) ? log.failedFiles : [];
          const detailHtml = expanded
            ? `<div style="margin-top:0.55rem;padding-top:0.55rem;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:0.55rem;">
                 ${
                   failedList.length
                     ? `<div>
                          <div style="font-size:0.78rem;font-weight:600;color:var(--err);margin-bottom:0.25rem;">Failed files (${failedList.length})</div>
                          <div class="table-wrap" style="max-height:220px;overflow:auto;">
                            <table>
                              <thead><tr><th>File</th><th>Drive ID</th><th>Error</th></tr></thead>
                              <tbody>${failedList
                                .slice(0, 200)
                                .map((f) => `<tr><td class="mono">${esc(f.name || f.driveFileId)}</td><td class="mono muted" style="font-size:0.7rem;">${esc(f.driveFileId)}</td><td style="font-size:0.76rem;color:var(--err);">${esc(f.error || "Unknown error")}</td></tr>`)
                                .join("")}</tbody>
                            </table>
                          </div>
                        </div>`
                     : ""
                 }
                 ${
                   movedList.length
                     ? `<div>
                          <div style="font-size:0.78rem;font-weight:600;margin-bottom:0.25rem;">Moved files (${movedList.length})</div>
                          <div class="mono muted" style="font-size:0.72rem;max-height:140px;overflow:auto;">${movedList.slice(0, 120).map((f) => esc(f.name || f.driveFileId)).join(" · ")}</div>
                        </div>`
                     : ""
                 }
               </div>`
            : "";

          return `<div class="item-card" data-log-card="${esc(id)}">
            <div class="item-row" style="flex-wrap:wrap;gap:0.4rem;">
              <div class="chip-row" style="align-items:center;flex-wrap:wrap;">
                ${stateBadge(log.status)}
                <strong class="mono" style="font-size:0.82rem;">${esc(log.eventRelPath || log.eventFolderId || id)}</strong>
                ${log.usedTemplateName ? `<span class="badge info">${esc(log.usedTemplateName)}</span>` : ""}
                <span class="badge muted">${Number(log.movedCount || 0)} moved</span>
                ${Number(log.failedCount || 0) > 0 ? `<span class="badge err">${Number(log.failedCount || 0)} failed</span>` : ""}
              </div>
              <span class="muted" style="font-size:0.74rem;">${esc(formatTimestamp(log.updatedAt || log.startedAt))}</span>
            </div>
            ${log.lastError ? `<div style="font-size:0.76rem;color:var(--err);margin-top:0.25rem;">${esc(log.lastError)}</div>` : ""}
            <div class="chip-row" style="margin-top:0.4rem;flex-wrap:wrap;">
              <button type="button" class="secondary icon-btn" data-log-toggle="${esc(id)}">${expanded ? "Hide Details" : "Details"}</button>
              <button type="button" class="secondary icon-btn" data-log-json="${esc(id)}">JSON Log</button>
              <button type="button" class="secondary icon-btn" data-log-csv="${esc(id)}">CSV Log</button>
              ${
                failedList.length > 0 && log.eventFolderId
                  ? `<button type="button" class="warn-btn icon-btn" data-log-retry="${esc(id)}">Retry Failed (${failedList.length})</button>`
                  : ""
              }
            </div>
            <div class="hidden" data-log-prog="${esc(id)}" style="margin-top:0.4rem;">
              <div class="progress-track" style="height:7px;"><div class="progress-fill" data-log-bar="${esc(id)}" style="width:0%;"></div></div>
              <div class="mono muted" data-log-msg="${esc(id)}" style="font-size:0.72rem;margin-top:0.15rem;"></div>
            </div>
            ${detailHtml}
          </div>`;
        })
        .join("");

      container.innerHTML = `
        <div class="panel" style="margin-bottom:0.75rem;">
          <div class="item-row" style="flex-wrap:wrap;gap:0.5rem;">
            <div>
              <div class="section-heading" style="margin-bottom:0.2rem;">Persistent Transfer &amp; Import Log (ADR-0011)</div>
              <div class="muted" style="font-size:0.8rem;">
                ${logs.length} transfer record(s) · <strong>${totalMovedAll.toLocaleString()}</strong> moved ·
                <strong>${totalFailedFiles.toLocaleString()}</strong> failed (${totalFailedTransfers} needing retry).
                If moves fail with permission errors, grant <strong>Editor</strong> access to <code>indexer@photo-gc.iam.gserviceaccount.com</code> on <code>raw/</code> (or <code>raw/iCloud</code>, <code>raw/sCloud</code>, <code>raw/S24</code>), then click <strong>Retry Failed</strong>.
              </div>
            </div>
            <div class="chip-row">
              <button type="button" class="icon-btn" id="btnReconcileImports" title="Scan template-imported event folders (event-001..event-010) and populate their waiting raw/ files into the Transfer Log for 1-click Retry">Reconcile Empty Imports</button>
              <button type="button" class="secondary icon-btn" id="btnRefreshTransferLogs">Refresh</button>
            </div>
          </div>
          <div id="transferLogActionMsg" class="muted" style="font-size:0.78rem;margin-top:0.35rem;"></div>
        </div>
        <div class="list-stack">${rows || `<div class="panel muted">No transfer logs yet. Click <strong>Reconcile Empty Imports</strong> to check previously created template folders (e.g. <code>event-001</code>…<code>event-010</code>).</div>`}</div>`;

      const logById = new Map((state.importView.transferLogs || []).map((l) => [String(l.transferId || l.id), l]));
      container.querySelector("#btnRefreshTransferLogs")?.addEventListener("click", () => renderTransferLogsInto(container));
      container.querySelector("#btnReconcileImports")?.addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        const msg = document.getElementById("transferLogActionMsg");
        btn.disabled = true;
        if (msg) msg.textContent = "Inspecting template-imported folders on Drive & waiting raw/ files…";
        try {
          const res = await catalog.reconcileEmptyTemplateImports();
          if (msg) msg.textContent = `Reconciled ${res.checked || 0} template import(s). Reloading logs…`;
          await renderTransferLogsInto(container);
        } catch (err) {
          if (msg) msg.textContent = `Reconcile failed: ${err.message}`;
          btn.disabled = false;
        }
      });
      container.querySelectorAll("[data-log-toggle]").forEach((b) => {
        b.addEventListener("click", () => {
          const id = b.dataset.logToggle;
          if (state.importView.expandedLogIds.has(id)) state.importView.expandedLogIds.delete(id);
          else state.importView.expandedLogIds.add(id);
          drawLogs();
        });
      });
      container.querySelectorAll("[data-log-json]").forEach((b) => {
        b.addEventListener("click", () => {
          const l = logById.get(b.dataset.logJson);
          if (l) downloadJsonFile(`${l.transferId || "transfer"}.json`, l);
        });
      });
      container.querySelectorAll("[data-log-csv]").forEach((b) => {
        b.addEventListener("click", () => {
          const l = logById.get(b.dataset.logCsv);
          if (l) downloadTextFile(`${l.transferId || "transfer"}.csv`, transferLogToCsv(l), "text/csv;charset=utf-8");
        });
      });
      container.querySelectorAll("[data-log-retry]").forEach((b) => {
        b.addEventListener("click", async () => {
          const id = b.dataset.logRetry;
          const log = logById.get(id);
          if (!log || !log.eventFolderId) return;
          const ids = (log.failedFiles || []).map((f) => String(f.driveFileId || "")).filter(Boolean);
          if (!ids.length) return;
          if (!state.eventCuration.driveEditConfig?.enabled) {
            showScanNotice(`<span>Turn ON <strong>Drive Edit Mode</strong> in the Events tab first.</span>`, "warn");
            return;
          }
          const ok = window.confirm(`Retry moving ${ids.length} failed file(s) into ${log.eventRelPath}?`);
          if (!ok) return;
          b.disabled = true;
          const pWrap = container.querySelector(`[data-log-prog="${CSS.escape(id)}"]`);
          const pBar = container.querySelector(`[data-log-bar="${CSS.escape(id)}"]`);
          const pMsg = container.querySelector(`[data-log-msg="${CSS.escape(id)}"]`);
          if (pWrap) pWrap.classList.remove("hidden");

          const retryId = `retry_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          let moved = 0;
          let failed = 0;
          const stillFailed = [];
          const CHUNK = 30;
          try {
            await catalog.createOrUpdateTransferLog(retryId, {
              type: "retry_import",
              status: "in_progress",
              parentTransferId: id,
              eventFolderId: log.eventFolderId,
              eventRelPath: log.eventRelPath,
              source: log.source || "all",
              dateKey: log.dateKey || "",
              requestedCount: ids.length,
              movedCount: 0,
              failedCount: 0,
              movedFiles: [],
              failedFiles: [],
              actor: auth.currentUser?.email || null,
              startedAt: new Date().toISOString(),
            });
            for (let i = 0; i < ids.length; i += CHUNK) {
              const slice = ids.slice(i, i + CHUNK);
              if (pBar) pBar.style.width = `${Math.max(4, Math.round((i / ids.length) * 100))}%`;
              if (pMsg) pMsg.textContent = `Retrying ${i + 1}–${Math.min(i + slice.length, ids.length)} / ${ids.length} (${moved} moved, ${failed} failed)…`;
              const res = await catalog.moveFilesToEventFolder({
                eventFolderId: log.eventFolderId,
                eventRelPath: log.eventRelPath,
                driveFileIds: slice,
                transferId: retryId,
              });
              moved += Number(res.movedCount || 0);
              failed += Number(res.failedCount || 0);
              if (Array.isArray(res.failedFiles)) stillFailed.push(...res.failedFiles);
            }
            const nextStatus = failed && !moved ? "failed" : failed ? "partial" : "completed";
            await catalog.createOrUpdateTransferLog(retryId, {
              status: nextStatus,
              lastError: stillFailed[0]?.error || null,
            });
            await catalog.createOrUpdateTransferLog(id, {
              status: nextStatus,
              movedCount: Number(log.movedCount || 0) + moved,
              failedCount: failed,
              failedFiles: stillFailed.slice(0, 500),
              lastError: stillFailed[0]?.error || null,
            });
            if (pBar) pBar.style.width = "100%";
            if (pMsg) pMsg.textContent = `Retry finished: ${moved} moved, ${failed} still failed.`;
            state.folders = [];
            setTimeout(() => renderTransferLogsInto(container), 700);
          } catch (err) {
            if (pMsg) pMsg.textContent = `Retry error: ${err.message}`;
            b.disabled = false;
          }
        });
      });
    };

    drawLogs();
  }

  async function renderImportTab() {
    const sub = state.importView.subTab || "piles";
    viewContent.innerHTML = `
      <div class="subtabs" role="tablist" aria-label="Import sections">
        <button class="subtab-btn ${sub === "piles" ? "active" : ""}" type="button" data-import-subtab="piles">Import Piles</button>
        <button class="subtab-btn ${sub === "logs" ? "active" : ""}" type="button" data-import-subtab="logs">Transfer Log</button>
      </div>
      <div id="importTabBody"></div>`;
    viewContent.querySelectorAll("[data-import-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.importView.subTab = btn.dataset.importSubtab;
        renderImportTab();
      });
    });
    const body = document.getElementById("importTabBody");
    if (sub === "logs") await renderTransferLogsInto(body);
    else await renderImportHelperInto(body);
  }

  // --- Tab 4: Exports (ADR-0009 Selective Cloud Export Subset & Burst Collapsing) ---

  async function renderExports() {
    viewContent.innerHTML = `<p class="muted">Evaluating export profile…</p>`;
    const ev = state.exportsView;
    const sample = await catalog.fetchSampleForExport({
      includeStaging: !ev.requireCanonical,
      maxDocs: 600,
    });
    ev.loadedSample = sample;

    const result = evaluateExportSubset(sample.files, {
      stacksById: sample.stacksById,
      profileId: ev.profileId,
      target: ev.profileId,
      requireCanonical: ev.requireCanonical,
      minRating: ev.minRating,
      includeTags: parseTagList(ev.includeTagsRaw),
      collapseStacks: ev.collapseStacks,
    });
    const s = result.summary;

    const previewTiles = result.items
      .slice(0, 24)
      .map((it) => {
        const thumbInner =
          it.thumbStatus === "ready" && it.thumbPath
            ? `<span class="photo-tile-fallback" data-thumb-path="${esc(it.thumbPath)}">${esc(it.ext)}</span>`
            : `<span class="photo-tile-fallback">${esc(it.ext || "img")}</span>`;
        return `
          <article class="photo-tile">
            <div class="photo-tile-media" data-exp-file="${esc(it.selectedDriveFileId)}">
              ${thumbInner}
              <div class="tile-overlay-top">
                <span class="tile-pill pick">✓ Export</span>
                <span class="tile-pill">${esc((it.ext || "").toUpperCase())}</span>
              </div>
              <div class="tile-overlay-bottom">
                <span>${it.rating > 0 ? `<span class="tile-pill" style="color:#fbbf24;">${"★".repeat(it.rating)}</span>` : ""}</span>
                ${it.stackId ? `<span class="tile-pill stack">★ Burst Winner</span>` : ""}
              </div>
            </div>
            <div class="photo-tile-body">
              <strong class="truncate" title="${esc(it.relPath)}">${esc(it.name)}</strong>
              <div class="muted" style="font-size:0.72rem;">${esc((it.takenAt || "").slice(0, 10) || "Undated")} · ${esc(formatBytes(it.sizeBytes))}</div>
            </div>
          </article>`;
      })
      .join("");

    viewContent.innerHTML = `
      <div class="panel">
        <div class="item-row" style="margin-bottom:0.5rem;">
          <div>
            <strong>Selective Downstream Cloud Export (ADR-0009)</strong>
            <div class="muted" style="font-size:0.8rem;">
              Your canonical archive (Curated Drive &harr; Synology DS216+II) keeps 100% of preserved photos &amp; all burst frames; iCloud Photos and Google Photos receive only picked winners &amp; consumer JPEG/HEIC representations.
            </div>
          </div>
          <button type="button" id="btnDownloadExportManifest">Download Export Manifest (.json)</button>
        </div>

        <div class="toolbar" style="margin-bottom:0;">
          <select id="expProfileSel">
            <option value="icloud" ${ev.profileId === "icloud" ? "selected" : ""}>Target: iCloud Photos (PhotoKit Bridge / Folder)</option>
            <option value="google-photos" ${ev.profileId === "google-photos" ? "selected" : ""}>Target: Google Photos (Album Sync / Folder)</option>
          </select>
          <select id="expMinRatingSel">
            ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${ev.minRating === n ? "selected" : ""}>Min Rating: ≥ ${n}★</option>`).join("")}
          </select>
          <input type="text" id="expTagsInput" value="${esc(ev.includeTagsRaw)}" placeholder="Qualifying tags…" style="width:230px;" />
          <label style="font-size:0.78rem;display:inline-flex;align-items:center;gap:0.3rem;cursor:pointer;">
            <input type="checkbox" id="chkExpCollapse" ${ev.collapseStacks ? "checked" : ""} />
            Collapse bursts to 1 Pick
          </label>
          <label style="font-size:0.78rem;display:inline-flex;align-items:center;gap:0.3rem;cursor:pointer;">
            <input type="checkbox" id="chkExpCanonicalOnly" ${ev.requireCanonical ? "checked" : ""} />
            Curated zone only
          </label>
          <button type="button" class="secondary icon-btn" id="btnExpApply">Evaluate</button>
        </div>
      </div>

      ${
        ev.requireCanonical && s.candidatePhotos === 0
          ? `<div class="banner warn">
               No files are in the <strong>Curated (canonical)</strong> zone yet. Uncheck <em>Curated zone only</em> above to preview how your current <code>RAW</code> photos will filter, or bootstrap your <code>Curated</code> root in <strong>System → Roots</strong>.
             </div>`
          : ""
      }

      <section class="kpi-grid">
        <div class="card">
          <div class="card-label">Candidate Photos</div>
          <div class="card-value">${s.candidatePhotos.toLocaleString()}${sample.truncated ? "+" : ""}</div>
          <div class="card-sub">${ev.requireCanonical ? "In Curated archive" : "Previewing Curated + RAW"}</div>
        </div>
        <div class="card">
          <div class="card-label">Exported Subset</div>
          <div class="card-value">${s.exportedPhotos.toLocaleString()}</div>
          <div class="card-sub">${esc(formatBytes(s.exportedBytes))} delivery size</div>
        </div>
        <div class="card">
          <div class="card-label">Burst Frames Kept Archive-Only</div>
          <div class="card-value">${s.suppressedBurstFrames.toLocaleString()}</div>
          <div class="card-sub">Collapsed to winning shot</div>
        </div>
        <div class="card">
          <div class="card-label">Excluded (Unpicked / Reject)</div>
          <div class="card-value">${(s.unpickedSkipped + s.rejectedPhotos).toLocaleString()}</div>
          <div class="card-sub">${s.rejectedPhotos} rejected · ${s.rawOnlySkipped} RAW-only</div>
        </div>
      </section>

      <div class="section-heading">
        <span>Winning Export Preview (showing ${Math.min(24, result.items.length)} of ${result.items.length})</span>
        <span class="muted mono" style="font-size:0.75rem;">CLI full export: python -m photo_gc export-manifest --profile ${esc(ev.profileId)} --output manifest.json</span>
      </div>
      ${previewTiles ? `<div class="photo-grid">${previewTiles}</div>` : `<div class="panel muted">No photos match the current export filter yet. Mark photos with <strong>✓ Pick (P)</strong>, rate <strong>≥ ${ev.minRating}★</strong>, or add tag <code>#export</code> in Library.</div>`}`;

    hydrateThumbPlaceholders(viewContent);
    const applyControls = () => {
      ev.profileId = document.getElementById("expProfileSel").value;
      ev.minRating = Number(document.getElementById("expMinRatingSel").value);
      ev.includeTagsRaw = document.getElementById("expTagsInput").value;
      ev.collapseStacks = document.getElementById("chkExpCollapse").checked;
      ev.requireCanonical = document.getElementById("chkExpCanonicalOnly").checked;
      renderExports();
    };
    document.getElementById("btnExpApply")?.addEventListener("click", applyControls);
    document.getElementById("expProfileSel")?.addEventListener("change", applyControls);
    document.getElementById("chkExpCollapse")?.addEventListener("change", applyControls);
    document.getElementById("chkExpCanonicalOnly")?.addEventListener("change", applyControls);
    document.getElementById("btnDownloadExportManifest")?.addEventListener("click", () => {
      downloadJsonFile(`photo-gc-${ev.profileId}-manifest.json`, result);
    });
    viewContent.querySelectorAll("[data-exp-file]").forEach((el) => {
      el.addEventListener("click", () => showFileDetail(el.dataset.expFile));
    });
  }

  // --- Tab 5: Places (Leaflet + MarkerCluster map) ---

  function destroyLocationsMap() {
    if (state.locations.resizeObserver) {
      try {
        state.locations.resizeObserver.disconnect();
      } catch (_err) {}
      state.locations.resizeObserver = null;
    }
    if (state.locations.map) {
      try {
        state.locations.map.remove();
      } catch (_err) {}
      state.locations.map = null;
      state.locations.cluster = null;
    }
  }

  function bindMapResizeControls(mapEl, map) {
    if (typeof ResizeObserver === "function" && mapEl && map) {
      const ro = new ResizeObserver(() => {
        try {
          map.invalidateSize({ pan: false });
        } catch (_err) {}
      });
      ro.observe(mapEl);
      state.locations.resizeObserver = ro;
    }
    const toggleBtn = document.getElementById("btnToggleMapHeight");
    if (toggleBtn && mapEl && map) {
      toggleBtn.addEventListener("click", () => {
        state.locations.tall = !state.locations.tall;
        try {
          localStorage.setItem("photo-gc-map-tall", state.locations.tall ? "1" : "0");
        } catch (_err) {}
        mapEl.style.height = "";
        mapEl.classList.toggle("is-tall", state.locations.tall);
        toggleBtn.textContent = state.locations.tall ? "Normal Height" : "Tall Map (2×)";
        setTimeout(() => {
          try {
            map.invalidateSize({ pan: false });
          } catch (_err) {}
        }, 60);
      });
    }
  }

  async function loadLocationsPage(append = false) {
    if (!append) {
      state.locations.items = [];
      state.locations.cursor = null;
    }
    const res = await catalog.fetchGeotaggedFiles({
      cursor: append ? state.locations.cursor : null,
      pageSize: 100,
    });
    state.locations.items = append ? state.locations.items.concat(res.items) : res.items;
    state.locations.cursor = res.nextCursor;
    drawPlacesView();
  }

  function drawPlacesView() {
    destroyLocationsMap();

    const clusters = new Map();
    const geoFiles = [];
    for (const f of state.locations.items) {
      if (!f.gps || typeof f.gps.lat !== "number" || typeof f.gps.lng !== "number") continue;
      geoFiles.push(f);
      const rLat = (Math.round(f.gps.lat * 100) / 100).toFixed(2);
      const rLng = (Math.round(f.gps.lng * 100) / 100).toFixed(2);
      const key = `${rLat},${rLng}`;
      if (!clusters.has(key)) {
        clusters.set(key, { key, lat: Number(rLat), lng: Number(rLng), files: [] });
      }
      clusters.get(key).files.push(f);
    }
    const ordered = Array.from(clusters.values()).sort((a, b) => b.files.length - a.files.length);

    const cards = ordered
      .map((c) => {
        const gmap = `https://www.google.com/maps?q=${encodeURIComponent(c.key)}`;
        const osm = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(c.lat)}&mlon=${encodeURIComponent(c.lng)}#map=13/${encodeURIComponent(c.lat)}/${encodeURIComponent(c.lng)}`;
        const sampleChips = c.files
          .slice(0, 8)
          .map(
            (f) =>
              `<button class="secondary" style="font-size:0.74rem;padding:0.22rem 0.5rem;" data-loc-file="${esc(f.driveFileId || f.id)}">${esc(f.name)}</button>`
          )
          .join("");
        return `
          <div class="panel" style="margin-bottom:0;">
            <div class="item-row" style="margin-bottom:0.45rem;">
              <div>
                <span class="mono" style="font-weight:600;">${esc(c.key)}</span>
                <span class="badge info" style="margin-left:0.4rem;">${c.files.length} photo${c.files.length === 1 ? "" : "s"}</span>
              </div>
              <div style="font-size:0.8rem;">
                <a href="${gmap}" target="_blank" rel="noopener">Google Maps</a> &middot;
                <a href="${osm}" target="_blank" rel="noopener">OSM</a>
              </div>
            </div>
            <div class="chip-row">${sampleChips}${c.files.length > 8 ? `<span class="muted" style="font-size:0.76rem;align-self:center;">+${c.files.length - 8} more</span>` : ""}</div>
          </div>`;
      })
      .join("");

    const hasLeaflet = typeof window.L !== "undefined";
    const mapHtml = hasLeaflet
      ? `<div id="locationsMap" class="locations-map${state.locations.tall ? " is-tall" : ""}" aria-label="Interactive photo locations map" title="Drag bottom-right corner to resize"></div>`
      : `<div class="banner warn">Map library (Leaflet) could not be loaded — showing cluster list below.</div>`;

    viewContent.innerHTML = `
      <div class="stats-meta">
        <span class="muted">${geoFiles.length} geotagged photo${geoFiles.length === 1 ? "" : "s"} loaded (of ${(state.stats?.hasGpsCount ?? 0).toLocaleString()} total)</span>
        <div class="chip-row">
          <button class="secondary icon-btn" type="button" id="btnToggleMapHeight">${state.locations.tall ? "Normal Height" : "Tall Map (2×)"}</button>
        </div>
      </div>
      ${mapHtml}
      <div class="list-stack">${cards || `<div class="panel muted">No geotagged photos loaded.</div>`}</div>
      ${state.locations.cursor ? `<div class="pager"><button id="loadMoreLocations" class="secondary">Load next 100 geotagged files</button></div>` : ""}`;

    if (hasLeaflet) {
      const mapEl = document.getElementById("locationsMap");
      const map = window.L.map(mapEl, { worldCopyJump: true }).setView([20, 0], 2);
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
      }).addTo(map);

      const clusterLayer =
        typeof window.L.markerClusterGroup === "function"
          ? window.L.markerClusterGroup({
              showCoverageOnHover: false,
              maxClusterRadius: 56,
              iconCreateFunction: (cluster) => {
                const count = cluster.getChildCount();
                const children = cluster.getAllChildMarkers();
                let thumbUrl = null;
                for (const m of children) {
                  if (m._photoThumbUrl) {
                    thumbUrl = m._photoThumbUrl;
                    break;
                  }
                }
                const body = thumbUrl
                  ? `<img src="${esc(thumbUrl)}" alt="" /><span class="map-cluster-count">${count}</span>`
                  : `<span class="map-cluster-count" style="position:static;">${count}</span>`;
                return window.L.divIcon({
                  className: "map-cluster-icon",
                  html: `<div class="map-cluster-bubble">${body}</div>`,
                  iconSize: [48, 48],
                  iconAnchor: [24, 24],
                });
              },
            })
          : window.L.layerGroup();

      const bounds = [];
      for (const f of geoFiles) {
        const fid = f.driveFileId || f.id;
        const lat = f.gps.lat;
        const lng = f.gps.lng;
        bounds.push([lat, lng]);

        const extLabel = esc((f.ext || "img").slice(0, 4));
        const makePinIcon = (thumbUrl) =>
          window.L.divIcon({
            className: "map-pin-icon",
            html: thumbUrl
              ? `<div class="map-thumb-pin"><img src="${esc(thumbUrl)}" alt="" loading="lazy" /></div>`
              : `<div class="map-thumb-pin">${extLabel}</div>`,
            iconSize: [42, 42],
            iconAnchor: [21, 21],
            popupAnchor: [0, -22],
          });

        const marker = window.L.marker([lat, lng], { icon: makePinIcon(null) });
        const coordText = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        const dateText = (f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—";
        const gmap = `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;

        const buildPopupHtml = (thumbUrl) => `
          <div class="map-popup">
            ${thumbUrl ? `<img src="${esc(thumbUrl)}" alt="" />` : ""}
            <strong>${esc(f.manual?.title || f.name || fid)}</strong>
            <div>${esc(dateText)} &middot; <span class="mono">${esc(coordText)}</span></div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;">
              <button type="button" data-map-detail="${esc(fid)}" style="padding:0.2rem 0.5rem;font-size:0.74rem;">Details</button>
              <a href="${gmap}" target="_blank" rel="noopener">Google Maps</a>
            </div>
          </div>`;

        marker.bindPopup(buildPopupHtml(null));
        marker.on("popupopen", (ev) => {
          const container = ev.popup.getElement();
          container
            ?.querySelector("[data-map-detail]")
            ?.addEventListener("click", (e) => showFileDetail(e.currentTarget.dataset.mapDetail));
        });

        if (f.thumbStatus === "ready" && f.thumbPath) {
          catalog
            .getThumbnailUrl({
              driveFileId: fid,
              thumbPath: f.thumbPath,
              thumbStatus: "ready",
              mimeType: f.mimeType || "image/webp",
            })
            .then((res) => {
              if (!res || !res.url || state.locations.map !== map) return;
              marker._photoThumbUrl = res.url;
              marker.setIcon(makePinIcon(res.url));
              marker.setPopupContent(buildPopupHtml(res.url));
              if (typeof clusterLayer.refreshClusters === "function") {
                clusterLayer.refreshClusters(marker);
              }
            })
            .catch(() => {});
        }
        clusterLayer.addLayer(marker);
      }

      map.addLayer(clusterLayer);
      if (bounds.length === 1) map.setView(bounds[0], 13);
      else if (bounds.length > 1) map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15 });

      state.locations.map = map;
      state.locations.cluster = clusterLayer;
      bindMapResizeControls(mapEl, map);
    }

    viewContent.querySelectorAll("[data-loc-file]").forEach((btn) => {
      btn.addEventListener("click", () => showFileDetail(btn.dataset.locFile));
    });
    document.getElementById("loadMoreLocations")?.addEventListener("click", () => loadLocationsPage(true));
  }

  function renderRegionPanelInto(panelEl) {
    const rp = state.locations.regionPanel;
    if (!panelEl) return;
    if (!rp) {
      panelEl.innerHTML = "";
      return;
    }
    const cards = (rp.items || [])
      .map((f) => {
        const fid = f.driveFileId || f.id;
        const dt = String(f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—";
        return `<button type="button" class="region-photo-chip" data-region-file="${esc(fid)}" title="${esc(f.name || fid)}">
          <span class="mono" style="font-size:0.72rem;">${esc(dt)}</span>
          <span class="truncate" style="max-width:160px;">${esc(f.manual?.title || f.name || fid)}</span>
        </button>`;
      })
      .join("");
    panelEl.innerHTML = `
      <div class="panel" style="margin-top:0.75rem;">
        <div class="section-heading" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;">
          <span>
            Region: <strong>${esc(rp.label)}</strong>${rp.year ? ` · <strong>${esc(rp.year)}</strong>` : ""}
            <span class="badge info">${rp.items.length} loaded</span>
            <span class="muted" style="font-weight:400;font-size:0.76rem;">(${rp.scannedCount.toLocaleString()} scanned)</span>
          </span>
          <span style="display:inline-flex;gap:0.4rem;">
            ${!rp.done && !rp.loading ? `<button type="button" class="secondary icon-btn" id="btnRegionLoadMore">Scan more</button>` : ""}
            <button type="button" class="secondary icon-btn" id="btnRegionClose">Close</button>
          </span>
        </div>
        ${rp.loading ? `<p class="muted" style="font-size:0.82rem;">Scanning region photos…</p>` : ""}
        <div class="chip-row" style="margin-top:0.4rem;">${cards || (!rp.loading ? `<span class="muted" style="font-size:0.82rem;">No matching photos found in scanned page yet — try "Scan more".</span>` : "")}</div>
      </div>`;
    panelEl.querySelector("#btnRegionClose")?.addEventListener("click", () => {
      state.locations.regionPanel = null;
      renderRegionPanelInto(panelEl);
    });
    panelEl.querySelector("#btnRegionLoadMore")?.addEventListener("click", () => openRegionPhotos(rp, true));
    panelEl.querySelectorAll("[data-region-file]").forEach((btn) => {
      btn.addEventListener("click", () => showFileDetail(btn.dataset.regionFile));
    });
  }

  async function openRegionPhotos(opts, append = false) {
    const panelEl = document.getElementById("regionPhotosPanel");
    if (!append) {
      state.locations.regionPanel = {
        label: opts.label || "Selected Region",
        minLat: opts.minLat,
        maxLat: opts.maxLat,
        minLng: opts.minLng,
        maxLng: opts.maxLng,
        year: opts.year || "",
        count: opts.count || 0,
        items: [],
        cursor: null,
        scannedCount: 0,
        done: false,
        loading: true,
      };
    } else if (state.locations.regionPanel) {
      state.locations.regionPanel.loading = true;
    }
    renderRegionPanelInto(panelEl);
    const rp = state.locations.regionPanel;
    try {
      const res = await catalog.fetchGeotaggedRegionFiles({
        minLat: rp.minLat,
        maxLat: rp.maxLat,
        minLng: rp.minLng,
        maxLng: rp.maxLng,
        year: rp.year,
        cursor: append ? rp.cursor : null,
        maxScan: 600,
      });
      rp.items = append ? rp.items.concat(res.items) : res.items;
      rp.cursor = res.nextCursor;
      rp.scannedCount += res.scannedCount;
      rp.done = res.done;
    } catch (err) {
      console.error("Region fetch failed", err);
      rp.done = true;
    } finally {
      rp.loading = false;
      renderRegionPanelInto(panelEl);
    }
  }

  function drawClusteredPlacesView(zoneLoc, zoneLabel) {
    destroyLocationsMap();
    const clustersRaw = Array.isArray(zoneLoc?.clusters) ? zoneLoc.clusters : [];
    const totalGeotagged = Number(zoneLoc?.totalGeotagged || 0);
    const precisionDeg = Number(zoneLoc?.precisionDeg ?? state.locationsDoc?.precisionDeg ?? 0.01);
    const labelMode = state.locations.labelMode === "years" ? "years" : "count";
    const hasYearData = clustersRaw.some((c) => c[5] && typeof c[5] === "object" && Object.keys(c[5]).length > 0);
    const hasLeaflet = typeof window.L !== "undefined";

    const mapHtml = hasLeaflet
      ? `<div id="locationsMap" class="locations-map${state.locations.tall ? " is-tall" : ""}" aria-label="Interactive photo locations map" title="Drag bottom-right corner to resize"></div>`
      : `<div class="banner warn">Map library (Leaflet) could not be loaded — showing cluster list below.</div>`;

    const buildYearChipsHtml = (byYear, lat, lng, totalCount, spanDeg = precisionDeg) => {
      const breakdown = getClusterYearBreakdown(byYear, 6);
      if (!breakdown.length) return "";
      const minLat = lat - spanDeg;
      const maxLat = lat + spanDeg;
      const minLng = lng - spanDeg;
      const maxLng = lng + spanDeg;
      return `<div class="map-year-breakdown">${breakdown
        .map(
          (b) =>
            `<button type="button" class="map-year-chip" data-open-region="${esc(
              JSON.stringify({ label: `${lat.toFixed(2)}, ${lng.toFixed(2)}`, minLat, maxLat, minLng, maxLng, year: b.year === "unknown" ? "" : b.year, count: b.count })
            )}">${esc(b.year)}: <strong>${b.count.toLocaleString()}</strong></button>`
        )
        .join("")}</div>`;
    };

    const topCards = clustersRaw
      .slice(0, 40)
      .map((row) => {
        const [lat, lng, count, sampleId, _tp, byYear] = row;
        const key = `${lat},${lng}`;
        const yInfo = summarizeClusterYears([row]);
        const gmap = `https://www.google.com/maps?q=${encodeURIComponent(key)}`;
        const osm = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lng)}#map=12/${encodeURIComponent(lat)}/${encodeURIComponent(lng)}`;
        const regionPayload = esc(
          JSON.stringify({
            label: key,
            minLat: Number(lat) - precisionDeg,
            maxLat: Number(lat) + precisionDeg,
            minLng: Number(lng) - precisionDeg,
            maxLng: Number(lng) + precisionDeg,
            year: "",
            count: Number(count),
          })
        );
        return `
          <div class="panel" style="margin-bottom:0;">
            <div class="item-row">
              <div>
                <span class="mono" style="font-weight:600;">${esc(key)}</span>
                <span class="badge info" style="margin-left:0.4rem;">${Number(count).toLocaleString()} photo${count === 1 ? "" : "s"}</span>
                ${hasYearData && yInfo.label !== "—" ? `<span class="badge muted" style="margin-left:0.25rem;">${esc(yInfo.label)}</span>` : ""}
              </div>
              <div style="font-size:0.8rem;display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;">
                <button class="secondary icon-btn" type="button" data-open-region="${regionPayload}">Open ${Number(count).toLocaleString()}</button>
                ${sampleId ? `<button class="secondary icon-btn" type="button" data-loc-file="${esc(sampleId)}">Sample</button>` : ""}
                <a href="${gmap}" target="_blank" rel="noopener">Google Maps</a>
                <a href="${osm}" target="_blank" rel="noopener">OSM</a>
              </div>
            </div>
            ${hasYearData ? buildYearChipsHtml(byYear, Number(lat), Number(lng), Number(count)) : ""}
          </div>`;
      })
      .join("");

    viewContent.innerHTML = `
      <div class="stats-meta">
        <span class="muted">
          <strong>${esc(zoneLabel)}</strong> · ALL <strong>${totalGeotagged.toLocaleString()}</strong> geotagged photos across <strong>${clustersRaw.length.toLocaleString()}</strong> grid locations
          <span class="badge ok" style="margin-left:0.35rem;">1 read · ${esc(precisionDeg)}° grid</span>
          ${zoneLoc?.truncated ? `<span class="badge warn">trimmed to fit 1 MiB</span>` : ""}
          ${!hasYearData ? `<span class="badge warn" title="No Drive Scan Metadata needed — years are already in Firestore. Run Analyze Overlap to build stats/locations v2.">Run Analyze Overlap for years (no Drive scan needed)</span>` : ""}
        </span>
        <div class="chip-row">
          <div class="scale-toggle" role="group" aria-label="Map marker label mode">
            <button type="button" class="scale-btn ${labelMode === "count" ? "active" : ""}" data-map-label-mode="count">Count</button>
            <button type="button" class="scale-btn ${labelMode === "years" ? "active" : ""}" data-map-label-mode="years">Years</button>
          </div>
          <button class="secondary icon-btn" type="button" id="btnToggleMapHeight">${state.locations.tall ? "Normal Height" : "Tall Map (2×)"}</button>
          <button class="secondary icon-btn" type="button" id="btnRefreshLocations">Rebuild Locations</button>
          <button class="secondary icon-btn" type="button" id="btnBrowseIndividualGps">Browse Individual Files</button>
        </div>
      </div>
      ${mapHtml}
      <div id="regionPhotosPanel"></div>
      <div class="list-stack" style="margin-top:0.75rem;">${topCards || `<div class="panel muted">No geotagged photos in ${esc(zoneLabel)}.</div>`}</div>
      ${clustersRaw.length > 40 ? `<p class="muted" style="font-size:0.78rem;margin-top:0.5rem;">Showing top 40 of ${clustersRaw.length.toLocaleString()} locations in list — all ${clustersRaw.length.toLocaleString()} are plotted on the map above.</p>` : ""}`;

    const wireRegionButtons = (rootEl) => {
      rootEl.querySelectorAll("[data-open-region]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          try {
            const payload = JSON.parse(btn.dataset.openRegion);
            openRegionPhotos(payload, false);
          } catch (_err) {}
        });
      });
    };
    wireRegionButtons(viewContent);
    if (state.locations.regionPanel) {
      renderRegionPanelInto(document.getElementById("regionPhotosPanel"));
    }

    if (hasLeaflet) {
      const mapEl = document.getElementById("locationsMap");
      const map = window.L.map(mapEl, { worldCopyJump: true }).setView([20, 0], 2);
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
      }).addTo(map);

      const buildRegionPopupHtml = ({ totalCount, centerLat, centerLng, minLat, maxLat, minLng, maxLng, byYear, sampleId = "", thumbUrl = null }) => {
        const coordText = `${Number(centerLat).toFixed(2)}, ${Number(centerLng).toFixed(2)}`;
        const gmap = `https://www.google.com/maps?q=${encodeURIComponent(`${centerLat},${centerLng}`)}`;
        const osm = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(centerLat)}&mlon=${encodeURIComponent(centerLng)}#map=11/${encodeURIComponent(centerLat)}/${encodeURIComponent(centerLng)}`;
        const regionPayload = esc(
          JSON.stringify({ label: coordText, minLat, maxLat, minLng, maxLng, year: "", count: totalCount })
        );
        const yearBreakdown = getClusterYearBreakdown(byYear, 6);
        const yearChips = yearBreakdown.length
          ? `<div class="map-year-breakdown" style="margin-top:0.3rem;">${yearBreakdown
              .map(
                (b) =>
                  `<button type="button" class="map-year-chip" data-open-region="${esc(
                    JSON.stringify({ label: coordText, minLat, maxLat, minLng, maxLng, year: b.year === "unknown" ? "" : b.year, count: b.count })
                  )}">${esc(b.year)}: <strong>${b.count.toLocaleString()}</strong></button>`
              )
              .join("")}</div>`
          : "";
        return `
          <div class="map-popup">
            ${thumbUrl ? `<img src="${esc(thumbUrl)}" alt="" />` : ""}
            <strong>${Number(totalCount).toLocaleString()} photo${totalCount === 1 ? "" : "s"}</strong>
            <div class="mono" style="font-size:0.74rem;">${esc(coordText)}</div>
            <div style="margin-top:0.3rem;">
              <button type="button" data-open-region="${regionPayload}" style="width:100%;padding:0.28rem 0.5rem;font-size:0.76rem;">Open these ${Number(totalCount).toLocaleString()} photos</button>
            </div>
            ${yearChips}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;margin-top:0.35rem;">
              ${sampleId ? `<button type="button" class="secondary" data-map-detail="${esc(sampleId)}" style="padding:0.16rem 0.45rem;font-size:0.72rem;">Sample</button>` : `<span></span>`}
              <span style="font-size:0.72rem;"><a href="${gmap}" target="_blank" rel="noopener">GMaps</a> &middot; <a href="${osm}" target="_blank" rel="noopener">OSM</a></span>
            </div>
          </div>`;
      };

      const wirePopupElement = (container) => {
        if (!container) return;
        wireRegionButtons(container);
        container
          .querySelector("[data-map-detail]")
          ?.addEventListener("click", (e) => showFileDetail(e.currentTarget.dataset.mapDetail));
      };

      const clusterLayer =
        typeof window.L.markerClusterGroup === "function"
          ? window.L.markerClusterGroup({
              showCoverageOnHover: false,
              maxClusterRadius: 56,
              iconCreateFunction: (cluster) => {
                const children = cluster.getAllChildMarkers();
                const totalPhotos = children.reduce((s, m) => s + (m._photoCount || 1), 0);
                const mergedYears = summarizeClusterYears(children.map((m) => m._rawCluster));
                let thumbUrl = null;
                for (const m of children) {
                  if (m._photoThumbUrl) {
                    thumbUrl = m._photoThumbUrl;
                    break;
                  }
                }
                const countLabel = totalPhotos >= 1000 ? `${(totalPhotos / 1000).toFixed(1)}k` : String(totalPhotos);
                const displayLabel = labelMode === "years" ? mergedYears.label : countLabel;
                const body = thumbUrl
                  ? `<img src="${esc(thumbUrl)}" alt="" /><span class="map-cluster-count${labelMode === "years" ? " is-years" : ""}">${esc(displayLabel)}</span>`
                  : `<span class="map-cluster-count${labelMode === "years" ? " is-years" : ""}" style="position:static;">${esc(displayLabel)}</span>`;
                return window.L.divIcon({
                  className: "map-cluster-icon",
                  html: `<div class="map-cluster-bubble${labelMode === "years" ? " is-years" : ""}">${body}</div>`,
                  iconSize: labelMode === "years" ? [64, 48] : [48, 48],
                  iconAnchor: labelMode === "years" ? [32, 24] : [24, 24],
                });
              },
            })
          : window.L.layerGroup();

      if (typeof clusterLayer.on === "function") {
        clusterLayer.on("clustermouseover", (ev) => {
          const cluster = ev.layer;
          const children = cluster.getAllChildMarkers();
          const totalCount = children.reduce((s, m) => s + (m._photoCount || 1), 0);
          const merged = summarizeClusterYears(children.map((m) => m._rawCluster));
          const bounds = cluster.getBounds();
          const center = cluster.getLatLng();
          const html = buildRegionPopupHtml({
            totalCount,
            centerLat: center.lat,
            centerLng: center.lng,
            minLat: bounds.getSouth() - precisionDeg,
            maxLat: bounds.getNorth() + precisionDeg,
            minLng: bounds.getWest() - precisionDeg,
            maxLng: bounds.getEast() + precisionDeg,
            byYear: merged.byYear,
          });
          const popup = window.L.popup({ closeButton: true, autoPan: false, offset: [0, -18] })
            .setLatLng(center)
            .setContent(html)
            .openOn(map);
          wirePopupElement(popup.getElement());
        });
      }

      const bounds = [];
      let thumbLoads = 0;
      for (const rawRow of clustersRaw) {
        const [lat, lng, count, sampleId, thumbPath, byYear] = rawRow;
        bounds.push([lat, lng]);
        const yInfo = summarizeClusterYears([rawRow]);
        const countLabel = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
        const cLabel = labelMode === "years" ? yInfo.label : countLabel;
        const makePinIcon = (thumbUrl) =>
          window.L.divIcon({
            className: "map-pin-icon",
            html: thumbUrl
              ? `<div class="map-thumb-pin${labelMode === "years" ? " is-years" : ""}"><img src="${esc(thumbUrl)}" alt="" loading="lazy" /><span class="map-cluster-count${labelMode === "years" ? " is-years" : ""}">${esc(cLabel)}</span></div>`
              : `<div class="map-thumb-pin${labelMode === "years" ? " is-years" : ""}">${esc(cLabel)}</div>`,
            iconSize: labelMode === "years" ? [58, 42] : [42, 42],
            iconAnchor: labelMode === "years" ? [29, 21] : [21, 21],
            popupAnchor: [0, -22],
          });

        const marker = window.L.marker([lat, lng], { icon: makePinIcon(null) });
        marker._photoCount = Number(count) || 1;
        marker._rawCluster = rawRow;

        const popupFn = (thumbUrl) =>
          buildRegionPopupHtml({
            totalCount: Number(count),
            centerLat: Number(lat),
            centerLng: Number(lng),
            minLat: Number(lat) - precisionDeg,
            maxLat: Number(lat) + precisionDeg,
            minLng: Number(lng) - precisionDeg,
            maxLng: Number(lng) + precisionDeg,
            byYear: byYear || {},
            sampleId,
            thumbUrl,
          });

        marker.bindPopup(popupFn(null));
        marker.on("mouseover", () => marker.openPopup());
        marker.on("popupopen", (ev) => wirePopupElement(ev.popup.getElement()));

        if (thumbPath && sampleId && thumbLoads < 60) {
          thumbLoads += 1;
          catalog
            .getThumbnailUrl({
              driveFileId: sampleId,
              thumbPath,
              thumbStatus: "ready",
              mimeType: "image/webp",
            })
            .then((res) => {
              if (!res || !res.url || state.locations.map !== map) return;
              marker._photoThumbUrl = res.url;
              marker.setIcon(makePinIcon(res.url));
              marker.setPopupContent(popupFn(res.url));
              if (typeof clusterLayer.refreshClusters === "function") {
                clusterLayer.refreshClusters(marker);
              }
            })
            .catch(() => {});
        }
        clusterLayer.addLayer(marker);
      }

      map.addLayer(clusterLayer);
      if (bounds.length === 1) map.setView(bounds[0], 11);
      else if (bounds.length > 1) map.fitBounds(bounds, { padding: [32, 32], maxZoom: 13 });

      state.locations.map = map;
      state.locations.cluster = clusterLayer;
      bindMapResizeControls(mapEl, map);
    }

    viewContent.querySelectorAll("[data-map-label-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.locations.labelMode = btn.dataset.mapLabelMode;
        drawClusteredPlacesView(zoneLoc, zoneLabel);
      });
    });
    viewContent.querySelectorAll("[data-loc-file]").forEach((btn) => {
      btn.addEventListener("click", () => showFileDetail(btn.dataset.locFile));
    });
    document.getElementById("btnRefreshLocations")?.addEventListener("click", () => triggerScanRequest("curation"));
    document.getElementById("btnBrowseIndividualGps")?.addEventListener("click", async () => {
      state.locations.mode = "individual";
      viewContent.innerHTML = `<p class="muted">Loading geotagged photos…</p>`;
      await loadLocationsPage(false);
    });
  }

  async function renderPlaces() {
    viewContent.innerHTML = `<p class="muted">Loading world map locations…</p>`;
    if (state.locations.mode === "individual") {
      await loadLocationsPage(false);
      return;
    }
    if (!state.locationsDoc) {
      state.locationsDoc = await catalog.fetchLocationStats().catch(() => null);
    }
    const zoneLabel = state.activeZone === "canonical" ? "LIBRARY" : "RAW";
    const zoneLoc = state.locationsDoc?.zones?.[state.activeZone];
    if (zoneLoc && Array.isArray(zoneLoc.clusters)) {
      drawClusteredPlacesView(zoneLoc, zoneLabel);
      return;
    }
    await loadLocationsPage(false);
    if (!viewContent.querySelector("#btnBuildLocationsDoc")) {
      const strip = document.createElement("div");
      strip.className = "prompt-strip";
      strip.innerHTML = `<span>Pre-aggregate all GPS coordinates into a single cached <code>stats/locations</code> document so this map loads in 1 read instead of paging by 100.</span><button class="icon-btn" type="button" id="btnBuildLocationsDoc">Build Locations Map</button>`;
      viewContent.prepend(strip);
      strip.querySelector("#btnBuildLocationsDoc")?.addEventListener("click", () => triggerScanRequest("curation"));
    }
  }

  // --- Tab 6: Stats ---

  async function renderStats() {
    if (!state.zoneStats) {
      state.zoneStats = await catalog.fetchZoneStats().catch(() => null);
    }
    if (!state.folders.length) {
      state.folders = await catalog.fetchFolders().catch(() => []);
    }
    if (!state.eventCuration.draftsLoaded) {
      state.eventCuration.draftsByFolderId = await catalog.fetchEventDrafts().catch(() => ({}));
      state.eventCuration.draftsLoaded = true;
    }

    const eventAnalysis = classifyLibraryEventFolders(
      state.folders,
      state.eventCuration.draftsByFolderId
    );
    const buildEventsLeaderboardHtml = () => {
      const es = eventAnalysis.summary;
      const sortBy = state.eventCuration.statsSortBy || "files";
      const limit = Number(state.eventCuration.statsLimit || 20);
      const sorted = sortEventsForLeaderboard(eventAnalysis.events, sortBy).slice(0, limit);
      const rows = sorted
        .map(
          (e, idx) => `<tr>
            <td class="muted">${idx + 1}</td>
            <td>
              <button type="button" class="link-btn" data-stats-open-ev="${esc(e.folderId)}" style="font-weight:600;">${esc(e.title)}</button>
              <div class="muted mono" style="font-size:0.72rem;">${esc(e.relPath)}</div>
            </td>
            <td class="mono">${esc(e.dateStart || e.year)}</td>
            <td style="text-align:right;" class="mono"><strong>${e.totalFiles.toLocaleString()}</strong></td>
            <td style="text-align:right;" class="mono">${e.people.length ? e.people.length : `<span class="muted">—</span>`}</td>
            <td style="text-align:right;" class="mono">${e.durationDays ? `${e.durationDays}d` : `<span class="muted">—</span>`}</td>
            <td style="text-align:right;" class="mono muted">${esc(formatBytes(e.totalBytes))}</td>
            <td>
              ${e.hasGeo ? `<span class="badge ok" title="${esc(e.location || e.geo)}">Geo</span>` : `<span class="badge muted">No geo</span>`}
              ${e.readmeStatus === "ready" ? `<span class="badge info">README</span>` : ""}
            </td>
          </tr>`
        )
        .join("");

      return `
        <div class="panel" style="margin-top:0.85rem;">
          <div class="section-heading" style="flex-wrap:wrap;">
            <span>Events Insights &amp; Leaderboard (${es.totalEvents.toLocaleString()} events)</span>
            <div class="chip-row">
              <select id="statsEventSort" aria-label="Sort events leaderboard">
                <option value="files" ${sortBy === "files" ? "selected" : ""}>Sort: Most Pictures</option>
                <option value="people" ${sortBy === "people" ? "selected" : ""}>Sort: Most People</option>
                <option value="duration" ${sortBy === "duration" ? "selected" : ""}>Sort: Longest Duration</option>
                <option value="bytes" ${sortBy === "bytes" ? "selected" : ""}>Sort: Total Size</option>
                <option value="newest" ${sortBy === "newest" ? "selected" : ""}>Sort: Newest</option>
                <option value="oldest" ${sortBy === "oldest" ? "selected" : ""}>Sort: Oldest</option>
              </select>
              <button type="button" class="secondary icon-btn" data-jump-tab="events">Curate Events</button>
            </div>
          </div>
          <div class="summary-chips" style="margin-bottom:0.7rem;">
            <span class="summary-chip">Events: <strong>${es.totalEvents.toLocaleString()}</strong></span>
            <span class="summary-chip">Canonical: <strong>${es.canonicalCount}/${es.totalEvents}</strong></span>
            <span class="summary-chip">README on Drive: <strong>${es.readmeReadyCount}</strong></span>
            <span class="summary-chip">Geotagged: <strong>${es.geotaggedCount}</strong> (${es.missingGeoCount} missing)</span>
            <span class="summary-chip">With People: <strong>${es.withPeopleCount}</strong> (${es.missingPeopleCount} missing)</span>
            <span class="summary-chip">Longest: <strong>${es.maxDurationDays || "—"}</strong>${es.maxDurationDays ? " days" : ""}</span>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Event</th>
                  <th>Date</th>
                  <th style="text-align:right;">Pictures</th>
                  <th style="text-align:right;">People</th>
                  <th style="text-align:right;">Duration</th>
                  <th style="text-align:right;">Size</th>
                  <th>Tags</th>
                </tr>
              </thead>
              <tbody>${rows || `<tr><td colspan="8" class="muted">No events found.</td></tr>`}</tbody>
            </table>
          </div>
          ${
            eventAnalysis.events.length > limit
              ? `<div style="margin-top:0.55rem;text-align:right;">
                   <button type="button" class="secondary icon-btn" id="btnStatsMoreEvents">Show Top ${Math.min(50, eventAnalysis.events.length)}</button>
                 </div>`
              : ""
          }
        </div>`;
    };

    const base = state.stats || {};
    const zoneKey = state.activeZone;
    const zoneLabel = zoneKey === "canonical" ? "LIBRARY" : "RAW";
    const zoneData = state.zoneStats?.zones?.[zoneKey] || null;
    const overlap = state.zoneStats?.overlap || null;

    // Synthesize safe fallback counts from folders if `stats/zones` has not been computed yet.
    let data = zoneData;
    let isFallback = false;
    if (!data) {
      isFallback = true;
      const zoneRoots = buildFolderTree(state.folders, state.roots);
      const zNode = zoneRoots.find((z) => z.rootRole === zoneKey);
      const hasCanon = Number(base.canonicalFiles || 0) > 0;
      const matchesPublic = (zoneKey === "canonical" && hasCanon) || (zoneKey === "staging" && !hasCanon);
      data = {
        totalFiles: zNode ? Number(zNode.sumFileCount || 0) : matchesPublic ? Number(base.totalFiles || 0) : 0,
        totalPhotos: zNode ? Number(zNode.sumFileCount || 0) : matchesPublic ? Number(base.totalPhotos || 0) : 0,
        totalBytes: zNode ? Number(zNode.sumBytes || 0) : matchesPublic ? Number(base.totalBytes || 0) : 0,
        totalFolders: zNode ? Number(zNode.descendantFolderCount || 0) : matchesPublic ? Number(base.totalFolders || 0) : 0,
        duplicateGroupCount: matchesPublic ? Number(base.duplicateGroupCount || 0) : 0,
        duplicateExtraBytes: matchesPublic ? Number(base.duplicateExtraBytes || 0) : 0,
        hasGpsCount: matchesPublic ? Number(base.hasGpsCount || 0) : 0,
        byYear: matchesPublic ? base.byYear || {} : {},
        byExtension: matchesPublic ? base.byExtension || {} : {},
        byMimeType: matchesPublic ? base.byMimeType || {} : {},
        byCamera: matchesPublic ? base.byCamera || {} : {},
      };
    }

    const gpsPct = data.totalFiles ? Math.round(((data.hasGpsCount ?? 0) / data.totalFiles) * 100) : 0;
    const syncStamp = state.zoneStats?.updatedAt || base.lastSyncedAt;
    const syncParts = [`${zoneLabel} · Last sync: ${formatTimestamp(syncStamp)}`];
    if (base.lastScanMode) syncParts.push(`(${base.lastScanMode})`);

    const cam = normalizeCameraMap(data.byCamera);
    const overlapYears = overlap && overlap.byYear ? Object.entries(overlap.byYear).sort((a, b) => b[0].localeCompare(a[0])) : [];
    const overlapYearRows = overlapYears
      .map(([yr, row]) => {
        const both = Number(row.inBoth || 0);
        const rawOnly = Number(row.rawOnly || 0);
        const libOnly = Number(row.libraryOnly || 0);
        const sum = Math.max(both + rawOnly + libOnly, 1);
        const bPct = Math.round((both / sum) * 100);
        const rPct = Math.round((rawOnly / sum) * 100);
        const lPct = Math.max(0, 100 - bPct - rPct);
        return `
          <tr>
            <td class="mono"><strong>${esc(yr)}</strong></td>
            <td style="text-align:right;" class="mono">${(both + libOnly).toLocaleString()}</td>
            <td style="text-align:right;" class="mono">${both.toLocaleString()}</td>
            <td style="text-align:right;" class="mono">${rawOnly > 0 ? `<strong style="color:#38bdf8;">+${rawOnly.toLocaleString()}</strong>` : `<span class="muted">0</span>`}</td>
            <td style="text-align:right;" class="mono">${libOnly > 0 ? `<strong style="color:#f59e0b;">+${libOnly.toLocaleString()}</strong>` : `<span class="muted">0</span>`}</td>
            <td>
              <div class="overlap-year-bar" title="In both: ${both.toLocaleString()} · Extra in RAW: ${rawOnly.toLocaleString()} · Only in LIBRARY: ${libOnly.toLocaleString()}">
                ${both > 0 ? `<span class="overlap-seg-both" style="width:${bPct}%"></span>` : ""}
                ${rawOnly > 0 ? `<span class="overlap-seg-raw" style="width:${rPct}%"></span>` : ""}
                ${libOnly > 0 ? `<span class="overlap-seg-lib" style="width:${lPct}%"></span>` : ""}
              </div>
            </td>
          </tr>`;
      })
      .join("");

    const coverageHtml = overlap
      ? `<div class="panel" style="padding:0.75rem 1rem;">
           <div class="chip-row" style="justify-content:space-between;align-items:center;gap:0.75rem;">
             <span style="font-size:0.82rem;font-weight:600;">RAW &harr; LIBRARY Coverage (SHA-256, computed from Firestore):</span>
             <div class="chip-row">
               <span class="badge ok">In both: ${Number(overlap.inBothCount || 0).toLocaleString()} (${esc(formatBytes(overlap.inBothBytes || 0))})</span>
               <span class="badge info">RAW not in LIBRARY: ${Number(overlap.rawOnlyCount || 0).toLocaleString()} (${esc(formatBytes(overlap.rawOnlyBytes || 0))})</span>
               <span class="badge warn">LIBRARY not in RAW: ${Number(overlap.libraryOnlyCount || 0).toLocaleString()} (${esc(formatBytes(overlap.libraryOnlyBytes || 0))})</span>
               <span class="badge muted">Tombstones: ${Number(state.zoneStats?.tombstoneCount ?? base.tombstoneCount ?? 0).toLocaleString()}</span>
             </div>
           </div>
           ${
             overlapYearRows
               ? `<details style="margin-top:0.65rem;" open>
                    <summary class="muted" style="font-size:0.8rem;cursor:pointer;">Per-year LIBRARY vs extra in RAW (${overlapYears.length} years)</summary>
                    <div class="table-wrap" style="margin-top:0.45rem;">
                      <table>
                        <thead>
                          <tr>
                            <th>Year</th>
                            <th style="text-align:right;">In LIBRARY</th>
                            <th style="text-align:right;">In Both</th>
                            <th style="text-align:right;">Extra in RAW</th>
                            <th style="text-align:right;">Only in LIBRARY</th>
                            <th>Mix</th>
                          </tr>
                        </thead>
                        <tbody>${overlapYearRows}</tbody>
                      </table>
                    </div>
                  </details>`
               : ""
           }
         </div>`
      : `<div class="prompt-strip">
           <span>Your scanned metadata is already in Firestore — click <strong>Analyze Overlap</strong> to build <strong>${esc(zoneLabel)}</strong> charts, per-year RAW &harr; LIBRARY counts, and the 1-read GPS map (zero Drive calls).</span>
           <button class="icon-btn" type="button" data-trigger-scan="curation">Analyze Overlap</button>
         </div>`;

    const yearHeadingMeta = chartCountMeta(data.byYear);
    const yearHeadingHtml = `
      <div class="section-heading" style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">
        <span style="display:inline-flex;align-items:center;gap:0.4rem;">
          By Year (click any bar to browse)
          ${yearHeadingMeta.count > 0 ? `<span class="badge muted" title="${yearHeadingMeta.count.toLocaleString()} entries · ${yearHeadingMeta.total.toLocaleString()} files total">${yearHeadingMeta.count.toLocaleString()}</span>` : ""}
        </span>
        <div class="scale-toggle" role="group" aria-label="Year chart scale">
          <button type="button" class="scale-btn ${state.yearChartScale === "linear" ? "active" : ""}" data-year-scale="linear">Linear</button>
          <button type="button" class="scale-btn ${state.yearChartScale === "log" ? "active" : ""}" data-year-scale="log">Log</button>
        </div>
      </div>`;

    const canonZone = state.zoneStats?.zones?.canonical || null;
    const stageZone = state.zoneStats?.zones?.staging || null;
    const canonMult = canonZone?.multiplicity || null;
    const stageMult = stageZone?.multiplicity || null;
    const sourcesList = Array.isArray(state.zoneStats?.sources) ? state.zoneStats.sources : [];
    const ds216Parity = state.zoneStats?.ds216Parity || null;

    const multiplicityHtml =
      canonMult || stageMult
        ? `<div class="panel" style="margin-bottom:0.85rem;">
             <div class="section-heading" style="flex-wrap:wrap;">
               <span>Copy Multiplicity (Exact SHA-256) — Duplicates vs Unique</span>
               <span class="muted" style="font-size:0.78rem;font-weight:400;">Files appearing in both <strong>Sources (RAW)</strong> and <strong>Library</strong> are counted as <strong>Imported</strong>, not duplicates.</span>
             </div>
             <div class="table-wrap">
               <table>
                 <thead>
                   <tr>
                     <th>Copy Count</th>
                     <th style="text-align:right;">Library (Unique SHA)</th>
                     <th style="text-align:right;">Sources / RAW (Unique SHA)</th>
                   </tr>
                 </thead>
                 <tbody>
                   <tr><td><strong>1×</strong> (single copy)</td><td style="text-align:right;" class="mono">${Number(canonMult?.singleCount || 0).toLocaleString()}</td><td style="text-align:right;" class="mono">${Number(stageMult?.singleCount || 0).toLocaleString()}</td></tr>
                   <tr><td><strong>2×</strong> (duplicate pair)</td><td style="text-align:right;" class="mono">${Number(canonMult?.dup2Count || 0).toLocaleString()}</td><td style="text-align:right;" class="mono">${Number(stageMult?.dup2Count || 0).toLocaleString()}</td></tr>
                   <tr><td><strong>3×</strong></td><td style="text-align:right;" class="mono">${Number(canonMult?.dup3Count || 0).toLocaleString()}</td><td style="text-align:right;" class="mono">${Number(stageMult?.dup3Count || 0).toLocaleString()}</td></tr>
                   <tr><td><strong>4×</strong></td><td style="text-align:right;" class="mono">${Number(canonMult?.dup4Count || 0).toLocaleString()}</td><td style="text-align:right;" class="mono">${Number(stageMult?.dup4Count || 0).toLocaleString()}</td></tr>
                   <tr><td><strong>5×+</strong></td><td style="text-align:right;" class="mono">${Number(canonMult?.dup5PlusCount || 0).toLocaleString()}</td><td style="text-align:right;" class="mono">${Number(stageMult?.dup5PlusCount || 0).toLocaleString()}</td></tr>
                   <tr style="border-top:2px solid var(--border);">
                     <td><strong>Total duplicate groups</strong></td>
                     <td style="text-align:right;" class="mono"><strong>${Number(canonMult?.duplicateGroupCount || 0).toLocaleString()}</strong> <span class="muted">(${Number(canonMult?.extraFiles || 0).toLocaleString()} extra · ${esc(formatBytes(canonMult?.extraBytes || 0))})</span></td>
                     <td style="text-align:right;" class="mono"><strong>${Number(stageMult?.duplicateGroupCount || 0).toLocaleString()}</strong> <span class="muted">(${Number(stageMult?.extraFiles || 0).toLocaleString()} extra · ${esc(formatBytes(stageMult?.extraBytes || 0))})</span></td>
                   </tr>
                   <tr>
                     <td class="muted">Max copies of one photo</td>
                     <td style="text-align:right;" class="mono muted">${Number(canonMult?.maxCopies || 0)}×</td>
                     <td style="text-align:right;" class="mono muted">${Number(stageMult?.maxCopies || 0)}×</td>
                   </tr>
                 </tbody>
               </table>
             </div>
           </div>`
        : "";

    const sourcesCoverageHtml = sourcesList.length
      ? `<div class="panel" style="margin-bottom:0.85rem;">
           <div class="section-heading" style="flex-wrap:wrap;">
             <span>Sources (RAW) &rarr; Library Coverage (${sourcesList.length} source${sourcesList.length === 1 ? "" : "s"})</span>
             ${
               ds216Parity
                 ? ds216Parity.libraryOnlyCount === 0 && ds216Parity.ds216OnlyCount === 0
                   ? `<span class="badge ok">raw/ds216 &harr; Library: 100% SHA-256 match (${ds216Parity.inBothCount.toLocaleString()} unique)</span>`
                   : `<span class="badge warn">raw/ds216 match: ${ds216Parity.matchPct}% (${ds216Parity.libraryOnlyCount} Library-only, ${ds216Parity.ds216OnlyCount} ds216-only)</span>`
                 : ""
             }
           </div>
           <div class="table-wrap">
             <table>
               <thead>
                 <tr>
                   <th>Source</th>
                   <th style="text-align:right;">Files</th>
                   <th style="text-align:right;">Size</th>
                   <th style="text-align:right;">Unique SHA</th>
                   <th style="text-align:right;">Imported</th>
                   <th style="text-align:right;">Not Yet Imported</th>
                   <th style="text-align:right;">% of Library</th>
                 </tr>
               </thead>
               <tbody>
                 ${sourcesList
                   .map(
                     (s) => `<tr>
                       <td class="mono"><strong>raw/${esc(s.source)}</strong>${s.isFrozenBaseline ? ` <span class="badge info">baseline</span>` : ""}</td>
                       <td style="text-align:right;" class="mono">${Number(s.totalFiles || 0).toLocaleString()}</td>
                       <td style="text-align:right;" class="mono muted">${esc(formatBytes(s.totalBytes || 0))}</td>
                       <td style="text-align:right;" class="mono">${Number(s.uniqueSha || 0).toLocaleString()}</td>
                       <td style="text-align:right;" class="mono"><span class="badge ok">${Number(s.importedSha || 0).toLocaleString()}</span></td>
                       <td style="text-align:right;" class="mono">${Number(s.unimportedSha || 0) > 0 ? `<span class="badge warn">${Number(s.unimportedSha).toLocaleString()}</span>` : `<span class="muted">0</span>`}</td>
                       <td style="text-align:right;" class="mono"><strong>${Number(s.shareOfLibraryPct || 0).toFixed(2)}%</strong></td>
                     </tr>`
                   )
                   .join("")}
               </tbody>
             </table>
           </div>
         </div>`
      : "";

    const combinedUnique = Number(overlap?.combinedUniqueSha ?? overlap?.stagingUniqueSha ?? data.totalPhotos ?? 0);
    const importedUnique = Number(overlap?.inBothCount ?? canonZone?.totalPhotos ?? 0);
    const unimportedUnique = Number(overlap?.rawOnlyCount ?? 0);
    const libDupGroups = Number(canonMult?.duplicateGroupCount ?? canonZone?.duplicateGroupCount ?? data.duplicateGroupCount ?? 0);
    const libDupExtra = Number(canonMult?.extraFiles ?? 0);
    const stageDupGroups = Number(stageMult?.duplicateGroupCount ?? stageZone?.duplicateGroupCount ?? 0);
    const stageDupExtra = Number(stageMult?.extraFiles ?? 0);

    const buildHeatmapHtml = () => {
      const colorMode = state.heatmapColorMode || "single";
      const scaleMode = state.heatmapScaleMode || "count";
      const hmYears = [];
      for (let rowEnd = 2027; rowEnd >= 2004; rowEnd -= 3) {
        const rowStart = Math.max(2004, rowEnd - 2);
        for (let y = rowStart; y <= rowEnd; y++) hmYears.push(y);
      }
      const datasets = hmYears.map((y) => buildEventHeatmapYearData(eventAnalysis.events, y));
      const globalMaxPics = Math.max(1, ...datasets.map((d) => d.maxPics || 0));

      const levelFor = (pics) => {
        if (scaleMode === "binary") return 3;
        const ratio = Math.log10(Math.max(1, pics) + 1) / Math.log10(globalMaxPics + 1);
        if (ratio >= 0.78) return 4;
        if (ratio >= 0.52) return 3;
        if (ratio >= 0.28) return 2;
        return 1;
      };

      const cards = datasets
        .map((ds) => {
          const cols = ds.weeks
            .map(
              (col) =>
                `<div class="heatmap-col">${col
                  .map((cell) => {
                    if (!cell.inYear) return `<span class="heatmap-cell is-out"></span>`;
                    if (!cell.data) return `<span class="heatmap-cell" title="${esc(cell.date)}"></span>`;
                    const d = cell.data;
                    const lvl = levelFor(d.pics);
                    let prefix = "s";
                    if (colorMode === "type") {
                      if (d.singleCount > 0 && d.multiCount > 0) prefix = "b";
                      else if (d.multiCount > 0) prefix = "m";
                      else prefix = "d";
                    }
                    const titles = d.events.slice(0, 4).map((e) => e.title).join(", ");
                    const tip = `${cell.date}: ${d.events.length} event${d.events.length === 1 ? "" : "s"}, ~${Math.round(d.pics).toLocaleString()} pics — ${titles}`;
                    const firstFid = d.events[0]?.folderId || "";
                    return `<button type="button" class="heatmap-cell is-active hm-${prefix}${lvl}" data-hm-folder="${esc(firstFid)}" title="${esc(tip)}" aria-label="${esc(tip)}"></button>`;
                  })
                  .join("")}</div>`
            )
            .join("");
          return `<div class="heatmap-year-card">
            <div class="heatmap-year-head">
              <strong class="mono">${ds.year}</strong>
              <span class="muted">${ds.totalActiveDays} active day${ds.totalActiveDays === 1 ? "" : "s"}${ds.totalSingleDays || ds.totalMultiDays ? ` (${ds.totalSingleDays} single · ${ds.totalMultiDays} period)` : ""}</span>
            </div>
            <div class="heatmap-weeks">${cols}</div>
          </div>`;
        })
        .join("");

      const legend =
        colorMode === "type"
          ? `<div class="hm-legend">
               <span><i class="hm-swatch" style="background:#38bdf8;"></i>Single-day</span>
               <span><i class="hm-swatch" style="background:#f59e0b;"></i>Multi-day period</span>
               <span><i class="hm-swatch" style="background:#c084fc;"></i>Both</span>
             </div>`
          : `<div class="hm-legend">
               <span>Less</span>
               <i class="hm-swatch" style="background:#14532d;"></i>
               <i class="hm-swatch" style="background:#15803d;"></i>
               <i class="hm-swatch" style="background:#22c55e;"></i>
               <i class="hm-swatch" style="background:#86efac;"></i>
               <span>More</span>
             </div>`;

      return `<div class="card" id="statsHeatmapCard">
        <div class="section-heading" style="flex-wrap:wrap;gap:0.5rem;">
          <span>Event Heatmap (2004–2027)</span>
          <div class="chip-row" style="align-items:center;flex-wrap:wrap;">
            ${legend}
            <div class="scale-toggle" role="group" aria-label="Heatmap color mode">
              <button type="button" class="scale-btn ${colorMode === "single" ? "active" : ""}" data-hm-color="single">Single color</button>
              <button type="button" class="scale-btn ${colorMode === "type" ? "active" : ""}" data-hm-color="type">Single vs Period</button>
            </div>
            <div class="scale-toggle" role="group" aria-label="Heatmap scale mode">
              <button type="button" class="scale-btn ${scaleMode === "binary" ? "active" : ""}" data-hm-scale="binary">Binary</button>
              <button type="button" class="scale-btn ${scaleMode === "count" ? "active" : ""}" data-hm-scale="count">Pictures</button>
            </div>
          </div>
        </div>
        <div class="heatmap-grid-2">${cards}</div>
      </div>`;
    };

    viewContent.innerHTML = `
      <div class="stats-meta">
        <span class="muted">Unified Photo Database · ${esc(syncParts.join(" "))}${isFallback ? " · click Analyze Overlap for exact unique, imported &amp; multiplicity stats (no Drive re-scan)" : ""}</span>
        <div class="chip-row">
          <button class="secondary icon-btn" type="button" data-trigger-scan="counts">Update Counts</button>
          <button class="secondary icon-btn" type="button" data-trigger-scan="curation">Analyze Overlap</button>
          <button class="icon-btn" type="button" data-trigger-scan="full">Scan Metadata &amp; Years</button>
        </div>
      </div>
      <section class="kpi-grid" aria-label="Unified photo database statistics">
        <div class="card">
          <div class="card-label">Unique Photos</div>
          <div class="card-value">${combinedUnique.toLocaleString()}</div>
          <div class="card-sub">Across Library &amp; Sources</div>
        </div>
        <div class="card">
          <div class="card-label">Imported (Library)</div>
          <div class="card-value">${importedUnique.toLocaleString()}</div>
          <div class="card-sub">${Number(canonZone?.totalFiles ?? data.totalFiles ?? 0).toLocaleString()} files · ${esc(formatBytes(canonZone?.totalBytes ?? data.totalBytes ?? 0))}</div>
        </div>
        <div class="card">
          <div class="card-label">Not Yet Imported</div>
          <div class="card-value">${unimportedUnique.toLocaleString()}</div>
          <div class="card-sub">${esc(formatBytes(overlap?.rawOnlyBytes || 0))} in Sources</div>
        </div>
        <div class="card">
          <div class="card-label">Library Duplicates</div>
          <div class="card-value">${libDupGroups.toLocaleString()}</div>
          <div class="card-sub">${libDupExtra ? `${libDupExtra.toLocaleString()} extra · ` : ""}${esc(formatBytes(canonMult?.extraBytes ?? canonZone?.duplicateExtraBytes ?? data.duplicateExtraBytes ?? 0))}</div>
        </div>
        <div class="card">
          <div class="card-label">Sources Duplicates</div>
          <div class="card-value">${stageDupGroups.toLocaleString()}</div>
          <div class="card-sub">${stageDupExtra ? `${stageDupExtra.toLocaleString()} extra · ` : ""}${esc(formatBytes(stageMult?.extraBytes ?? stageZone?.duplicateExtraBytes ?? 0))}</div>
        </div>
        <div class="card">
          <div class="card-label">With GPS (${esc(zoneLabel)})</div>
          <div class="card-value">${(data.hasGpsCount ?? 0).toLocaleString()}</div>
          <div class="card-sub">${gpsPct}% geotagged</div>
        </div>
      </section>
      ${sourcesCoverageHtml}
      ${multiplicityHtml}
      <section class="charts-stack">
        <div class="card">${yearHeadingHtml}<div id="statsYearChart">${renderColumnChartHtml(sortYearAsc(data.byYear), isFallback ? "Click Analyze Overlap (reads from Firestore, no Drive scan needed)" : "Run Scan Metadata & Years", { clickable: true, scale: state.yearChartScale })}</div></div>
        <div id="statsHeatmapSlot">${buildHeatmapHtml()}</div>
        <div class="charts-grid-2">
          <div class="card">${renderChartHeadingHtml("By Extension", data.byExtension)}${renderBarChartHtml(sortMapDesc(data.byExtension), "No data yet", { cols: 2, labelClass: "label-sm" })}</div>
          <div class="card">${renderChartHeadingHtml("By MIME Type", data.byMimeType)}${renderBarChartHtml(sortMapDesc(data.byMimeType), "No data yet", { cols: 2, labelClass: "label-md" })}</div>
        </div>
        <div class="card">${renderChartHeadingHtml("By Camera", cam.map)}${renderBarChartHtml(cam.map, "No camera EXIF reported", { cols: 4, labelClass: "label-lg", titles: cam.titles })}</div>
      </section>
      <div id="statsEventsLeaderboard">${buildEventsLeaderboardHtml()}</div>
      ${coverageHtml}`;

    const wireStatsEventControls = () => {
      document.getElementById("statsEventSort")?.addEventListener("change", (e) => {
        state.eventCuration.statsSortBy = e.target.value;
        const box = document.getElementById("statsEventsLeaderboard");
        if (box) {
          box.innerHTML = buildEventsLeaderboardHtml();
          wireStatsEventControls();
        }
      });
      document.getElementById("btnStatsMoreEvents")?.addEventListener("click", () => {
        state.eventCuration.statsLimit = state.eventCuration.statsLimit >= 50 ? 20 : 50;
        const box = document.getElementById("statsEventsLeaderboard");
        if (box) {
          box.innerHTML = buildEventsLeaderboardHtml();
          wireStatsEventControls();
        }
      });
      document.querySelectorAll("[data-stats-open-ev]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.files.filterParent = btn.dataset.statsOpenEv;
          state.files.filterYear = "";
          state.files.filterRole = "canonical";
          state.files.filterCuration = "";
          state.files.filterState = "all";
          switchTab("library");
        });
      });
      document.querySelectorAll("#statsEventsLeaderboard [data-jump-tab]").forEach((btn) => {
        btn.addEventListener("click", () => switchTab(btn.dataset.jumpTab));
      });
    };
    const wireHeatmapControls = () => {
      document.querySelectorAll("[data-hm-color]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.heatmapColorMode = btn.dataset.hmColor;
          const slot = document.getElementById("statsHeatmapSlot");
          if (slot) { slot.innerHTML = buildHeatmapHtml(); wireHeatmapControls(); }
        });
      });
      document.querySelectorAll("[data-hm-scale]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.heatmapScaleMode = btn.dataset.hmScale;
          const slot = document.getElementById("statsHeatmapSlot");
          if (slot) { slot.innerHTML = buildHeatmapHtml(); wireHeatmapControls(); }
        });
      });
      document.querySelectorAll("[data-hm-folder]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const fid = btn.dataset.hmFolder;
          if (!fid) return;
          state.files.filterParent = fid;
          state.files.filterYear = "";
          state.files.filterRole = "canonical";
          state.files.filterCuration = "";
          state.files.filterState = "all";
          switchTab("library");
        });
      });
    };
    wireHeatmapControls();
    wireStatsEventControls();

    viewContent.querySelectorAll("[data-trigger-scan]").forEach((btn) => {
      btn.addEventListener("click", () => triggerScanRequest(btn.dataset.triggerScan));
    });

    viewContent.querySelectorAll("[data-jump-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.evPreset;
        if (preset === "missing_geo") {
          state.eventCuration.filterGeo = "missing";
          state.eventCuration.filterPeople = "all";
          state.eventCuration.page = 1;
        } else if (preset === "missing_people") {
          state.eventCuration.filterPeople = "missing";
          state.eventCuration.filterGeo = "all";
          state.eventCuration.page = 1;
        }
        switchTab(btn.dataset.jumpTab);
      });
    });

    viewContent.querySelectorAll("[data-lib-year-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.library.yearSort = btn.dataset.libYearSort;
        drawLibraryView();
      });
    });

    viewContent.querySelectorAll("[data-lib-select-year]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.files.filterRole = state.activeZone;
        state.files.filterParent = "";
        state.files.filterYear = btn.dataset.libSelectYear;
        state.files.filterCuration = "";
        state.files.filterState = "all";
        loadFilesPage(false);
      });
    });

    viewContent.querySelectorAll("[data-open-event-folder]").forEach((card) => {
      card.addEventListener("click", () => {
        state.files.filterParent = card.dataset.openEventFolder;
        state.files.filterYear = "";
        state.files.filterRole = "canonical";
        state.files.filterCuration = "";
        state.files.filterState = "all";
        loadFilesPage(false);
      });
    });
    const wireYearJump = () => {
      viewContent.querySelectorAll("[data-jump-year]").forEach((col) => {
        col.addEventListener("click", () => {
          state.files.filterYear = col.dataset.jumpYear;
          state.files.filterParent = "";
          state.files.filterRole = state.activeZone;
          state.files.filterCuration = "";
          state.files.filterState = "all";
          switchTab("library");
        });
      });
    };
    wireYearJump();
    viewContent.querySelectorAll("[data-year-scale]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.yearChartScale = btn.dataset.yearScale === "log" ? "log" : "linear";
        try {
          localStorage.setItem("photo-gc-year-scale", state.yearChartScale);
        } catch (_e) {}
        viewContent.querySelectorAll("[data-year-scale]").forEach((b) => {
          b.classList.toggle("active", b.dataset.yearScale === state.yearChartScale);
        });
        const chartEl = document.getElementById("statsYearChart");
        if (chartEl) {
          chartEl.innerHTML = renderColumnChartHtml(
            sortYearAsc(data.byYear),
            isFallback ? "Click Analyze Overlap (reads from Firestore, no Drive scan needed)" : "Run Scan Metadata & Years",
            { clickable: true, scale: state.yearChartScale }
          );
          wireYearJump();
        }
      });
    });
  }

  // --- Tab 7: System (Scans / Roots & Bootstrap / Backup & Curation JSON / Events) ---

  function systemSubtabsHtml() {
    return `
      <div class="subtabs" role="tablist" aria-label="System sections">
        <button class="subtab-btn ${state.systemSubTab === "scans" ? "active" : ""}" type="button" data-sys-tab="scans">Scans &amp; Storage</button>
        <button class="subtab-btn ${state.systemSubTab === "roots" ? "active" : ""}" type="button" data-sys-tab="roots">Roots &amp; Curated Bootstrap</button>
        <button class="subtab-btn ${state.systemSubTab === "backup" ? "active" : ""}" type="button" data-sys-tab="backup">Curation &amp; Tombstone Backup</button>
        <button class="subtab-btn ${state.systemSubTab === "events" ? "active" : ""}" type="button" data-sys-tab="events">Events</button>
      </div>
      <div id="systemBody"></div>`;
  }

  function renderDbStatsPanelHtml(dbStats) {
    if (!dbStats) {
      return `
      <div class="panel">
        <div class="section-heading">
          <span>Firebase Database &amp; Storage</span>
          <button id="btnMeasureDbStats" class="secondary icon-btn" type="button">Measure DB &amp; Storage</button>
        </div>
        <p class="muted" style="font-size:0.82rem;">
          Click <strong>Measure DB &amp; Storage</strong> to run Firestore <code>count()</code> aggregations and measure Cloud Storage <code>thumbs/</code> usage (cached in <code>stats/database</code>).
        </p>
      </div>`;
    }

    const fs = dbStats.firestore || {};
    const cols = fs.collections || {};
    const fb = fs.filesBreakdown || {};
    const th = (dbStats.storage && dbStats.storage.thumbs) || {};
    const bf = dbStats.backfill || {};
    const presentCount = typeof fb.present === "number" ? fb.present : null;
    const readyCount = typeof fb.thumbsReady === "number" ? fb.thumbsReady : null;
    const errCount = typeof fb.thumbsError === "number" ? fb.thumbsError : null;
    const remainingEst =
      presentCount !== null && readyCount !== null && errCount !== null
        ? Math.max(0, presentCount - readyCount - errCount)
        : null;

    const colRows = Object.entries(cols)
      .filter(([, v]) => typeof v === "number")
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td style="text-align:right;" class="mono">${v.toLocaleString()}</td></tr>`)
      .join("");

    const measuredLabel = `${formatTimestamp(dbStats.measuredAt)}${dbStats.elapsedMs ? ` (${(dbStats.elapsedMs / 1000).toFixed(1)}s)` : ""}`;
    const avgThumbLabel = th.avgBytes ? formatBytes(th.avgBytes) : "—";
    const cursorStatus = bf.cursorId ? `In progress (cursor ${String(bf.cursorId).slice(0, 12)}…)` : "Idle / complete";

    return `
      <div class="panel">
        <div class="section-heading">
          <span>Firebase Database &amp; Storage</span>
          <button id="btnMeasureDbStats" class="secondary icon-btn" type="button">Refresh DB Stats</button>
        </div>
        <div class="muted" style="font-size:0.76rem;margin-bottom:0.7rem;">Measured ${esc(measuredLabel)} · cached in <code>stats/database</code></div>
        <div class="kpi-grid" style="margin-bottom:0.85rem;">
          <div class="card" style="padding:0.75rem;">
            <div class="card-label">Firestore Docs</div>
            <div class="card-value" style="font-size:1.25rem;">${Number(fs.totalDocs || 0).toLocaleString()}</div>
            <div class="card-sub">~${esc(formatBytes(fs.estimatedBytes || 0))} est. payload</div>
          </div>
          <div class="card" style="padding:0.75rem;">
            <div class="card-label">Thumbs Storage</div>
            <div class="card-value" style="font-size:1.25rem;">${esc(formatBytes(th.totalBytes || 0))}</div>
            <div class="card-sub">${Number(th.objectCount || 0).toLocaleString()} files · avg ${esc(avgThumbLabel)}</div>
          </div>
          <div class="card" style="padding:0.75rem;">
            <div class="card-label">Thumbs Ready</div>
            <div class="card-value" style="font-size:1.25rem;">${readyCount !== null ? readyCount.toLocaleString() : "—"}</div>
            <div class="card-sub">${errCount !== null ? `${errCount.toLocaleString()} errors` : "—"}</div>
          </div>
          <div class="card" style="padding:0.75rem;">
            <div class="card-label">Not Yet Thumbed</div>
            <div class="card-value" style="font-size:1.25rem;">${remainingEst !== null ? remainingEst.toLocaleString() : "—"}</div>
            <div class="card-sub">${esc(presentCount !== null ? `of ${presentCount.toLocaleString()} present` : "")}</div>
          </div>
        </div>
        <div class="kv-grid" style="margin-bottom:0.7rem;">
          <div class="kv-key">Storage Bucket</div><div class="kv-val mono">${esc((dbStats.storage && dbStats.storage.bucket) || "—")}</div>
          <div class="kv-key">Backfill Cursor</div><div class="kv-val mono">${esc(cursorStatus)}</div>
          <div class="kv-key">Files w/ GPS</div><div class="kv-val mono">${typeof fb.hasGps === "number" ? fb.hasGps.toLocaleString() : "—"}</div>
          <div class="kv-key">Quarantined / Purged</div><div class="kv-val mono">${typeof fb.quarantined === "number" ? fb.quarantined.toLocaleString() : "—"} / ${typeof fb.purged === "number" ? fb.purged.toLocaleString() : "—"}</div>
        </div>
        <details>
          <summary class="muted" style="font-size:0.78rem;cursor:pointer;">Firestore document counts by collection</summary>
          <div class="table-wrap" style="margin-top:0.5rem;">
            <table>
              <thead><tr><th>Collection</th><th style="text-align:right;">Documents</th></tr></thead>
              <tbody>${colRows}</tbody>
            </table>
          </div>
        </details>
      </div>`;
  }

  async function renderSystemScansInto(container) {
    container.innerHTML = `<p class="muted">Loading scan history…</p>`;
    const activeRootId = state.activeScanRootId || state.roots[0]?.rootId || "primary";
    const [roots, runs, reqs, dbStats, syncState] = await Promise.all([
      state.roots.length ? state.roots : catalog.fetchScanRoots(),
      catalog.fetchScanRuns(20),
      catalog.fetchScanRequests(10).catch(() => []),
      state.dbStats ? Promise.resolve(state.dbStats) : catalog.fetchDatabaseStats().catch(() => null),
      catalog.fetchSyncState(activeRootId).catch(() => ({})),
    ]);
    state.roots = roots;
    state.runs = runs;
    if (dbStats) state.dbStats = dbStats;
    syncRootSelector();

    const bgEnabled = syncState?.autoBackgroundEnabled === true;
    const dailyEnabled = syncState?.autoDailyEnabled === true;
    const queueLen = Array.isArray(syncState?.scanQueue) ? syncState.scanQueue.length : 0;
    const lockActive = Boolean(
      syncState?.scanLock && Number(syncState.scanLock.expiresAtMs || 0) > Date.now()
    );
    const bgStatusBadge = lockActive
      ? `<span class="badge warn">Running now</span>`
      : bgEnabled && queueLen > 0
      ? `<span class="badge info">Queued · ${queueLen.toLocaleString()} folders left</span>`
      : bgEnabled
      ? `<span class="badge ok">Enabled · idle</span>`
      : queueLen > 0
      ? `<span class="badge warn">Paused · ${queueLen.toLocaleString()} folders left</span>`
      : `<span class="badge muted">Off</span>`;

    const stalePending = reqs.filter((q) => q.status === "pending");
    const staleHtml = stalePending.length
      ? `<div class="banner warn" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
           <span>${stalePending.length} old queued request${stalePending.length === 1 ? "" : "s"} left over from v0.7.0.</span>
           <button id="btnClearStaleReqs" class="secondary icon-btn" type="button">Clear stale queue</button>
         </div>`
      : "";

    const runsHtml = runs
      .map((r) => {
        const prog =
          r.status === "running" && r.progress
            ? `<div class="progress-track" style="margin-top:0.35rem;"><div class="progress-fill" style="width:${Math.max(2, Math.min(100, Number(r.progress.percent) || 0))}%;"></div></div>
               <div class="muted" style="font-size:0.74rem;">${esc(r.progress.message || "")} (${esc(r.progress.percent ?? 0)}%)</div>`
            : "";
        return `
        <div class="item-card">
          <div class="item-row">
            <span class="mono">${esc(r.runId)} <span class="muted">(${esc(r.rootId || "primary")})</span></span>
            <div class="chip-row">${r.trigger === "scheduler" ? `<span class="badge muted">auto</span> ` : ""}<span class="badge info">${esc(r.mode)}</span> ${stateBadge(r.status)}</div>
          </div>
          <div class="muted" style="font-size:0.78rem;">${esc(formatTimestamp(r.startedAt))} &middot; v${esc(r.scannerVersion)}</div>
          ${prog}
          ${r.summary ? renderSummaryChipsHtml(r.summary) : ""}
        </div>`;
      })
      .join("");

    container.innerHTML = `
      <div class="panel">
        <div class="section-heading">Session &amp; Architecture</div>
        <div class="kv-grid">
          <div class="kv-key">Session Usage</div><div id="sysSessionUsage" class="kv-val mono">${usage.reads} read${usage.reads === 1 ? "" : "s"} · ${usage.writes} write${usage.writes === 1 ? "" : "s"}</div>
          <div class="kv-key">Signed in as</div><div class="kv-val">${esc(auth.currentUser?.email || "—")}</div>
          <div class="kv-key">Active Scan Root</div><div class="kv-val mono">${esc(state.activeScanRootId)}</div>
          <div class="kv-key">Frontend</div><div class="kv-val">Zero-build ES Modules · Light/Dark Theme · Firebase Blaze</div>
        </div>
      </div>

      ${renderDbStatsPanelHtml(state.dbStats)}

      <div class="panel">
        <div class="section-heading" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
          <span>Background Auto-Scan (Cloud Scheduler)</span>
          ${bgStatusBadge}
        </div>
        <p class="muted" style="font-size:0.82rem;margin:0 0 0.65rem;">
          When enabled, <code>scheduledMetadataScan</code> checks every 10 minutes and automatically resumes queued metadata batches (up to 12,000 writes / 6 min each) even when your browser is closed. Idle checks cost 1 Firestore read per root.
        </p>
        <div class="chip-row" style="gap:1rem;align-items:center;">
          <label style="display:inline-flex;align-items:center;gap:0.4rem;font-size:0.84rem;cursor:pointer;">
            <input id="chkBgAutoScan" type="checkbox" ${bgEnabled ? "checked" : ""} />
            Auto-continue queued scans in background (${esc(activeRootId)})
          </label>
          <label style="display:inline-flex;align-items:center;gap:0.4rem;font-size:0.84rem;cursor:pointer;">
            <input id="chkBgDailyScan" type="checkbox" ${dailyEnabled ? "checked" : ""} ${bgEnabled ? "" : "disabled"} />
            Daily incremental pass (24h, skips unchanged folders)
          </label>
        </div>
      </div>

      <div class="panel">
        <div class="section-heading">Native Drive Scanner &amp; Curation Analyzer (Cloud Functions)</div>
        <div class="chip-row" style="margin-bottom:0.65rem;">
          <button class="secondary" type="button" data-trigger-scan="counts">Update Counts</button>
          <button type="button" data-trigger-scan="full">Scan Metadata &amp; Tombstones</button>
          <button class="secondary" type="button" data-trigger-scan="full-auto">Scan Metadata (Auto)</button>
          <button class="secondary" type="button" data-trigger-scan="curation">Analyze Duplicates &amp; Bursts</button>
          <button class="secondary" type="button" data-trigger-scan="thumbnails">Generate Thumbnails (500)</button>
          <button type="button" data-trigger-scan="thumbnails-auto">Generate All Remaining (Auto)</button>
        </div>
        <details>
          <summary class="muted" style="font-size:0.78rem;cursor:pointer;">CLI commands for 100k+ bulk offline imports &amp; export manifests</summary>
          <pre class="json-box" style="margin-top:0.45rem;">PYTHONPATH=src .venv/bin/python -m photo_gc scan --root-id curated --role canonical --root-folder-id &lt;CURATED_ID&gt; --write-firestore
PYTHONPATH=src .venv/bin/python -m photo_gc apply-ops --root-folder-id &lt;FOLDER_ID&gt; --execute
PYTHONPATH=src .venv/bin/python -m photo_gc export-manifest --profile icloud --output icloud-manifest.json</pre>
        </details>
      </div>

      ${staleHtml}
      <div class="section-heading">Scan Run History</div>
      <div class="list-stack">${runsHtml || `<div class="panel muted">No scan runs yet.</div>`}</div>`;

    container.querySelectorAll("[data-trigger-scan]").forEach((btn) => {
      btn.addEventListener("click", () => triggerScanRequest(btn.dataset.triggerScan));
    });
    const chkBgAuto = document.getElementById("chkBgAutoScan");
    const chkBgDaily = document.getElementById("chkBgDailyScan");
    const saveBgConfig = async () => {
      const nextAuto = Boolean(chkBgAuto && chkBgAuto.checked);
      const nextDaily = Boolean(chkBgDaily && chkBgDaily.checked);
      if (chkBgDaily) chkBgDaily.disabled = !nextAuto;
      try {
        await catalog.setBackgroundScanConfig(activeRootId, {
          autoBackgroundEnabled: nextAuto,
          autoDailyEnabled: nextAuto ? nextDaily : false,
        });
        showScanNotice(
          nextAuto
            ? `<span><strong>Background auto-scan enabled (${esc(activeRootId)})</strong> — Cloud Scheduler resumes every 10 min even when closed.</span>`
            : `<span>Background auto-scan disabled (${esc(activeRootId)}).</span>`,
          nextAuto ? "ok" : "warn"
        );
        await renderSystemScansInto(container);
      } catch (err) {
        showScanNotice(`<span>Could not update background scan setting: ${esc(err.message)}</span>`, "err");
      }
    };
    chkBgAuto?.addEventListener("change", saveBgConfig);
    chkBgDaily?.addEventListener("change", saveBgConfig);
    document.getElementById("btnMeasureDbStats")?.addEventListener("click", async (e) => {
      const measureBtn = e.currentTarget;
      measureBtn.disabled = true;
      measureBtn.textContent = "Measuring…";
      try {
        const fresh = await catalog.refreshDatabaseStats();
        state.dbStats = fresh;
        showScanNotice(
          `<span><strong>DB stats updated</strong> · ${Number(fresh.firestore?.totalDocs || 0).toLocaleString()} Firestore docs · ${esc(formatBytes(fresh.storage?.thumbs?.totalBytes || 0))} thumbnails</span>`,
          "ok"
        );
        await renderSystemScansInto(container);
      } catch (err) {
        showScanNotice(`<span>Could not measure DB stats: ${esc(err.message)}</span>`, "err");
        measureBtn.disabled = false;
      }
    });
    document.getElementById("btnClearStaleReqs")?.addEventListener("click", async (e) => {
      e.currentTarget.disabled = true;
      const n = await catalog.clearStaleScanRequests();
      showScanNotice(`<span>Cleared ${n} stale queued request${n === 1 ? "" : "s"}.</span>`, "ok");
      await renderSystemScansInto(container);
    });
  }

  async function renderSystemRootsInto(container) {
    container.innerHTML = `<p class="muted">Loading scan roots…</p>`;
    const roots = await catalog.fetchScanRoots();
    state.roots = roots;
    syncRootSelector();

    const hasCurated = roots.some((r) => r.role === "canonical" || (r.rootId || r.id) === "curated");

    const rootsCards = roots
      .map((r) => {
        const rid = r.rootId || r.id;
        const curRole = r.role || "staging";
        return `
          <div class="panel">
            <div class="item-row" style="margin-bottom:0.5rem;">
              <div class="chip-row" style="align-items:center;">
                <strong>${esc(r.label || rid)}</strong>
                ${roleBadge(curRole)}
                <span class="badge ${r.enabled !== false ? "ok" : "muted"}">${r.enabled !== false ? "enabled" : "disabled"}</span>
              </div>
              <div class="chip-row" style="align-items:center;">
                <select data-root-role-sel="${esc(rid)}" style="padding:0.25rem 0.5rem;font-size:0.78rem;">
                  <option value="canonical" ${curRole === "canonical" ? "selected" : ""}>Role: Curated (canonical)</option>
                  <option value="staging" ${curRole === "staging" ? "selected" : ""}>Role: RAW (staging)</option>
                  <option value="quarantine" ${curRole === "quarantine" ? "selected" : ""}>Role: Quarantine</option>
                </select>
                <button type="button" class="secondary icon-btn" data-scan-this-root="${esc(rid)}">Set Active Scan Target</button>
              </div>
            </div>
            <div class="kv-grid" style="margin-bottom:0.6rem;">
              <div class="kv-key">Root ID</div><div class="kv-val mono">${esc(rid)}</div>
              <div class="kv-key">Drive Folder ID</div><div class="kv-val mono">${esc(r.driveFolderId || r.config?.driveFolderId || "—")}</div>
              <div class="kv-key">Config Hash</div><div class="kv-val mono">${esc(r.configHash || "—")}</div>
            </div>
            <details>
              <summary class="muted" style="font-size:0.76rem;cursor:pointer;">Reproducibility Config</summary>
              <pre class="json-box" style="margin-top:0.4rem;">${esc(JSON.stringify(r.config || {}, null, 2))}</pre>
            </details>
          </div>`;
      })
      .join("");

    container.innerHTML = `
      <div class="panel">
        <div class="section-heading">Bootstrap or Update Scan Root (ADR-0008)</div>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.65rem;">
          Share your new <strong>Curated (/photo)</strong> Google Drive folder with <code>indexer@photo-gc.iam.gserviceaccount.com</code> (Viewer) and <code>kreier.sync@gmail.com</code> (Editor), then register it below as <code>curated</code> (<code>canonical</code>). Keep your existing <code>RAW</code> root (with frozen <code>raw/ds216</code>) as <code>staging</code>. Synology DS216+II Cloud Sync can be bound to the Curated folder whenever you are ready.
        </p>
        <form id="bootstrapRootForm" class="form-stack">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0.55rem;">
            <div class="form-field">
              <label for="rootIdInput">Root ID</label>
              <input id="rootIdInput" type="text" value="${hasCurated ? "" : "curated"}" placeholder="curated" required />
            </div>
            <div class="form-field">
              <label for="rootLabelInput">Display Label</label>
              <input id="rootLabelInput" type="text" value="${hasCurated ? "" : "Curated Photo Archive (/photo)"}" placeholder="Curated Photo Archive" required />
            </div>
            <div class="form-field">
              <label for="rootRoleInput">Preservation Role</label>
              <select id="rootRoleInput">
                <option value="canonical">canonical (Curated / DS216+II Origin of Truth)</option>
                <option value="staging">staging (RAW Intake / Historical)</option>
                <option value="quarantine">quarantine</option>
              </select>
            </div>
          </div>
          <div class="form-field">
            <label for="rootDriveIdInput">Google Drive Folder ID</label>
            <input id="rootDriveIdInput" type="text" placeholder="Paste Google Drive folder ID from folder URL…" required />
          </div>
          <div class="item-row">
            <button type="submit">Save Scan Root</button>
            <span id="rootSaveMsg" class="muted" style="font-size:0.78rem;"></span>
          </div>
        </form>
      </div>
      ${rootsCards || `<div class="panel muted">No scan roots registered yet.</div>`}`;

    document.getElementById("bootstrapRootForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("rootSaveMsg");
      msg.textContent = "Saving…";
      try {
        const doc = await catalog.upsertScanRoot({
          rootId: document.getElementById("rootIdInput").value,
          label: document.getElementById("rootLabelInput").value,
          role: document.getElementById("rootRoleInput").value,
          driveFolderId: document.getElementById("rootDriveIdInput").value,
        });
        state.activeScanRootId = doc.rootId;
        showScanNotice(`<span>Saved scan root <strong>${esc(doc.label)}</strong> (${esc(doc.role)}). You can now run Update Counts or Scan Metadata on it.</span>`, "ok");
        await renderSystemRootsInto(container);
      } catch (err) {
        msg.textContent = `Error: ${err.message}`;
      }
    });

    container.querySelectorAll("[data-root-role-sel]").forEach((sel) => {
      sel.addEventListener("change", async (e) => {
        const rid = sel.dataset.rootRoleSel;
        await catalog.setScanRootRole(rid, e.target.value);
        showScanNotice(`<span>Updated root <strong>${esc(rid)}</strong> role to <strong>${esc(e.target.value)}</strong>.</span>`, "ok");
        await renderSystemRootsInto(container);
      });
    });

    container.querySelectorAll("[data-scan-this-root]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeScanRootId = btn.dataset.scanThisRoot;
        syncRootSelector();
        showScanNotice(`<span>Active scan target switched to <strong>${esc(state.activeScanRootId)}</strong>.</span>`, "ok");
      });
    });
  }

  async function renderSystemBackupInto(container) {
    container.innerHTML = `
      <div class="panel">
        <div class="section-heading">Portable Curation &amp; Tombstone Backup (.json)</div>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.65rem;">
          Inspired by <code>kreier/bilder</code>: export all human curation decisions (Picks, Rejects, 5-Star Ratings, Tags, Manual Overrides, Burst Stacks, and Deletion Tombstones) as a compact JSON file keyed by <code>sha256</code> and <code>driveFileId</code>. Keep a copy in <code>_photo-gc/</code> on your DS216+II NAS for complete disaster recovery.
        </p>
        <div class="chip-row">
          <button type="button" id="btnExportCurationJson">Download Curation &amp; Tombstones (.json)</button>
        </div>
      </div>

      <div class="panel">
        <div class="section-heading">SQLite Catalog Snapshot (<code>library/data/catalog.sqlite</code> — ADR-0011)</div>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.55rem;">
          Single-writer read-only SQLite snapshot (~35–55 MB for 187k files / 108.8k unique SHA-256) with 32-byte binary hashes, <code>dhash</code> perceptual similarity bands (for catching WhatsApp / Viber downscaled copies &amp; stripped-GPS re-encodes), and permanent <code>decisions</code> / <code>transfers</code> history.
        </p>
        <div class="chip-row" style="margin-bottom:0.5rem;">
          <button type="button" class="secondary icon-btn" id="btnCheckSqliteStatus">Check Drive Snapshot</button>
          <span id="sqliteStatusText" class="muted" style="font-size:0.78rem;">Not checked yet</span>
        </div>
        <pre class="json-box" style="font-size:0.72rem;"># 1. Compute 64-bit dHash from existing WebP thumbs (0 Drive downloads)
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json node functions/compute_dhash.js --out dhash.jsonl
# 2. Build clean snapshot + similarity summary + upload to library/data/catalog.sqlite
PYTHONPATH=src .venv/bin/python scripts/build_catalog_sqlite.py --service-account service-account.json --dhash-file dhash.jsonl --analyze --upload</pre>
      </div>

      <div class="panel">
        <div class="section-heading">Restore / Import Curation Snapshot</div>
        <p class="muted" style="font-size:0.82rem;margin-bottom:0.65rem;">
          Restores tombstones, burst stacks, and file curation (matching by <code>driveFileId</code> first, then exact <code>sha256</code> even if files were moved or re-indexed).
        </p>
        <div class="chip-row" style="align-items:center;">
          <input type="file" id="importCurationFile" accept="application/json,.json" />
          <button type="button" class="secondary" id="btnImportCurationJson">Import JSON</button>
          <span id="importCurationMsg" class="muted" style="font-size:0.78rem;"></span>
        </div>
      </div>`;

    document.getElementById("btnExportCurationJson")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "Building snapshot…";
      try {
        const snap = await catalog.exportCurationSnapshot({});
        const stamp = new Date().toISOString().slice(0, 10);
        downloadJsonFile(`photo-gc-curation-${stamp}.json`, snap);
        showScanNotice(
          `<span>Exported ${snap.counts.curatedFiles} curated files, ${snap.counts.stacks} burst stacks, and ${snap.counts.tombstones} tombstones.</span>`,
          "ok"
        );
      } catch (err) {
        showScanNotice(`<span>Export failed: ${esc(err.message)}</span>`, "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Download Curation & Tombstones (.json)";
      }
    });

    document.getElementById("btnCheckSqliteStatus")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const out = document.getElementById("sqliteStatusText");
      btn.disabled = true;
      if (out) out.textContent = "Checking library/data/catalog.sqlite on Google Drive…";
      try {
        const res = await catalog.getSqliteCatalogStatus();
        if (out) {
          out.textContent = res.found
            ? `Found (${formatBytes(res.sizeBytes)}) · updated ${formatTimestamp(res.modifiedTime)} · ${res.canEdit ? "SA can overwrite ✓" : "SA read-only ✗"} · id: ${res.fileId}`
            : `Not found: ${res.reason || "missing"}`;
        }
      } catch (err) {
        if (out) out.textContent = `Check failed: ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("btnImportCurationJson")?.addEventListener("click", async () => {
      const fileInput = document.getElementById("importCurationFile");
      const msg = document.getElementById("importCurationMsg");
      const file = fileInput?.files?.[0];
      if (!file) {
        msg.textContent = "Choose a .json backup file first.";
        return;
      }
      msg.textContent = "Importing…";
      try {
        const parsed = JSON.parse(await file.text());
        const res = await catalog.importCurationSnapshot(parsed);
        msg.textContent = `Restored ${res.matchedFiles} files, ${res.stacksRestored} stacks, ${res.tombstonesRestored} tombstones.`;
      } catch (err) {
        msg.textContent = `Error: ${err.message}`;
      }
    });
  }

  async function loadEventsInto(container, append = false) {
    if (!append) {
      state.events.items = [];
      state.events.cursor = null;
    }
    const res = await catalog.fetchEvents({
      eventType: state.events.filterType,
      cursor: append ? state.events.cursor : null,
      pageSize: 50,
    });
    state.events.items = append ? state.events.items.concat(res.items) : res.items;
    state.events.cursor = res.nextCursor;

    const types = [
      "all",
      "previously_deleted_reappearance",
      "op_promote_completed",
      "op_quarantine_completed",
      "op_purge_quarantined_completed",
      "op_mark_deleted_completed",
      "op_revert_completed",
      "op_move_completed",
      "op_rename_completed",
      "file_discovered",
      "file_moved",
      "file_modified",
      "file_missing",
      "file_restored",
      "finding_created",
      "hash_conflict",
    ];
    const opts = types
      .map(
        (t) =>
          `<option value="${esc(t)}" ${state.events.filterType === t ? "selected" : ""}>${t === "all" ? "All event types" : t}</option>`
      )
      .join("");

    const itemsHtml = state.events.items
      .map((e) => {
        const isFile = e.entityType === "file" && e.eventType !== "hash_conflict";
        const target = isFile
          ? `<button class="link-btn mono" data-ev-file="${esc(e.entityId)}">${esc(e.relPath || e.entityId)}</button>`
          : `<span class="mono">${esc(e.relPath || e.entityId)}</span>`;
        const badgeCls =
          e.eventType === "previously_deleted_reappearance" || e.eventType.includes("purge")
            ? "err"
            : "info";
        return `
          <div class="item-card">
            <div class="item-row">
              <div class="chip-row"><span class="badge ${badgeCls}">${esc(e.eventType)}</span> <span class="muted mono" style="font-size:0.72rem;">#${esc(e.seq)}</span></div>
              <span class="muted" style="font-size:0.75rem;">${esc(formatTimestamp(e.occurredAt))}</span>
            </div>
            <div>${target}</div>
          </div>`;
      })
      .join("");

    container.innerHTML = `
      <div class="toolbar">
        <select id="eventTypeFilter">${opts}</select>
        <span class="muted" style="font-size:0.8rem;">Showing ${state.events.items.length} loaded</span>
      </div>
      <div class="list-stack">${itemsHtml || `<div class="panel muted">No events found.</div>`}</div>
      ${state.events.cursor ? `<div class="pager"><button id="loadMoreEvents" class="secondary">Load next 50</button></div>` : ""}`;

    document.getElementById("eventTypeFilter")?.addEventListener("change", (e) => {
      state.events.filterType = e.target.value;
      loadEventsInto(container, false);
    });
    container.querySelectorAll("[data-ev-file]").forEach((btn) => {
      btn.addEventListener("click", () => showFileDetail(btn.dataset.evFile));
    });
    document.getElementById("loadMoreEvents")?.addEventListener("click", () => loadEventsInto(container, true));
  }

  async function renderSystem() {
    viewContent.innerHTML = systemSubtabsHtml();
    viewContent.querySelectorAll("[data-sys-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.systemSubTab = btn.dataset.sysTab;
        syncHistoryState();
        renderSystem();
      });
    });
    const body = document.getElementById("systemBody");
    if (state.systemSubTab === "events") await loadEventsInto(body, false);
    else if (state.systemSubTab === "roots") await renderSystemRootsInto(body);
    else if (state.systemSubTab === "backup") await renderSystemBackupInto(body);
    else await renderSystemScansInto(body);
  }

  // --- Tab Routing & Browser History (Back / Forward) ---

  const tabRenderers = {
    library: renderLibrary,
    folders: renderFolders,
    events: renderEventCuration,
    import: renderImportTab,
    review: renderReview,
    exports: renderExports,
    places: renderPlaces,
    stats: renderStats,
    system: renderSystem,
  };

  let applyingPopState = false;

  function currentHistorySnapshot() {
    return {
      tab: state.activeTab,
      reviewSubTab: state.reviewSubTab,
      systemSubTab: state.systemSubTab,
      filterYear: state.files.filterYear || "",
      filterParent: state.files.filterParent || "",
    };
  }

  function syncHistoryState({ replace = false } = {}) {
    if (applyingPopState || typeof window === "undefined" || !window.history) return;
    const snap = currentHistorySnapshot();
    const hash = buildRouteHash(snap);
    if (replace) {
      window.history.replaceState(snap, "", hash);
      return;
    }
    if (window.location.hash !== hash) {
      window.history.pushState(snap, "", hash);
    }
  }

  async function switchTab(tab, { skipHistory = false, replaceHistory = false } = {}) {
    if (state.activeTab === "places" && tab !== "places") {
      destroyLocationsMap();
    }
    state.activeTab = tabRenderers[tab] ? tab : "library";
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === state.activeTab);
    });
    if (!skipHistory) {
      syncHistoryState({ replace: replaceHistory });
    }
    try {
      await tabRenderers[state.activeTab]();
    } catch (err) {
      viewContent.innerHTML = `<div class="banner err">Failed to load ${esc(state.activeTab)}: ${esc(err.message)}</div>`;
    }
  }

  // Honor initial URL hash (e.g. `#/events`, `#/import`, `#/review/duplicates`).
  const initialRoute = parseRouteHash(window.location.hash);
  if (initialRoute) {
    state.activeTab = initialRoute.tab;
    if (initialRoute.reviewSubTab) state.reviewSubTab = initialRoute.reviewSubTab;
    if (initialRoute.systemSubTab) state.systemSubTab = initialRoute.systemSubTab;
    if (initialRoute.filterYear) state.files.filterYear = initialRoute.filterYear;
    if (initialRoute.filterParent) state.files.filterParent = initialRoute.filterParent;
  }

  window.addEventListener("popstate", (ev) => {
    // If a lightbox or inspector drawer is open, close it first instead of leaving the app.
    if (lightbox.isOpen()) {
      lightbox.close();
      return;
    }
    if (!drawerBackdrop.classList.contains("hidden")) {
      closeDrawer();
      return;
    }
    const route = (ev.state && ev.state.tab ? ev.state : null) || parseRouteHash(window.location.hash) || { tab: "library" };
    if (!state.authorized) return;
    applyingPopState = true;
    try {
      if (route.reviewSubTab) state.reviewSubTab = route.reviewSubTab;
      if (route.systemSubTab) state.systemSubTab = route.systemSubTab;
      if (route.tab === "library") {
        state.files.filterYear = route.filterYear || "";
        state.files.filterParent = route.filterParent || "";
      }
      switchTab(route.tab, { skipHistory: true });
    } finally {
      applyingPopState = false;
    }
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  auth.onAuthStateChanged(async (user) => {
    if (!user) {
      state.authorized = false;
      userEmailEl.textContent = "";
      authBtn.textContent = "Sign in";
      authBtn.classList.remove("secondary");
      authNotice.classList.add("hidden");
      workspace.classList.add("hidden");
      publicDashboard.classList.remove("hidden");
      lightbox.close();
      stopActiveScanListener();
      destroyLocationsMap();
      return;
    }

    userEmailEl.textContent = user.email || "";
    authBtn.textContent = "Sign out";
    authBtn.classList.add("secondary");

    try {
      await catalog.checkAuthorized();
      state.authorized = true;
      state.roots = await catalog.fetchScanRoots().catch(() => []);
      state.zoneStats = await catalog.fetchZoneStats().catch(() => null);
      syncRootSelector();
      authNotice.classList.add("hidden");
      publicDashboard.classList.add("hidden");
      workspace.classList.remove("hidden");
      updateReviewBadge();
      startActiveScanListener();
      switchTab(state.activeTab, { replaceHistory: true });
    } catch (_err) {
      state.authorized = false;
      workspace.classList.add("hidden");
      publicDashboard.classList.remove("hidden");
      authNotice.className = "banner warn";
      authNotice.textContent = `Signed in as ${user.email}, but this account is not allowlisted to manage the photo library.`;
      authNotice.classList.remove("hidden");
    }
  });

  authBtn.addEventListener("click", () => {
    if (auth.currentUser) {
      auth.signOut();
    } else {
      const provider = new firebase.auth.GoogleAuthProvider();
      auth.signInWithPopup(provider).catch((err) => {
        authNotice.className = "banner err";
        authNotice.textContent = `Sign-in error: ${err.message}`;
        authNotice.classList.remove("hidden");
      });
    }
  });

  loadPublicDashboard();
});
