(function () {
  "use strict";

  const { CatalogClient, formatBytes, formatTimestamp } = window.PhotoGcCatalog;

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
    if (s === "present" || s === "completed" || s === "active" || s === "classified") cls = "ok";
    else if (s === "partial" || s === "current" || s === "quarantined") cls = "warn";
    else if (s === "missing" || s === "failed" || s === "trashed" || s === "cancelled") cls = "err";
    return `<span class="badge ${cls}">${esc(s)}</span>`;
  }

  function renderBarChart(containerId, mapObj, emptyText = "No data yet") {
    const el = document.getElementById(containerId);
    if (!el) return;
    const entries = Object.entries(mapObj || {});
    if (!entries.length) {
      el.innerHTML = `<p class="muted" style="font-size:0.84rem;">${esc(emptyText)}</p>`;
      return;
    }
    const maxVal = Math.max(...entries.map(([, v]) => Number(v) || 0), 1);
    el.innerHTML = `<div class="bar-list">${entries
      .map(([k, v]) => {
        const count = Number(v) || 0;
        const pct = Math.max(1, Math.round((count / maxVal) * 100));
        return `
          <div class="bar-row">
            <div class="bar-label" title="${esc(k)}">${esc(k)}</div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            <div class="bar-count">${count.toLocaleString()}</div>
          </div>`;
      })
      .join("")}</div>`;
  }

  function sortMapDesc(obj) {
    return Object.fromEntries(
      Object.entries(obj || {}).sort((a, b) => Number(b[1]) - Number(a[1]))
    );
  }

  function sortYearDesc(obj) {
    return Object.fromEntries(
      Object.entries(obj || {}).sort((a, b) => b[0].localeCompare(a[0]))
    );
  }

  document.addEventListener("DOMContentLoaded", () => {
    const readsEl = document.getElementById("readsPill");
    const authBtn = document.getElementById("authBtn");
    const userEmailEl = document.getElementById("userEmail");
    const statsBanner = document.getElementById("statsBanner");
    const authNotice = document.getElementById("authNotice");
    const workspace = document.getElementById("workspace");
    const viewContent = document.getElementById("viewContent");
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
    const catalog = new CatalogClient(db, (count) => {
      readsEl.textContent = `${count} read${count === 1 ? "" : "s"}`;
    });

    const state = {
      authorized: false,
      activeTab: "overview",
      stats: null,
      folders: [],
      roots: [],
      runs: [],
      files: { items: [], cursor: null, filterParent: "", filterYear: "", filterState: "all" },
      duplicates: { items: [], cursor: null },
      findings: { items: [], cursor: null, filterState: "all" },
      events: { items: [], cursor: null, filterType: "all", filterRunId: "" },
    };

    function openDrawer(title, html) {
      drawerTitle.textContent = title;
      drawerBody.innerHTML = html;
      drawerBackdrop.classList.remove("hidden");
    }

    function closeDrawer() {
      drawerBackdrop.classList.add("hidden");
      drawerBody.innerHTML = "";
    }

    drawerClose.addEventListener("click", closeDrawer);
    drawerBackdrop.addEventListener("click", (e) => {
      if (e.target === drawerBackdrop) closeDrawer();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeDrawer();
    });

    // Public Dashboard (1 Firestore read: stats/library)
    async function loadPublicDashboard() {
      try {
        const data = await catalog.fetchPublicStats();
        if (!data) {
          statsBanner.className = "banner warn";
          statsBanner.textContent =
            "No stats/library document yet. Run the Google Drive indexer with --write-firestore.";
          return;
        }
        state.stats = data;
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
        document.getElementById("lastSyncText").textContent =
          `Last sync: ${formatTimestamp(data.lastSyncedAt)}`;

        renderBarChart("chartYear", sortYearDesc(data.byYear));
        renderBarChart("chartExt", sortMapDesc(data.byExtension));
        renderBarChart("chartCamera", sortMapDesc(data.byCamera), "No camera EXIF reported");
        renderBarChart("chartMime", sortMapDesc(data.byMimeType));

        statsBanner.className = "banner ok";
        statsBanner.textContent =
          "Showing public aggregate statistics from stats/library (1 Firestore read). No filenames, Drive IDs, paths, or GPS coordinates are exposed.";
      } catch (err) {
        statsBanner.className = "banner err";
        statsBanner.textContent = `Could not load stats/library: ${err.message}`;
      }
    }

    async function showFileDetail(driveFileId) {
      openDrawer("Loading file...", `<p class="muted">Fetching files/${esc(driveFileId)}...</p>`);
      try {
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
          const mapUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${f.gps.lat},${f.gps.lng}`)}`;
          gpsHtml = `<span class="mono">${esc(lat)}, ${esc(lng)}${esc(alt)}</span> &middot; <a href="${mapUrl}" target="_blank" rel="noopener">Open in Maps</a>`;
        }

        const versionsHtml = Array.isArray(f.versions) && f.versions.length
          ? `<pre class="json-box">${esc(JSON.stringify(f.versions, null, 2))}</pre>`
          : `<p class="muted" style="font-size:0.82rem;">Single observed version (v${esc(f.currentVersion ?? 1)}).</p>`;

        openDrawer(
          f.name || driveFileId,
          `
          <div class="chip-row">
            ${stateBadge(f.state)}
            <span class="badge info">${esc(f.ext || f.mimeType || "")}</span>
            ${f.hasGps ? `<span class="badge ok">GPS</span>` : ""}
          </div>
          <div class="kv-grid">
            <div class="kv-key">Relative Path</div><div class="kv-val mono">${esc(f.relPath)}</div>
            <div class="kv-key">Drive File ID</div><div class="kv-val mono">${esc(f.driveFileId)}</div>
            <div class="kv-key">Logical Photo ID</div><div class="kv-val mono">${esc(f.photoId)}</div>
            <div class="kv-key">SHA-256</div><div class="kv-val mono">${esc(f.sha256 || "—")}</div>
            <div class="kv-key">Size</div><div class="kv-val">${esc(formatBytes(f.sizeBytes))}</div>
            <div class="kv-key">Dimensions</div><div class="kv-val">${f.width && f.height ? esc(`${f.width} × ${f.height}`) : "—"}</div>
            <div class="kv-key">Captured</div><div class="kv-val">${esc(f.takenAt || "—")} <span class="muted">(${esc(f.takenAtSource || "unknown")})</span></div>
            <div class="kv-key">Camera</div><div class="kv-val">${esc([f.cameraMake, f.cameraModel].filter(Boolean).join(" ") || "—")}</div>
            <div class="kv-key">GPS (private)</div><div class="kv-val">${gpsHtml}</div>
            <div class="kv-key">Revision</div><div class="kv-val mono">${esc(f.headRevisionId || "—")}</div>
            <div class="kv-key">Modified</div><div class="kv-val">${esc(formatTimestamp(f.modifiedTime))}</div>
            <div class="kv-key">Last Scan Run</div><div class="kv-val mono">${esc(f.lastScanRunId || "—")}</div>
          </div>
          ${photo ? `<div><div class="section-heading">Logical Photo Override</div><pre class="json-box">${esc(JSON.stringify(photo, null, 2))}</pre></div>` : ""}
          <div>
            <div class="section-heading">Version History (v${esc(f.currentVersion ?? 1)})</div>
            ${versionsHtml}
          </div>
          `
        );
      } catch (err) {
        openDrawer("Error", `<div class="banner err">${esc(err.message)}</div>`);
      }
    }

    // --- Inspector Views ---

    async function renderOverview() {
      viewContent.innerHTML = `<p class="muted">Loading latest scan runs and events...</p>`;
      const [roots, runs, eventsRes] = await Promise.all([
        state.roots.length ? state.roots : catalog.fetchScanRoots(),
        catalog.fetchScanRuns(5),
        catalog.fetchEvents({ pageSize: 15 }),
      ]);
      state.roots = roots;
      state.runs = runs;
      const latest = runs[0];

      const latestHtml = latest
        ? `
          <div class="kv-grid">
            <div class="kv-key">Run ID</div><div class="kv-val mono">${esc(latest.runId)}</div>
            <div class="kv-key">Mode / Status</div><div class="kv-val">${esc(latest.mode)} &middot; ${stateBadge(latest.status)}</div>
            <div class="kv-key">Completed</div><div class="kv-val">${esc(formatTimestamp(latest.completedAt || latest.startedAt))}</div>
            <div class="kv-key">Config Hash</div><div class="kv-val mono">${esc((latest.configHash || "").slice(0, 20))}...</div>
            <div class="kv-key">Summary</div><div class="kv-val mono">${esc(JSON.stringify(latest.summary || {}))}</div>
          </div>`
        : `<p class="muted">No scan runs recorded yet.</p>`;

      const eventsHtml = eventsRes.items.length
        ? eventsRes.items
            .map(
              (e) => `
              <div class="item-card">
                <div class="item-row">
                  <span class="badge info">${esc(e.eventType)}</span>
                  <span class="muted" style="font-size:0.75rem;">${esc(formatTimestamp(e.occurredAt))}</span>
                </div>
                <div class="mono muted">${esc(e.relPath || e.entityId)}</div>
              </div>`
            )
            .join("")
        : `<p class="muted">No scan events yet.</p>`;

      viewContent.innerHTML = `
        <div class="panel">
          <div class="section-heading">Latest Scan Run</div>
          ${latestHtml}
        </div>
        <div class="panel">
          <div class="section-heading">Recent State-Change Events</div>
          <div class="list-stack">${eventsHtml}</div>
        </div>`;
    }

    async function renderFolders() {
      viewContent.innerHTML = `<p class="muted">Loading folders...</p>`;
      if (!state.folders.length) {
        state.folders = await catalog.fetchFolders();
      }
      if (!state.folders.length) {
        viewContent.innerHTML = `<div class="panel muted">No folders indexed yet.</div>`;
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
          switchTab("files");
        });
      });
    }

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
      drawFilesView();
    }

    function drawFilesView() {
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

      const rowsDesktop = state.files.items
        .map(
          (f) => `
          <tr>
            <td><button class="link-btn" data-file-id="${esc(f.driveFileId || f.id)}">${esc(f.name)}</button><div class="muted mono" style="font-size:0.74rem;">${esc(f.relPath)}</div></td>
            <td>${stateBadge(f.state)}</td>
            <td>${esc(f.ext || "")}</td>
            <td>${esc(formatBytes(f.sizeBytes))}</td>
            <td>${esc((f.takenAt || "").slice(0, 10) || "—")}</td>
            <td>${f.hasGps ? `<span class="badge ok">GPS</span>` : `<span class="muted">—</span>`}</td>
          </tr>`
        )
        .join("");

      const cardsMobile = state.files.items
        .map(
          (f) => `
          <div class="item-card">
            <div class="item-row">
              <button class="link-btn" data-file-id="${esc(f.driveFileId || f.id)}">${esc(f.name)}</button>
              ${stateBadge(f.state)}
            </div>
            <div class="muted" style="font-size:0.78rem;">${esc(formatBytes(f.sizeBytes))} &middot; ${esc(f.ext || "")} &middot; ${esc((f.takenAt || "").slice(0, 10) || "—")} ${f.hasGps ? "&middot; GPS" : ""}</div>
          </div>`
        )
        .join("");

      viewContent.innerHTML = `
        <div class="toolbar">
          <select id="filterFolder"><option value="">All folders</option>${folderOpts}</select>
          <select id="filterYear"><option value="">All years</option>${yearOpts}</select>
          <select id="filterState">
            <option value="all" ${state.files.filterState === "all" ? "selected" : ""}>All states</option>
            <option value="present" ${state.files.filterState === "present" ? "selected" : ""}>Present</option>
            <option value="missing" ${state.files.filterState === "missing" ? "selected" : ""}>Missing</option>
          </select>
          <span class="muted" style="font-size:0.8rem;">Showing ${state.files.items.length} loaded</span>
        </div>
        <div class="table-wrap desktop-only">
          <table>
            <thead><tr><th>File</th><th>State</th><th>Ext</th><th>Size</th><th>Taken</th><th>GPS</th></tr></thead>
            <tbody>${rowsDesktop || `<tr><td colspan="6" class="muted">No files match this filter.</td></tr>`}</tbody>
          </table>
        </div>
        <div class="list-stack mobile-only">
          ${cardsMobile || `<div class="panel muted">No files match this filter.</div>`}
        </div>
        ${state.files.cursor ? `<div class="pager"><button id="loadMoreFiles" class="secondary">Load next 50</button></div>` : ""}`;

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
      const more = document.getElementById("loadMoreFiles");
      if (more) more.addEventListener("click", () => loadFilesPage(true));
    }

    async function renderFiles() {
      viewContent.innerHTML = `<p class="muted">Loading files...</p>`;
      if (!state.folders.length) {
        state.folders = await catalog.fetchFolders();
      }
      await loadFilesPage(false);
    }

    async function renderDuplicates() {
      viewContent.innerHTML = `<p class="muted">Loading duplicate groups...</p>`;
      const res = await catalog.fetchDuplicates({ pageSize: 50 });
      state.duplicates.items = res.items;
      if (!res.items.length) {
        viewContent.innerHTML = `<div class="panel muted">No exact SHA-256 duplicates detected.</div>`;
        return;
      }
      viewContent.innerHTML = `<div class="list-stack">${res.items
        .map(
          (g) => `
          <div class="panel" style="margin-bottom:0;">
            <div class="item-row" style="margin-bottom:0.45rem;">
              <span class="mono">${esc((g.sha256 || "").slice(0, 24))}...</span>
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

      viewContent.querySelectorAll("[data-dup-file]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.dupFile));
      });
    }

    async function renderFindings() {
      viewContent.innerHTML = `<p class="muted">Loading findings...</p>`;
      const res = await catalog.fetchFindings({ state: state.findings.filterState, pageSize: 50 });
      if (!res.items.length) {
        viewContent.innerHTML = `<div class="panel muted">No unclassified findings recorded — every Drive item matched a supported media extension with a SHA-256 checksum.</div>`;
        return;
      }
      viewContent.innerHTML = `<div class="list-stack">${res.items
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

    async function renderRuns() {
      viewContent.innerHTML = `<p class="muted">Loading scan runs & root config...</p>`;
      const [roots, runs] = await Promise.all([
        catalog.fetchScanRoots(),
        catalog.fetchScanRuns(20),
      ]);
      state.roots = roots;
      state.runs = runs;

      const rootsHtml = roots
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
        .join("");

      const runsHtml = runs
        .map(
          (r) => `
          <div class="item-card">
            <div class="item-row">
              <span class="mono">${esc(r.runId)}</span>
              <div class="chip-row"><span class="badge info">${esc(r.mode)}</span> ${stateBadge(r.status)}</div>
            </div>
            <div class="muted" style="font-size:0.78rem;">${esc(formatTimestamp(r.startedAt))} &middot; v${esc(r.scannerVersion)} &middot; hash ${esc((r.configHash || "").slice(0, 12))}</div>
            <div class="mono muted" style="font-size:0.76rem;">${esc(JSON.stringify(r.summary || {}))}</div>
          </div>`
        )
        .join("");

      viewContent.innerHTML = `
        <div class="section-heading">Scan Roots & Reproducibility Config</div>
        ${rootsHtml || `<div class="panel muted">No scan roots found.</div>`}
        <div class="section-heading" style="margin-top:1rem;">Scan Run History</div>
        <div class="list-stack">${runsHtml || `<div class="panel muted">No scan runs yet.</div>`}</div>`;
    }

    async function loadEventsPage(append = false) {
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
      drawEventsView();
    }

    function drawEventsView() {
      const types = ["all", "file_discovered", "file_moved", "file_modified", "file_missing", "file_restored", "finding_created", "finding_classified", "hash_conflict", "root_unavailable"];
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

      viewContent.innerHTML = `
        <div class="toolbar">
          <select id="eventTypeFilter">${opts}</select>
          <span class="muted" style="font-size:0.8rem;">Showing ${state.events.items.length} loaded</span>
        </div>
        <div class="list-stack">${itemsHtml || `<div class="panel muted">No events found.</div>`}</div>
        ${state.events.cursor ? `<div class="pager"><button id="loadMoreEvents" class="secondary">Load next 50</button></div>` : ""}`;

      document.getElementById("eventTypeFilter").addEventListener("change", (e) => {
        state.events.filterType = e.target.value;
        loadEventsPage(false);
      });
      viewContent.querySelectorAll("[data-ev-file]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.evFile));
      });
      const more = document.getElementById("loadMoreEvents");
      if (more) more.addEventListener("click", () => loadEventsPage(true));
    }

    async function renderEvents() {
      viewContent.innerHTML = `<p class="muted">Loading audit events...</p>`;
      await loadEventsPage(false);
    }

    const tabRenderers = {
      overview: renderOverview,
      folders: renderFolders,
      files: renderFiles,
      duplicates: renderDuplicates,
      findings: renderFindings,
      runs: renderRuns,
      events: renderEvents,
    };

    async function switchTab(tab) {
      state.activeTab = tab;
      document.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tab);
      });
      try {
        await (tabRenderers[tab] || renderOverview)();
      } catch (err) {
        viewContent.innerHTML = `<div class="banner err">Failed to load ${esc(tab)}: ${esc(err.message)}</div>`;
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
        return;
      }

      userEmailEl.textContent = user.email || "";
      authBtn.textContent = "Sign out";
      authBtn.classList.add("secondary");

      try {
        await catalog.checkAuthorized();
        state.authorized = true;
        authNotice.classList.add("hidden");
        workspace.classList.remove("hidden");
        switchTab(state.activeTab);
      } catch (err) {
        state.authorized = false;
        workspace.classList.add("hidden");
        authNotice.className = "banner warn";
        authNotice.textContent =
          `Signed in as ${user.email}, but this account is not allowlisted to inspect the private photo catalog.`;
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
