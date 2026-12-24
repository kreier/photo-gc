(function () {
  "use strict";

  const { APP_VERSION, CatalogClient, formatBytes, formatTimestamp, parseTagList } = window.PhotoGcCatalog;

  function esc(val) {
    return String(val ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function stateBadge(state) {
    const s = String(state || "unknown").toLowerCase();
    let cls = "muted";
    if (s === "present" || s === "completed" || s === "active" || s === "classified" || s === "approved") cls = "ok";
    else if (s === "partial" || s === "paused" || s === "current" || s === "quarantined" || s === "pending" || s === "running") cls = "warn";
    else if (s === "missing" || s === "failed" || s === "trashed" || s === "cancelled") cls = "err";
    return `<span class="badge ${cls}">${esc(s)}</span>`;
  }

  function shortenCameraName(name) {
    let s = String(name || "");
    // Strip Unicode replacement / non-printable control characters and trailing EXIF garbage.
    const badIdx = s.search(/[\uFFFD\x00-\x1F\x7F]/);
    if (badIdx >= 0) {
      s = s.slice(0, badIdx);
    }
    s = s.replace(/\s+/g, " ").trim();
    if (!s) return "unknown";

    // Shorten verbose manufacturer prefixes (including truncated EXIF strings).
    s = s.replace(/^CASIO\s+COMPUTER(?:\s+CO\.?,?\s*L(?:T(?:D\.?)?)?)?\s*/i, "CASIO ");
    s = s.replace(/^PENTAX\s+Corporation\s*/i, "PENTAX ");
    s = s.replace(/^OLYMPUS\s+(?:IMAGING\s+CORP\.?|OPTICAL\s+CO\.?,?\s*L(?:T(?:D\.?)?)?|CORPORATION)\s*/i, "OLYMPUS ");
    s = s.replace(/^EASTMAN\s+KODAK\s+COMPANY\s*/i, "KODAK ");
    s = s.replace(/^NIKON\s+CORPORATION\s*/i, "NIKON ");
    s = s.replace(/^SANYO\s+Electric\s+Co\.?,?\s*Ltd\.?\s*/i, "SANYO ");
    s = s.replace(/^samsung\b/i, "Samsung");
    s = s.replace(/\s+/g, " ").trim();

    // Collapse duplicated leading brand token (e.g., "PENTAX PENTAX Optio S" -> "PENTAX Optio S").
    s = s.replace(/^([A-Za-z0-9-]+)\s+\1\b\s*/i, "$1 ");

    return s.replace(/\s+/g, " ").trim() || "unknown";
  }

  function normalizeCameraMap(obj) {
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

  function renderBarChartHtml(mapObj, emptyText = "No data yet", { cols = 1, labelClass = "", titles = null } = {}) {
    const entries = Object.entries(mapObj || {});
    if (!entries.length) {
      return `<p class="muted" style="font-size:0.84rem;">${esc(emptyText)}</p>`;
    }
    const maxVal = Math.max(...entries.map(([, v]) => Number(v) || 0), 1);
    const listCls = cols === 3 ? "bar-list cols-3" : cols === 2 ? "bar-list cols-2" : "bar-list";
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

  function renderColumnChartHtml(mapObj, emptyText = "No data yet") {
    const entries = Object.entries(mapObj || {});
    if (!entries.length) {
      return `<p class="muted" style="font-size:0.84rem;">${esc(emptyText)}</p>`;
    }
    const maxVal = Math.max(...entries.map(([, v]) => Number(v) || 0), 1);
    return `<div class="col-chart">${entries
      .map(([k, v], idx) => {
        const count = Number(v) || 0;
        const pct = Math.max(2, Math.round((count / maxVal) * 100));
        const yearNum = /^\d{4}$/.test(k) ? Number(k) : null;
        const nextKey = idx < entries.length - 1 ? entries[idx + 1][0] : null;
        const nextYearNum = nextKey && /^\d{4}$/.test(nextKey) ? Number(nextKey) : null;

        // Show labels on all pre-1958 years, "unknown", and even years from 1958 onward.
        const showLabel = yearNum === null || yearNum < 1958 || yearNum % 2 === 0;
        // Add extra spacing after early sparse years when there is a multi-year gap before the next column.
        const hasGap = yearNum !== null && nextYearNum !== null && nextYearNum - yearNum > 1;
        const cls = hasGap ? "col-item has-gap" : "col-item";

        return `
          <div class="${cls}" title="${esc(k)}: ${count.toLocaleString()}">
            <div class="col-tooltip">${esc(k)}: ${count.toLocaleString()}</div>
            <div class="col-count">${showLabel ? count.toLocaleString() : ""}</div>
            <div class="col-track"><div class="col-fill" style="height:${pct}%"></div></div>
            <div class="col-label">${showLabel ? esc(k) : ""}</div>
          </div>`;
      })
      .join("")}</div>`;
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
    const badge = count > 0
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

  function sortMapDesc(obj) {
    return Object.fromEntries(
      Object.entries(obj || {}).sort((a, b) => Number(b[1]) - Number(a[1]))
    );
  }

  function sortYearAsc(obj) {
    return Object.fromEntries(
      Object.entries(obj || {}).sort((a, b) => {
        if (a[0] === "unknown") return 1;
        if (b[0] === "unknown") return -1;
        return a[0].localeCompare(b[0]);
      })
    );
  }

  function hasYearData(stats) {
    const years = Object.keys(stats?.byYear || {}).filter((y) => y && y !== "unknown");
    return years.length > 0;
  }

  document.addEventListener("DOMContentLoaded", () => {
    const appVersionEl = document.getElementById("appVersion");
    const footerVersionEl = document.getElementById("footerVersion");
    if (appVersionEl) appVersionEl.textContent = `v${APP_VERSION}`;
    if (footerVersionEl) footerVersionEl.textContent = `photo-gc v${APP_VERSION}`;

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
    const btnQuickRefresh = document.getElementById("btnQuickRefresh");
    const btnQuickCounts = document.getElementById("btnQuickCounts");
    const btnQuickFull = document.getElementById("btnQuickFull");
    const drawerBackdrop = document.getElementById("drawerBackdrop");
    const drawerTitle = document.getElementById("drawerTitle");
    const drawerBody = document.getElementById("drawerBody");
    const drawerClose = document.getElementById("drawerClose");

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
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
    const functions = typeof firebase.app().functions === "function"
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
          sysUsage.textContent =
            `${reads} read${reads === 1 ? "" : "s"} · ${writes} write${writes === 1 ? "" : "s"}`;
        }
      },
      { storage, functions }
    );

    const state = {
      authorized: false,
      activeTab: "library",
      reviewSubTab: "duplicates",
      systemSubTab: "scans",
      stats: null,
      dbStats: null,
      thumbAutoRunning: false,
      thumbStopRequested: false,
      folders: [],
      roots: [],
      runs: [],
      scanRequests: [],
      activeScanUnsub: null,
      scanInFlight: false,
      files: { items: [], cursor: null, filterParent: "", filterYear: "", filterState: "all" },
      locations: { items: [], cursor: null, map: null, cluster: null },
      duplicates: { items: [], cursor: null },
      operations: { items: [], cursor: null, filterStatus: "all" },
      findings: { items: [], cursor: null, filterState: "all" },
      events: { items: [], cursor: null, filterType: "all", filterRunId: "" },
    };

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

    function updateReviewBadge() {
      if (!reviewBadge) return;
      const total = Number(state.stats?.duplicateGroupCount || 0) + Number(state.stats?.findingsCount || 0);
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
      if (e.key === "Escape") closeDrawer();
    });

    async function loadPublicDashboard() {
      try {
        const data = await catalog.fetchPublicStats();
        if (!data) {
          statsBanner.className = "banner warn";
          statsBanner.textContent =
            "No stats/library document yet. Run the Drive indexer with --write-firestore.";
          return;
        }
        state.stats = data;
        updateReviewBadge();

        document.getElementById("kpiPhotos").textContent = (data.totalPhotos ?? 0).toLocaleString();
        document.getElementById("kpiFiles").textContent =
          `${(data.totalFiles ?? 0).toLocaleString()} files`;
        document.getElementById("kpiSize").textContent = formatBytes(data.totalBytes ?? 0);
        document.getElementById("kpiFolders").textContent = (data.totalFolders ?? 0).toLocaleString();
        document.getElementById("kpiDuplicates").textContent =
          (data.duplicateGroupCount ?? 0).toLocaleString();
        document.getElementById("kpiDupBytes").textContent =
          `${formatBytes(data.duplicateExtraBytes ?? 0)} extra`;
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

        const yearEl = document.getElementById("chartYear");
        if (yearEl) yearEl.innerHTML = renderColumnChartHtml(sortYearAsc(data.byYear));
        setChartCountBadge("chartYearCount", data.byYear);
        renderBarChart("chartExt", sortMapDesc(data.byExtension), "No data yet", { cols: 2, labelClass: "label-sm" });
        setChartCountBadge("chartExtCount", data.byExtension);
        const cam = normalizeCameraMap(data.byCamera);
        renderBarChart("chartCamera", cam.map, "No camera EXIF reported", { cols: 3, labelClass: "label-lg", titles: cam.titles });
        setChartCountBadge("chartCameraCount", cam.map);
        renderBarChart("chartMime", sortMapDesc(data.byMimeType), "No data yet", { cols: 2, labelClass: "label-md" });
        setChartCountBadge("chartMimeCount", data.byMimeType);

        statsBanner.className = "banner muted";
        statsBanner.textContent =
          "Public aggregate statistics only — sign in to browse and organize the library.";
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
          : "Scanning metadata & years";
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

    async function triggerScanRequest(mode) {
      if (!state.authorized || state.scanInFlight) return;
      const rootId = state.roots[0]?.rootId || "primary";
      state.scanInFlight = true;
      setScanButtonsDisabled(true);

      if (mode === "counts") {
        hideScanNotice();
        renderProgressCard({
          mode: "counts",
          progress: { percent: 25, message: "Walking Google Drive folders via Cloud Function…" },
        });
        try {
          const res = await catalog.refreshFolderCounts(rootId);
          if (res.stats) state.stats = res.stats;
          if (Array.isArray(res.folders)) state.folders = res.folders;
          updateReviewBadge();
          const s = res.summary || {};
          const secs = ((res.elapsedMs || 0) / 1000).toFixed(1);
          showScanNotice(
            `<span><strong>Counts updated</strong> in ${esc(secs)}s · ${Number(s.totalFiles || 0).toLocaleString()} files · ${Number(s.totalFolders || 0).toLocaleString()} folders · ${esc(formatBytes(s.totalBytes || 0))}</span>`,
            "ok"
          );
          await loadPublicDashboard();
          await switchTab(state.activeTab);
        } catch (err) {
          showScanNotice(`<span>Count scan failed: ${esc(err.message)}</span>`, "err");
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
        let lastRes = null;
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

            const res = await catalog.backfillThumbnails({ limit: 500, concurrency: 8, maxSeconds: 300 });
            lastRes = res;
            const s = res.summary || {};
            totalCreated += Number(s.created || 0);
            totalCached += Number(s.cached || 0);
            totalErrors += Number(s.errors || 0);
            totalProcessed += Number(s.processed || 0);

            if (!res.canResume || res.status === "completed") {
              break;
            }
          }

          const totalSecs = ((Date.now() - autoStartMs) / 1000).toFixed(1);
          if (state.thumbStopRequested) {
            showScanNotice(
              `<span><strong>Stopped after batch #${batchNum}</strong> (${esc(totalSecs)}s) · ${totalCreated.toLocaleString()} created, ${totalCached.toLocaleString()} cached, ${totalErrors.toLocaleString()} errors</span>` +
                `<button type="button" id="btnResumeAutoThumbs" class="icon-btn">Resume Auto</button>`,
              "warn"
            );
            const btn = document.getElementById("btnResumeAutoThumbs");
            if (btn) btn.addEventListener("click", () => triggerScanRequest("thumbnails-auto"));
          } else {
            showScanNotice(
              `<span><strong>All thumbnails complete</strong> in ${batchNum} batch${batchNum === 1 ? "" : "es"} (${esc(totalSecs)}s) · ${totalCreated.toLocaleString()} created, ${totalCached.toLocaleString()} cached, ${totalErrors.toLocaleString()} errors (${totalProcessed.toLocaleString()} processed)</span>`,
              "ok"
            );
          }
          // Invalidate cached dbStats so the next System view refresh shows updated counts if measured.
          await switchTab(state.activeTab);
        } catch (err) {
          showScanNotice(
            `<span>Auto thumbnail loop stopped at batch #${batchNum}: ${esc(err.message)} · ${totalCreated.toLocaleString()} created so far</span>` +
              `<button type="button" id="btnResumeAutoThumbs" class="secondary icon-btn">Resume Auto</button>`,
            "err"
          );
          const btn = document.getElementById("btnResumeAutoThumbs");
          if (btn) btn.addEventListener("click", () => triggerScanRequest("thumbnails-auto"));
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
          const res = await catalog.backfillThumbnails({ limit: 500, concurrency: 8, maxSeconds: 300 });
          const s = res.summary || {};
          const secs = ((res.elapsedMs || 0) / 1000).toFixed(1);
          if (res.canResume || res.status === "paused") {
            showScanNotice(
              `<span><strong>Thumbnails batch saved</strong> in ${esc(secs)}s · ${Number(s.created || 0)} created, ${Number(s.cached || 0)} cached, ${Number(s.errors || 0)} errors</span>` +
                `<button type="button" id="btnResumeThumbs" class="secondary icon-btn">Next 500</button>` +
                `<button type="button" id="btnRunAllThumbs" class="icon-btn">Auto-run All</button>`,
              "warn"
            );
            const btn = document.getElementById("btnResumeThumbs");
            if (btn) btn.addEventListener("click", () => triggerScanRequest("thumbnails"));
            const autoBtn = document.getElementById("btnRunAllThumbs");
            if (autoBtn) autoBtn.addEventListener("click", () => triggerScanRequest("thumbnails-auto"));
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
          const btn = document.getElementById("btnResumeThumbs");
          if (btn) btn.addEventListener("click", () => triggerScanRequest("thumbnails"));
        } finally {
          state.scanInFlight = false;
          renderProgressCard(null);
          setScanButtonsDisabled(false);
        }
        return;
      }

      // Resumable, per-folder metadata scan (dirFingerprint skip + immediate checkpoint commits).
      hideScanNotice();
      renderProgressCard({
        mode: "full",
        progress: { percent: 4, message: "Starting resumable per-folder metadata scan…" },
      });
      try {
        const res = await catalog.runMetadataScan({ rootId });
        if (res.stats) state.stats = res.stats;
        state.folders = [];
        updateReviewBadge();
        const s = res.summary || {};
        const secs = ((res.elapsedMs || 0) / 1000).toFixed(1);
        if (res.status === "paused" || res.canResume) {
          showScanNotice(
            `<span><strong>Paused &amp; saved</strong> in ${esc(secs)}s · ${Number(s.foldersScanned || 0)} scanned, ${Number(s.foldersSkipped || 0)} unchanged, ${Number(s.foldersRemaining || 0)} left · ${Number(s.totalFiles || 0).toLocaleString()} files saved (${Number(s.years || 0)} yrs)</span>` +
              `<button type="button" id="btnResumeScan" class="icon-btn">Resume Scan</button>`,
            "warn"
          );
          const resumeBtn = document.getElementById("btnResumeScan");
          if (resumeBtn) resumeBtn.addEventListener("click", () => triggerScanRequest("full"));
        } else {
          showScanNotice(
            `<span><strong>Metadata scan ${esc(res.status || "done")}</strong> in ${esc(secs)}s · ${Number(s.foldersScanned || 0)} scanned, ${Number(s.foldersSkipped || 0)} unchanged · ${Number(s.totalFiles || 0).toLocaleString()} files · ${Number(s.years || 0)} years</span>`,
            res.status === "completed" ? "ok" : "warn"
          );
        }
        await loadPublicDashboard();
        await switchTab(state.activeTab);
      } catch (err) {
        showScanNotice(`<span>Metadata scan stopped: ${esc(err.message)} — any already-scanned folders were saved.</span><button type="button" id="btnResumeScan" class="secondary icon-btn">Resume Scan</button>`, "err");
        const resumeBtn = document.getElementById("btnResumeScan");
        if (resumeBtn) resumeBtn.addEventListener("click", () => triggerScanRequest("full"));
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
        state.roots = [];
        await loadPublicDashboard();
        if (state.authorized) {
          await switchTab(state.activeTab);
          const s = state.stats;
          if (s) {
            const t = new Date().toLocaleTimeString();
            showScanNotice(
              `<span>Refreshed at ${esc(t)} · ${(s.totalFiles ?? 0).toLocaleString()} files · ${(s.totalFolders ?? 0).toLocaleString()} folders · ${esc(formatBytes(s.totalBytes ?? 0))}</span>`,
              "ok"
            );
          } else {
            showScanNotice(`<span>Refreshed — no library stats found yet.</span>`, "warn");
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

    if (btnQuickRefresh) btnQuickRefresh.addEventListener("click", refreshAllData);
    if (btnQuickCounts) btnQuickCounts.addEventListener("click", () => triggerScanRequest("counts"));
    if (btnQuickFull) btnQuickFull.addEventListener("click", () => triggerScanRequest("full"));

    async function showFileDetail(driveFileId) {
      openDrawer("Loading file...", `<p class="muted">Fetching details…</p>`);
      try {
        if (!state.folders.length) {
          state.folders = await catalog.fetchFolders();
        }
        const f = await catalog.fetchFileById(driveFileId);
        if (!f) {
          openDrawer("Not found", `<p class="muted">No record for ${esc(driveFileId)}.</p>`);
          return;
        }
        const photo = f.photoId && f.photoId !== f.driveFileId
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

        const versionsHtml = Array.isArray(f.versions) && f.versions.length
          ? `<pre class="json-box">${esc(JSON.stringify(f.versions, null, 2))}</pre>`
          : `<p class="muted" style="font-size:0.82rem;">Single observed version (v${esc(f.currentVersion ?? 1)}).</p>`;

        const folderMoveOpts = state.folders
          .filter((fl) => (fl.folderId || fl.id) !== f.parentId)
          .map((fl) => `<option value="${esc(fl.folderId || fl.id)}" data-rel="${esc(fl.relPath || "")}">${esc(fl.relPath || "(root)")}</option>`)
          .join("");

        const manual = f.manual || {};
        const effectiveTitle = manual.title || f.name || driveFileId;
        const { previewUrl, viewUrl: driveUrl } = catalog.getDriveUrls(driveFileId);
        const isImage = String(f.mimeType || "").startsWith("image/");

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
            <iframe
              src="${esc(previewUrl)}"
              title="${esc(effectiveTitle)}"
              class="preview-iframe"
              loading="lazy"
              allow="autoplay"
            ></iframe>
            <div class="item-row" style="width:100%;font-size:0.78rem;">
              <span class="muted">Google Drive preview</span>
              <a href="${esc(driveUrl)}" target="_blank" rel="noopener">Open in Google Drive</a>
            </div>
          </div>`;

        openDrawer(
          effectiveTitle,
          `
          ${previewHtml}
          <div class="chip-row">
            ${stateBadge(f.state)}
            <span class="badge info">${esc(f.ext || f.mimeType || "")}</span>
            ${f.hasGps ? `<span class="badge ok">GPS</span>` : ""}
            ${manual.title || manual.notes || manual.takenAt ? `<span class="badge warn">Manual override</span>` : ""}
          </div>
          <div class="kv-grid">
            <div class="kv-key">Relative Path</div><div class="kv-val mono">${esc(f.relPath)}</div>
            <div class="kv-key">Drive File ID</div><div class="kv-val mono">${esc(f.driveFileId)}</div>
            <div class="kv-key">Logical Photo ID</div><div class="kv-val mono">${esc(f.photoId)}</div>
            <div class="kv-key">SHA-256</div><div class="kv-val mono">${esc(f.sha256 || "—")}</div>
            <div class="kv-key">Size</div><div class="kv-val">${esc(formatBytes(f.sizeBytes))}</div>
            <div class="kv-key">Dimensions</div><div class="kv-val">${f.width && f.height ? esc(`${f.width} × ${f.height}`) : "—"}</div>
            <div class="kv-key">Captured (EXIF)</div><div class="kv-val">${esc(f.takenAt || "—")} <span class="muted">(${esc(f.takenAtSource || "unknown")})</span></div>
            <div class="kv-key">Camera</div><div class="kv-val">${esc([f.cameraMake, f.cameraModel].filter(Boolean).join(" ") || "—")}</div>
            <div class="kv-key">GPS (private)</div><div class="kv-val">${gpsHtml}</div>
            <div class="kv-key">Revision</div><div class="kv-val mono">${esc(f.headRevisionId || "—")}</div>
            <div class="kv-key">Modified</div><div class="kv-val">${esc(formatTimestamp(f.modifiedTime))}</div>
            <div class="kv-key">Last Scan Run</div><div class="kv-val mono">${esc(f.lastScanRunId || "—")}</div>
          </div>

          <div class="action-box">
            <div class="section-heading" style="margin-bottom:0.2rem;">
              <span>Manual Metadata Overrides</span>
              <span class="muted" style="font-size:0.72rem;">Originals stay immutable</span>
            </div>
            <form id="manualMetaForm" class="form-stack">
              <div class="form-field">
                <label for="metaTitle">Title override</label>
                <input id="metaTitle" type="text" value="${esc(manual.title || "")}" placeholder="Optional display title" />
              </div>
              <div class="form-field">
                <label for="metaTags">Tags (comma-separated)</label>
                <input id="metaTags" type="text" value="${esc((f.tags || []).join(", "))}" placeholder="family, vacation, bangkok" />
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
                <button type="submit">Save overrides</button>
                <span id="metaSaveMsg" class="muted" style="font-size:0.78rem;"></span>
              </div>
            </form>
          </div>

          <div class="action-box">
            <div class="section-heading" style="margin-bottom:0.2rem;">
              <span>Safe Drive Actions</span>
              <span class="muted" style="font-size:0.72rem;">Queued in Review → Operations</span>
            </div>
            <div class="chip-row">
              <button id="btnQueueQuarantine" class="warn-btn" type="button">Queue Quarantine</button>
            </div>
            ${folderMoveOpts ? `
              <div class="form-field">
                <label for="moveTargetSelect">Move to folder</label>
                <div style="display:flex;gap:0.45rem;">
                  <select id="moveTargetSelect">${folderMoveOpts}</select>
                  <button id="btnQueueMove" class="secondary" type="button">Queue Move</button>
                </div>
              </div>` : ""}
            <div class="form-field">
              <label for="renameInput">Rename file</label>
              <div style="display:flex;gap:0.45rem;">
                <input id="renameInput" type="text" value="${esc(f.name || "")}" />
                <button id="btnQueueRename" class="secondary" type="button">Queue Rename</button>
              </div>
            </div>
            <div id="opActionMsg" class="muted" style="font-size:0.78rem;"></div>
          </div>

          ${photo ? `<div><div class="section-heading">Logical Photo Override</div><pre class="json-box">${esc(JSON.stringify(photo, null, 2))}</pre></div>` : ""}
          <div>
            <div class="section-heading">Version History (v${esc(f.currentVersion ?? 1)})</div>
            ${versionsHtml}
          </div>
          `
        );

        drawerBackdrop.dataset.activeFileId = driveFileId;

        function thumbSlotStillOpen(expectedId) {
          return (
            !drawerBackdrop.classList.contains("hidden") &&
            drawerBackdrop.dataset.activeFileId === expectedId
          );
        }

        // Load or lazily generate private WebP thumbnail for image files, with Drive embed fallback.
        if (isImage) {
          const previewSlot = document.getElementById("previewSlot");
          const thumbStatus = document.getElementById("thumbStatus");
          const embedBtn = document.getElementById("btnToggleDriveEmbed");

          const showDriveEmbed = (reason) => {
            if (!previewSlot) return;
            previewSlot.innerHTML = `
              <iframe
                src="${esc(previewUrl)}"
                title="${esc(effectiveTitle)}"
                class="preview-iframe"
                loading="lazy"
                allow="autoplay"
              ></iframe>
              <div class="item-row" style="width:100%;font-size:0.78rem;">
                <span class="muted">${esc(reason || "Google Drive preview")}</span>
                <a href="${esc(driveUrl)}" target="_blank" rel="noopener">Open in Google Drive</a>
              </div>`;
          };

          if (embedBtn) embedBtn.addEventListener("click", () => showDriveEmbed());

          (async () => {
            try {
              const thumb = await catalog.getThumbnailUrl(f, { generateIfMissing: true });
              if (!thumb || !thumb.url || !previewSlot || !thumbSlotStillOpen(driveFileId)) return;
              const img = document.createElement("img");
              img.src = thumb.url;
              img.alt = effectiveTitle;
              img.className = "thumb-img";
              img.loading = "eager";
              const label = thumb.cached
                ? "Cached WebP thumbnail"
                : "Generated WebP thumbnail";
              if (thumbStatus) thumbStatus.replaceWith(img);
              if (embedBtn) embedBtn.title = label;
              const metaNote = document.createElement("span");
              metaNote.className = "muted";
              metaNote.style.fontSize = "0.74rem";
              metaNote.textContent = label + (thumb.width && thumb.height ? ` · ${thumb.width}×${thumb.height}` : "");
              previewSlot.appendChild(metaNote);

              f.thumbPath = thumb.thumbPath;
              f.thumbStatus = "ready";
              const rowItem = state.files.items.find((it) => (it.driveFileId || it.id) === driveFileId);
              if (rowItem) {
                rowItem.thumbPath = thumb.thumbPath;
                rowItem.thumbStatus = "ready";
              }
              document.querySelectorAll(`[data-thumb-for="${CSS.escape(driveFileId)}"]`).forEach((el) => {
                const mini = document.createElement("img");
                mini.src = thumb.url;
                mini.alt = "";
                mini.className = "thumb-mini";
                mini.loading = "lazy";
                el.replaceWith(mini);
              });
            } catch (err) {
              if (!thumbSlotStillOpen(driveFileId)) return;
              showDriveEmbed(`Thumbnail unavailable (${err.message || "error"}) — showing Drive embed`);
            }
          })();
        }

        document.getElementById("manualMetaForm").addEventListener("submit", async (e) => {
          e.preventDefault();
          const msg = document.getElementById("metaSaveMsg");
          msg.textContent = "Saving…";
          try {
            await catalog.updateFileManualMetadata(driveFileId, {
              tags: parseTagList(document.getElementById("metaTags").value),
              categories: parseTagList(document.getElementById("metaCategories").value),
              manual: {
                title: document.getElementById("metaTitle").value,
                notes: document.getElementById("metaNotes").value,
                takenAt: document.getElementById("metaTakenAt").value,
              },
            });
            msg.textContent = "Saved.";
          } catch (err) {
            msg.textContent = `Error: ${err.message}`;
          }
        });

        const opMsg = document.getElementById("opActionMsg");
        const queueCommon = {
          driveFileId: f.driveFileId,
          fromParentId: f.parentId,
          fromRelPath: f.relPath,
          fromName: f.name,
          expectedSha256: f.sha256,
        };

        document.getElementById("btnQueueQuarantine").addEventListener("click", async () => {
          opMsg.textContent = "Queuing…";
          try {
            const op = await catalog.queueOperation({
              ...queueCommon,
              type: "quarantine",
              status: "pending",
              reason: "Queued from Library",
            });
            opMsg.textContent = `Queued quarantine op ${op.id} (approve in Review → Operations).`;
          } catch (err) {
            opMsg.textContent = `Error: ${err.message}`;
          }
        });

        const moveBtn = document.getElementById("btnQueueMove");
        if (moveBtn) {
          moveBtn.addEventListener("click", async () => {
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
        }

        document.getElementById("btnQueueRename").addEventListener("click", async () => {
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

    // --- Tab 1: Library ---

    async function loadFilesPage(append = false) {
      if (!append) {
        state.files.items = [];
        state.files.cursor = null;
      }
      const res = await catalog.fetchFiles({
        parentId: state.files.filterParent,
        year: state.files.filterYear,
        state: state.files.filterState,
        cursor: append ? state.files.cursor : null,
        pageSize: 50,
      });
      state.files.items = append ? state.files.items.concat(res.items) : res.items;
      state.files.cursor = res.nextCursor;
      drawLibraryView();
    }

    function drawLibraryView() {
      const folderOpts = state.folders
        .map(
          (f) =>
            `<option value="${esc(f.folderId || f.id)}" ${state.files.filterParent === (f.folderId || f.id) ? "selected" : ""}>${esc(f.relPath || "(root)")} (${f.directFileCount ?? 0})</option>`
        )
        .join("");

      const years = Object.keys(state.stats?.byYear || {}).filter((y) => y !== "unknown").sort().reverse();
      const yearOpts = years
        .map(
          (y) => `<option value="${esc(y)}" ${state.files.filterYear === y ? "selected" : ""}>${esc(y)}</option>`
        )
        .join("");

      const promptHtml = state.stats && !hasYearData(state.stats)
        ? `<div class="prompt-strip">
             <span>Years taken &amp; camera details haven't been indexed yet.</span>
             <button class="icon-btn" type="button" data-trigger-scan="full">Scan Metadata &amp; Years</button>
           </div>`
        : "";

      const summaryChip = state.stats
        ? `<span class="muted" style="font-size:0.8rem;">${(state.stats.totalFiles ?? 0).toLocaleString()} files &middot; ${(state.stats.totalFolders ?? 0).toLocaleString()} folders &middot; showing ${state.files.items.length}</span>`
        : `<span class="muted" style="font-size:0.8rem;">Showing ${state.files.items.length}</span>`;

      const rowsDesktop = state.files.items
        .map((f) => {
          const fid = f.driveFileId || f.id;
          const thumbEl = f.thumbStatus === "ready" && f.thumbPath
            ? `<span class="thumb-placeholder" data-thumb-for="${esc(fid)}" data-thumb-path="${esc(f.thumbPath)}">…</span>`
            : `<span class="thumb-placeholder" data-thumb-for="${esc(fid)}">${esc((f.ext || "img").slice(0, 4))}</span>`;
          return `
          <tr>
            <td>
              <div class="file-cell">
                ${thumbEl}
                <div>
                  <button class="link-btn" data-file-id="${esc(fid)}">${esc(f.manual?.title || f.name)}</button>
                  <div class="muted mono" style="font-size:0.74rem;">${esc(f.relPath)}</div>
                </div>
              </div>
            </td>
            <td>${stateBadge(f.state)}</td>
            <td>${esc(f.ext || "")}</td>
            <td>${esc(formatBytes(f.sizeBytes))}</td>
            <td>${esc((f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—")}</td>
            <td>${f.hasGps ? `<span class="badge ok">GPS</span>` : `<span class="muted">—</span>`}</td>
          </tr>`;
        })
        .join("");

      const cardsMobile = state.files.items
        .map((f) => {
          const fid = f.driveFileId || f.id;
          const thumbEl = f.thumbStatus === "ready" && f.thumbPath
            ? `<span class="thumb-placeholder" data-thumb-for="${esc(fid)}" data-thumb-path="${esc(f.thumbPath)}">…</span>`
            : `<span class="thumb-placeholder" data-thumb-for="${esc(fid)}">${esc((f.ext || "img").slice(0, 4))}</span>`;
          return `
          <div class="item-card">
            <div class="file-cell">
              ${thumbEl}
              <div style="flex:1;min-width:0;">
                <div class="item-row">
                  <button class="link-btn" data-file-id="${esc(fid)}">${esc(f.manual?.title || f.name)}</button>
                  ${stateBadge(f.state)}
                </div>
                <div class="muted" style="font-size:0.78rem;">${esc(formatBytes(f.sizeBytes))} &middot; ${esc(f.ext || "")} &middot; ${esc((f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—")} ${f.hasGps ? "&middot; GPS" : ""}</div>
              </div>
            </div>
          </div>`;
        })
        .join("");

      viewContent.innerHTML = `
        ${promptHtml}
        <div class="toolbar">
          <select id="filterFolder"><option value="">All folders</option>${folderOpts}</select>
          <select id="filterYear"><option value="">All years</option>${yearOpts}</select>
          <select id="filterState">
            <option value="all" ${state.files.filterState === "all" ? "selected" : ""}>All states</option>
            <option value="present" ${state.files.filterState === "present" ? "selected" : ""}>Present</option>
            <option value="quarantined" ${state.files.filterState === "quarantined" ? "selected" : ""}>Quarantined</option>
            <option value="missing" ${state.files.filterState === "missing" ? "selected" : ""}>Missing</option>
          </select>
          ${summaryChip}
        </div>
        <div class="table-wrap desktop-only">
          <table>
            <thead><tr><th>Photo</th><th>State</th><th>Ext</th><th>Size</th><th>Taken</th><th>GPS</th></tr></thead>
            <tbody>${rowsDesktop || `<tr><td colspan="6" class="muted">No files match this filter.</td></tr>`}</tbody>
          </table>
        </div>
        <div class="list-stack mobile-only">
          ${cardsMobile || `<div class="panel muted">No files match this filter.</div>`}
        </div>
        ${state.files.cursor ? `<div class="pager"><button id="loadMoreFiles" class="secondary">Load next 50</button></div>` : ""}`;

      viewContent.querySelectorAll("[data-trigger-scan]").forEach((btn) => {
        btn.addEventListener("click", () => triggerScanRequest(btn.dataset.triggerScan));
      });
      document.getElementById("filterFolder").addEventListener("change", (e) => {
        state.files.filterParent = e.target.value;
        state.files.filterYear = "";
        state.files.filterState = "all";
        loadFilesPage(false);
      });
      document.getElementById("filterYear").addEventListener("change", (e) => {
        state.files.filterYear = e.target.value;
        state.files.filterParent = "";
        state.files.filterState = "all";
        loadFilesPage(false);
      });
      document.getElementById("filterState").addEventListener("change", (e) => {
        state.files.filterState = e.target.value;
        state.files.filterParent = "";
        state.files.filterYear = "";
        loadFilesPage(false);
      });
      viewContent.querySelectorAll("[data-file-id]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.fileId));
      });
      // Hydrate only already-generated thumbnails from Cloud Storage (0 Function calls while browsing).
      viewContent.querySelectorAll("[data-thumb-path]").forEach((placeholder) => {
        const fid = placeholder.dataset.thumbFor;
        const path = placeholder.dataset.thumbPath;
        catalog
          .getThumbnailUrl({ driveFileId: fid, thumbPath: path, thumbStatus: "ready", mimeType: "image/webp" })
          .then((res) => {
            if (!res || !res.url || !placeholder.isConnected) return;
            const img = document.createElement("img");
            img.src = res.url;
            img.alt = "";
            img.className = "thumb-mini";
            img.loading = "lazy";
            placeholder.replaceWith(img);
          })
          .catch(() => {});
      });
      const more = document.getElementById("loadMoreFiles");
      if (more) more.addEventListener("click", () => loadFilesPage(true));
    }

    async function renderLibrary() {
      viewContent.innerHTML = `<p class="muted">Loading library…</p>`;
      if (!state.folders.length) {
        state.folders = await catalog.fetchFolders();
      }
      await loadFilesPage(false);
    }

    // --- Tab 2: Folders ---

    async function renderFolders() {
      viewContent.innerHTML = `<p class="muted">Loading folders…</p>`;
      if (!state.folders.length) {
        state.folders = await catalog.fetchFolders();
      }
      if (!state.folders.length) {
        viewContent.innerHTML = `<div class="panel muted">No folders indexed yet. Use <strong>Update Counts</strong> above to scan the folder tree.</div>`;
        return;
      }
      const rows = state.folders
        .map(
          (f) => `
          <tr>
            <td><button class="link-btn mono" data-open-folder="${esc(f.folderId || f.id)}">${esc(f.relPath || "(root)")}</button></td>
            <td>${(f.directFileCount ?? 0).toLocaleString()}</td>
            <td>${(f.totalFileCount ?? 0).toLocaleString()}</td>
            <td>${esc(formatBytes(f.totalBytes))}</td>
          </tr>`
        )
        .join("");

      viewContent.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead><tr><th>Path</th><th>Direct Files</th><th>Total Files</th><th>Total Size</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;

      viewContent.querySelectorAll("[data-open-folder]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.files.filterParent = btn.dataset.openFolder;
          state.files.filterYear = "";
          state.files.filterState = "all";
          state.files.items = [];
          state.files.cursor = null;
          switchTab("library");
        });
      });
    }

    // --- Tab 3: Review (Duplicates / Findings / Operations) ---

    function reviewSubtabsHtml() {
      const dupCount = state.stats?.duplicateGroupCount ?? 0;
      const findCount = state.stats?.findingsCount ?? 0;
      return `
        <div class="subtabs" role="tablist" aria-label="Review sections">
          <button class="subtab-btn ${state.reviewSubTab === "duplicates" ? "active" : ""}" type="button" data-review-tab="duplicates">Duplicates${dupCount ? ` (${dupCount})` : ""}</button>
          <button class="subtab-btn ${state.reviewSubTab === "findings" ? "active" : ""}" type="button" data-review-tab="findings">Findings${findCount ? ` (${findCount})` : ""}</button>
          <button class="subtab-btn ${state.reviewSubTab === "operations" ? "active" : ""}" type="button" data-review-tab="operations">Operations</button>
        </div>
        <div id="reviewBody"></div>`;
    }

    function wireReviewSubtabs() {
      viewContent.querySelectorAll("[data-review-tab]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.reviewSubTab = btn.dataset.reviewTab;
          renderReview();
        });
      });
    }

    async function renderDuplicatesInto(container) {
      container.innerHTML = `<p class="muted">Loading duplicate groups…</p>`;
      const res = await catalog.fetchDuplicates({ pageSize: 50 });
      state.duplicates.items = res.items;
      if (!res.items.length) {
        container.innerHTML = `<div class="panel muted">No exact SHA-256 duplicates detected.</div>`;
        return;
      }
      container.innerHTML = `<div class="list-stack">${res.items
        .map(
          (g) => `
          <div class="panel" style="margin-bottom:0;">
            <div class="item-row" style="margin-bottom:0.45rem;">
              <span class="mono">${esc((g.sha256 || "").slice(0, 24))}…</span>
              <div class="chip-row">
                <span class="badge info">${esc(g.count)} copies</span>
                <span class="badge muted">${esc(formatBytes(g.extraBytes))} extra</span>
                ${g.hasConflict ? `<span class="badge err">Conflict — review</span>` : ""}
              </div>
            </div>
            <div class="chip-row">
              ${(g.fileIds || [])
                .map((id) => `<button class="secondary mono" style="font-size:0.75rem;padding:0.28rem 0.55rem;" data-dup-file="${esc(id)}">${esc(id)}</button>`)
                .join("")}
            </div>
          </div>`
        )
        .join("")}</div>`;

      container.querySelectorAll("[data-dup-file]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.dupFile));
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

      const statuses = ["all", "pending", "approved", "completed", "failed", "cancelled"];
      const opts = statuses
        .map((s) => `<option value="${esc(s)}" ${state.operations.filterStatus === s ? "selected" : ""}>${s === "all" ? "All statuses" : s}</option>`)
        .join("");

      const cards = state.operations.items
        .map((op) => {
          const actions = [];
          if (op.status === "pending") {
            actions.push(`<button class="ok-btn" style="font-size:0.75rem;padding:0.28rem 0.6rem;" data-op-approve="${esc(op.id)}">Approve</button>`);
            actions.push(`<button class="secondary" style="font-size:0.75rem;padding:0.28rem 0.6rem;" data-op-cancel="${esc(op.id)}">Cancel</button>`);
          } else if (op.status === "approved") {
            actions.push(`<button class="secondary" style="font-size:0.75rem;padding:0.28rem 0.6rem;" data-op-cancel="${esc(op.id)}">Cancel</button>`);
          } else if (op.status === "completed" && (op.previousParentId || op.previousName)) {
            actions.push(`<button class="warn-btn" style="font-size:0.75rem;padding:0.28rem 0.6rem;" data-op-revert="${esc(op.id)}">Queue Revert</button>`);
          }
          return `
            <div class="item-card">
              <div class="item-row">
                <div class="chip-row">
                  <span class="badge info">${esc(op.type)}</span>
                  ${stateBadge(op.status)}
                  ${op.verified ? `<span class="badge ok">SHA-256 verified</span>` : ""}
                </div>
                <span class="muted" style="font-size:0.75rem;">${esc(formatTimestamp(op.createdAt))}</span>
              </div>
              <div class="mono" style="font-size:0.8rem;">
                <button class="link-btn mono" data-op-file="${esc(op.driveFileId)}">${esc(op.fromRelPath || op.driveFileId)}</button>
                ${op.targetRelPath ? ` &rarr; ${esc(op.targetRelPath)}` : ""}
              </div>
              ${op.error ? `<div class="muted" style="color:var(--err);font-size:0.78rem;">${esc(op.error)}</div>` : ""}
              ${actions.length ? `<div class="chip-row" style="margin-top:0.2rem;">${actions.join("")}</div>` : ""}
            </div>`;
        })
        .join("");

      container.innerHTML = `
        <div class="panel">
          <div class="section-heading">Safe Operations Worker</div>
          <p class="muted" style="font-size:0.82rem;margin-bottom:0.5rem;">
            Approved operations execute via <code>kreier.sync@gmail.com</code> OAuth2 with pre- and post-flight SHA-256 verification. Permanent deletion is disabled.
          </p>
          <pre class="json-box">PYTHONPATH=src .venv/bin/python -m photo_gc apply-ops --root-folder-id &lt;FOLDER_ID&gt; --execute</pre>
        </div>
        <div class="toolbar">
          <select id="opStatusFilter">${opts}</select>
          <span class="muted" style="font-size:0.8rem;">${state.operations.items.length} operation(s)</span>
        </div>
        <div class="list-stack">${cards || `<div class="panel muted">No operations queued yet. Open any photo in Library to queue a reversible Quarantine, Move, or Rename.</div>`}</div>`;

      document.getElementById("opStatusFilter").addEventListener("change", (e) => {
        state.operations.filterStatus = e.target.value;
        renderOperationsInto(container);
      });
      container.querySelectorAll("[data-op-file]").forEach((b) => {
        b.addEventListener("click", () => showFileDetail(b.dataset.opFile));
      });
      container.querySelectorAll("[data-op-approve]").forEach((b) => {
        b.addEventListener("click", async () => {
          await catalog.updateOperationStatus(b.dataset.opApprove, "approved");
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
      viewContent.innerHTML = reviewSubtabsHtml();
      wireReviewSubtabs();
      const body = document.getElementById("reviewBody");
      if (state.reviewSubTab === "findings") await renderFindingsInto(body);
      else if (state.reviewSubTab === "operations") await renderOperationsInto(body);
      else await renderDuplicatesInto(body);
    }

    // --- Tab 4: Places (Leaflet + MarkerCluster map + ~1 km clusters) ---

    function destroyLocationsMap() {
      if (state.locations.map) {
        try {
          state.locations.map.remove();
        } catch (_err) {}
        state.locations.map = null;
        state.locations.cluster = null;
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
            .map((f) => `<button class="secondary" style="font-size:0.74rem;padding:0.22rem 0.5rem;" data-loc-file="${esc(f.driveFileId || f.id)}">${esc(f.name)}</button>`)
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
        ? `<div id="locationsMap" class="locations-map" aria-label="Interactive photo locations map"></div>`
        : `<div class="banner warn">Map library (Leaflet) could not be loaded — showing cluster list below.</div>`;

      viewContent.innerHTML = `
        <div class="stats-meta">
          <span class="muted">${geoFiles.length} geotagged photo${geoFiles.length === 1 ? "" : "s"} loaded (of ${(state.stats?.hasGpsCount ?? 0).toLocaleString()} total)</span>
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

        const clusterLayer = typeof window.L.markerClusterGroup === "function"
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
            if (!container) return;
            const btn = container.querySelector("[data-map-detail]");
            if (btn) btn.addEventListener("click", () => showFileDetail(btn.dataset.mapDetail));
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
      }

      viewContent.querySelectorAll("[data-loc-file]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.locFile));
      });
      const more = document.getElementById("loadMoreLocations");
      if (more) more.addEventListener("click", () => loadLocationsPage(true));
    }

    async function renderPlaces() {
      viewContent.innerHTML = `<p class="muted">Loading geotagged photos…</p>`;
      await loadLocationsPage(false);
    }

    // --- Tab 5: Stats ---

    async function renderStats() {
      const data = state.stats;
      if (!data) {
        viewContent.innerHTML = `<div class="panel muted">No stats/library document yet. Run a scan to populate library metrics.</div>`;
        return;
      }
      const gpsPct = data.totalFiles ? Math.round(((data.hasGpsCount ?? 0) / data.totalFiles) * 100) : 0;
      const syncParts = [`Last sync: ${formatTimestamp(data.lastSyncedAt)}`];
      if (data.lastScanMode) syncParts.push(`(${data.lastScanMode})`);
      if (data.lastFullScanAt && data.lastCountsScanAt && data.lastFullScanAt !== data.lastCountsScanAt) {
        syncParts.push(`· Full metadata: ${formatTimestamp(data.lastFullScanAt)}`);
      }

      const cam = normalizeCameraMap(data.byCamera);

      viewContent.innerHTML = `
        <div class="stats-meta">
          <span class="muted">${esc(syncParts.join(" "))}</span>
          <div class="chip-row">
            <button class="secondary icon-btn" type="button" data-trigger-scan="counts">Update Counts</button>
            <button class="icon-btn" type="button" data-trigger-scan="full">Scan Metadata &amp; Years</button>
          </div>
        </div>
        <section class="kpi-grid">
          <div class="card">
            <div class="card-label">Total Photos</div>
            <div class="card-value">${(data.totalPhotos ?? 0).toLocaleString()}</div>
            <div class="card-sub">${(data.totalFiles ?? 0).toLocaleString()} files</div>
          </div>
          <div class="card">
            <div class="card-label">Storage Size</div>
            <div class="card-value">${esc(formatBytes(data.totalBytes ?? 0))}</div>
            <div class="card-sub">Google Drive</div>
          </div>
          <div class="card">
            <div class="card-label">Folders</div>
            <div class="card-value">${(data.totalFolders ?? 0).toLocaleString()}</div>
            <div class="card-sub">Indexed tree</div>
          </div>
          <div class="card">
            <div class="card-label">Duplicates</div>
            <div class="card-value">${(data.duplicateGroupCount ?? 0).toLocaleString()}</div>
            <div class="card-sub">${esc(formatBytes(data.duplicateExtraBytes ?? 0))} extra</div>
          </div>
          <div class="card">
            <div class="card-label">With GPS</div>
            <div class="card-value">${(data.hasGpsCount ?? 0).toLocaleString()}</div>
            <div class="card-sub">${gpsPct}% geotagged</div>
          </div>
          <div class="card">
            <div class="card-label">Findings</div>
            <div class="card-value">${(data.findingsCount ?? 0).toLocaleString()}</div>
            <div class="card-sub">Unclassified</div>
          </div>
        </section>
        <section class="charts-stack">
          <div class="card">${renderChartHeadingHtml("By Year", data.byYear)}${renderColumnChartHtml(sortYearAsc(data.byYear), "Run Scan Metadata & Years")}</div>
          <div class="charts-grid-2">
            <div class="card">${renderChartHeadingHtml("By Extension", data.byExtension)}${renderBarChartHtml(sortMapDesc(data.byExtension), "No data yet", { cols: 2, labelClass: "label-sm" })}</div>
            <div class="card">${renderChartHeadingHtml("By MIME Type", data.byMimeType)}${renderBarChartHtml(sortMapDesc(data.byMimeType), "No data yet", { cols: 2, labelClass: "label-md" })}</div>
          </div>
          <div class="card">${renderChartHeadingHtml("By Camera", cam.map)}${renderBarChartHtml(cam.map, "No camera EXIF reported", { cols: 3, labelClass: "label-lg", titles: cam.titles })}</div>
        </section>`;

      viewContent.querySelectorAll("[data-trigger-scan]").forEach((btn) => {
        btn.addEventListener("click", () => triggerScanRequest(btn.dataset.triggerScan));
      });
    }

    // --- Tab 6: System (Scans / Runs / Events / Diagnostics) ---

    function systemSubtabsHtml() {
      return `
        <div class="subtabs" role="tablist" aria-label="System sections">
          <button class="subtab-btn ${state.systemSubTab === "scans" ? "active" : ""}" type="button" data-sys-tab="scans">Scans &amp; Queue</button>
          <button class="subtab-btn ${state.systemSubTab === "events" ? "active" : ""}" type="button" data-sys-tab="events">Events</button>
          <button class="subtab-btn ${state.systemSubTab === "roots" ? "active" : ""}" type="button" data-sys-tab="roots">Roots &amp; Config</button>
        </div>
        <div id="systemBody"></div>`;
    }

    function wireSystemSubtabs() {
      viewContent.querySelectorAll("[data-sys-tab]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.systemSubTab = btn.dataset.sysTab;
          renderSystem();
        });
      });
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
            No database size snapshot yet. Click <strong>Measure DB &amp; Storage</strong> to run lightweight Firestore <code>count()</code> aggregations and measure Cloud Storage <code>thumbs/</code> usage (cached in <code>stats/database</code> for 1 read per visit).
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
            <div class="kv-key">Missing Files</div><div class="kv-val mono">${typeof fb.missing === "number" ? fb.missing.toLocaleString() : "—"}</div>
            <div class="kv-key">stats/library Size</div><div class="kv-val mono">${esc(formatBytes(fs.libraryStatsBytes || 0))}</div>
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
      const [roots, runs, reqs, dbStats] = await Promise.all([
        state.roots.length ? state.roots : catalog.fetchScanRoots(),
        catalog.fetchScanRuns(20),
        catalog.fetchScanRequests(10).catch(() => []),
        state.dbStats ? Promise.resolve(state.dbStats) : catalog.fetchDatabaseStats().catch(() => null),
      ]);
      state.roots = roots;
      state.runs = runs;
      if (dbStats) state.dbStats = dbStats;
      const stalePending = reqs.filter((q) => q.status === "pending");

      const staleHtml = stalePending.length
        ? `
          <div class="banner warn" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;">
            <span>${stalePending.length} old queued request${stalePending.length === 1 ? "" : "s"} left over from before native Cloud Function scanning.</span>
            <button id="btnClearStaleReqs" class="secondary" type="button" style="font-size:0.75rem;padding:0.25rem 0.6rem;">Clear stale queue</button>
          </div>`
        : "";

      const runsHtml = runs
        .map((r) => {
          const prog = r.status === "running" && r.progress
            ? `<div class="progress-track" style="margin-top:0.35rem;"><div class="progress-fill" style="width:${Math.max(2, Math.min(100, Number(r.progress.percent) || 0))}%;"></div></div>
               <div class="muted" style="font-size:0.74rem;">${esc(r.progress.message || "")} (${esc(r.progress.percent ?? 0)}%)</div>`
            : "";
          return `
          <div class="item-card">
            <div class="item-row">
              <span class="mono">${esc(r.runId)}</span>
              <div class="chip-row"><span class="badge info">${esc(r.mode)}</span> ${stateBadge(r.status)}</div>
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
            <div class="kv-key">Runtime</div><div class="kv-val">Firebase Blaze · Cloud Functions 2nd gen (Node.js 24, us-west1)</div>
            <div class="kv-key">Drive OAuth</div><div class="kv-val muted">None in browser; server-side Service Account only</div>
          </div>
        </div>

        ${renderDbStatsPanelHtml(state.dbStats)}

        <div class="panel">
          <div class="section-heading">Native Drive Scanner (Cloud Functions)</div>
          <p class="muted" style="font-size:0.82rem;margin-bottom:0.65rem;">
            <strong>Update Counts</strong> refreshes files, folders, and sizes in ~1–3 seconds. <strong>Scan Metadata</strong> extracts years taken, cameras, GPS, SHA-256 duplicates, and findings with live progress above. <strong>Generate All Remaining (Auto)</strong> chains 500-photo thumbnail batches automatically until complete or stopped.
          </p>
          <div class="chip-row" style="margin-bottom:0.65rem;">
            <button class="secondary" type="button" data-trigger-scan="counts">Update Counts</button>
            <button type="button" data-trigger-scan="full">Scan Metadata &amp; Years</button>
            <button class="secondary" type="button" data-trigger-scan="thumbnails">Generate Thumbnails (500)</button>
            <button type="button" data-trigger-scan="thumbnails-auto">Generate All Remaining (Auto)</button>
          </div>
          <details>
            <summary class="muted" style="font-size:0.78rem;cursor:pointer;">CLI commands for 100k+ bulk offline imports</summary>
            <pre class="json-box" style="margin-top:0.45rem;">PYTHONPATH=src .venv/bin/python -m photo_gc scan --mode counts --root-folder-id &lt;FOLDER_ID&gt; --write-firestore
PYTHONPATH=src .venv/bin/python -m photo_gc scan --mode full --root-folder-id &lt;FOLDER_ID&gt; --write-firestore --no-initial-discovery-events
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json node functions/backfill_thumbs.js --concurrency 8</pre>
          </details>
        </div>

        ${staleHtml}
        <div class="section-heading">Scan Run History</div>
        <div class="list-stack">${runsHtml || `<div class="panel muted">No scan runs yet.</div>`}</div>`;

      container.querySelectorAll("[data-trigger-scan]").forEach((btn) => {
        btn.addEventListener("click", () => triggerScanRequest(btn.dataset.triggerScan));
      });
      const measureBtn = document.getElementById("btnMeasureDbStats");
      if (measureBtn) {
        measureBtn.addEventListener("click", async () => {
          measureBtn.disabled = true;
          measureBtn.textContent = "Measuring…";
          try {
            const fresh = await catalog.refreshDatabaseStats();
            state.dbStats = fresh;
            showScanNotice(
              `<span><strong>DB stats updated</strong> · ${Number(fresh.firestore?.totalDocs || 0).toLocaleString()} Firestore docs · ${esc(formatBytes(fresh.storage?.thumbs?.totalBytes || 0))} thumbnails (${Number(fresh.storage?.thumbs?.objectCount || 0).toLocaleString()} files)</span>`,
              "ok"
            );
            await renderSystemScansInto(container);
          } catch (err) {
            showScanNotice(`<span>Could not measure DB stats: ${esc(err.message)}</span>`, "err");
            measureBtn.disabled = false;
            measureBtn.textContent = "Measure DB & Storage";
          }
        });
      }
      const clearBtn = document.getElementById("btnClearStaleReqs");
      if (clearBtn) {
        clearBtn.addEventListener("click", async () => {
          clearBtn.disabled = true;
          const n = await catalog.clearStaleScanRequests();
          showScanNotice(`<span>Cleared ${n} stale queued request${n === 1 ? "" : "s"}.</span>`, "ok");
          await renderSystemScansInto(container);
        });
      }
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

      const types = ["all", "file_discovered", "file_moved", "file_modified", "file_missing", "file_restored", "finding_created", "finding_classified", "hash_conflict", "op_move_completed", "op_rename_completed", "op_quarantine_completed", "op_revert_completed", "root_unavailable"];
      const opts = types
        .map((t) => `<option value="${esc(t)}" ${state.events.filterType === t ? "selected" : ""}>${t === "all" ? "All event types" : t}</option>`)
        .join("");

      const itemsHtml = state.events.items
        .map((e) => {
          const isFile = e.entityType === "file" && e.eventType !== "hash_conflict";
          const target = isFile
            ? `<button class="link-btn mono" data-ev-file="${esc(e.entityId)}">${esc(e.relPath || e.entityId)}</button>`
            : `<span class="mono">${esc(e.relPath || e.entityId)}</span>`;
          return `
            <div class="item-card">
              <div class="item-row">
                <div class="chip-row"><span class="badge info">${esc(e.eventType)}</span> <span class="muted mono" style="font-size:0.72rem;">#${esc(e.seq)}</span></div>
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

      document.getElementById("eventTypeFilter").addEventListener("change", (e) => {
        state.events.filterType = e.target.value;
        loadEventsInto(container, false);
      });
      container.querySelectorAll("[data-ev-file]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.evFile));
      });
      const more = document.getElementById("loadMoreEvents");
      if (more) more.addEventListener("click", () => loadEventsInto(container, true));
    }

    async function renderSystemRootsInto(container) {
      container.innerHTML = `<p class="muted">Loading scan roots…</p>`;
      const roots = await catalog.fetchScanRoots();
      state.roots = roots;
      container.innerHTML = roots.length
        ? roots
            .map(
              (r) => `
              <div class="panel">
                <div class="item-row" style="margin-bottom:0.5rem;">
                  <strong>${esc(r.label || r.rootId)}</strong>
                  <span class="badge ${r.enabled ? "ok" : "muted"}">${r.enabled ? "enabled" : "disabled"}</span>
                </div>
                <div class="kv-grid" style="margin-bottom:0.6rem;">
                  <div class="kv-key">Root ID</div><div class="kv-val mono">${esc(r.rootId)}</div>
                  <div class="kv-key">Config Hash</div><div class="kv-val mono">${esc(r.configHash)}</div>
                  <div class="kv-key">Config Version</div><div class="kv-val">${esc(r.configVersion)}</div>
                </div>
                <pre class="json-box">${esc(JSON.stringify(r.config || {}, null, 2))}</pre>
              </div>`
            )
            .join("")
        : `<div class="panel muted">No scan roots found.</div>`;
    }

    async function renderSystem() {
      viewContent.innerHTML = systemSubtabsHtml();
      wireSystemSubtabs();
      const body = document.getElementById("systemBody");
      if (state.systemSubTab === "events") await loadEventsInto(body, false);
      else if (state.systemSubTab === "roots") await renderSystemRootsInto(body);
      else await renderSystemScansInto(body);
    }

    // --- Tab Routing ---

    const tabRenderers = {
      library: renderLibrary,
      folders: renderFolders,
      review: renderReview,
      places: renderPlaces,
      stats: renderStats,
      system: renderSystem,
    };

    async function switchTab(tab) {
      if (state.activeTab === "places" && tab !== "places") {
        destroyLocationsMap();
      }
      state.activeTab = tabRenderers[tab] ? tab : "library";
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === state.activeTab);
      });
      try {
        await tabRenderers[state.activeTab]();
      } catch (err) {
        viewContent.innerHTML = `<div class="banner err">Failed to load ${esc(state.activeTab)}: ${esc(err.message)}</div>`;
      }
    }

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
        authNotice.classList.add("hidden");
        publicDashboard.classList.add("hidden");
        workspace.classList.remove("hidden");
        updateReviewBadge();
        startActiveScanListener();
        switchTab(state.activeTab);
      } catch (_err) {
        state.authorized = false;
        workspace.classList.add("hidden");
        publicDashboard.classList.remove("hidden");
        authNotice.className = "banner warn";
        authNotice.textContent =
          `Signed in as ${user.email}, but this account is not allowlisted to manage the photo library.`;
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
})();
