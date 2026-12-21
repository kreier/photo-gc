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
    else if (s === "partial" || s === "current" || s === "quarantined" || s === "pending") cls = "warn";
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
    const appVersionEl = document.getElementById("appVersion");
    const footerVersionEl = document.getElementById("footerVersion");
    if (appVersionEl) appVersionEl.textContent = `v${APP_VERSION}`;
    if (footerVersionEl) footerVersionEl.textContent = `photo-gc v${APP_VERSION}`;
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
    const connectDriveBtn = document.getElementById("connectDriveBtn");
    const drivePreviewStatus = document.getElementById("drivePreviewStatus");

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
    const catalog = new CatalogClient(db, (reads, writes) => {
      const rTxt = `${reads} read${reads === 1 ? "" : "s"}`;
      const wTxt = writes > 0 ? ` · ${writes} write${writes === 1 ? "" : "s"}` : "";
      readsEl.textContent = rTxt + wTxt;
    });

    const state = {
      authorized: false,
      driveToken: null, // Strictly in-memory OAuth access token for Drive previews.
      previewCache: new Map(), // driveFileId -> preview result / blobUrl
      activeTab: "overview",
      stats: null,
      folders: [],
      roots: [],
      runs: [],
      files: { items: [], cursor: null, filterParent: "", filterYear: "", filterState: "all" },
      locations: { items: [], cursor: null },
      duplicates: { items: [], cursor: null },
      operations: { items: [], cursor: null, filterStatus: "all" },
      findings: { items: [], cursor: null, filterState: "all" },
      events: { items: [], cursor: null, filterType: "all", filterRunId: "" },
    };

    function updateDriveStatusUi() {
      if (state.driveToken) {
        drivePreviewStatus.textContent = "Drive previews connected (session only)";
        connectDriveBtn.textContent = "Disconnect previews";
      } else {
        drivePreviewStatus.textContent = "";
        connectDriveBtn.textContent = "Connect Drive previews";
      }
    }

    async function connectDrivePreviews() {
      const provider = new firebase.auth.GoogleAuthProvider();
      provider.addScope("https://www.googleapis.com/auth/drive.readonly");
      const result = auth.currentUser
        ? await auth.currentUser.reauthenticateWithPopup(provider)
        : await auth.signInWithPopup(provider);
      const token = result?.credential?.accessToken || null;
      if (!token) {
        throw new Error("Google did not return an OAuth access token.");
      }
      state.driveToken = token;
      updateDriveStatusUi();
      if (state.activeTab === "files") drawFilesView();
      return token;
    }

    connectDriveBtn.addEventListener("click", async () => {
      if (state.driveToken) {
        state.driveToken = null;
        state.previewCache.clear();
        updateDriveStatusUi();
        if (state.activeTab === "files") drawFilesView();
        return;
      }
      try {
        await connectDrivePreviews();
      } catch (err) {
        drivePreviewStatus.textContent = `Drive connect failed: ${err.message}`;
      }
    });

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
        const driveUrl = `https://drive.google.com/file/d/${encodeURIComponent(driveFileId)}/view`;

        openDrawer(
          effectiveTitle,
          `
          <div id="previewSlot" class="preview-box">
            ${
              state.driveToken
                ? `<span class="muted" style="font-size:0.8rem;">Loading Drive preview…</span>`
                : `<button id="drawerConnectDriveBtn" type="button">Load preview from Google Drive</button>
                   <span class="muted" style="font-size:0.76rem;">Grants temporary read-only preview access in this tab (0 Firebase bandwidth).</span>`
            }
            <a href="${driveUrl}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open in Google Drive</a>
          </div>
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
                <button type="submit">Save overrides (1 write)</button>
                <span id="metaSaveMsg" class="muted" style="font-size:0.78rem;"></span>
              </div>
            </form>
          </div>

          <div class="action-box">
            <div class="section-heading" style="margin-bottom:0.2rem;">
              <span>Safe Drive Actions</span>
              <span class="muted" style="font-size:0.72rem;">Queued for approval</span>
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

        // Fetch live Drive thumbnail asynchronously if connected, with Bearer-blob fallback & diagnostics.
        const loadDetailPreview = async () => {
          const slot = document.getElementById("previewSlot");
          if (!slot || !state.driveToken) return;
          try {
            const preview = await catalog.fetchDrivePreview(driveFileId, state.driveToken);
            if (preview.status === "expired") {
              state.driveToken = null;
              updateDriveStatusUi();
              slot.innerHTML = `<span class="muted" style="font-size:0.8rem;">Drive preview token expired (HTTP 401) — reconnect below.</span><button id="drawerConnectDriveBtn" type="button">Reconnect Drive previews</button><a href="${driveUrl}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open in Google Drive</a>`;
              const rb = document.getElementById("drawerConnectDriveBtn");
              if (rb) rb.addEventListener("click", handleDrawerConnect);
              return;
            }
            if (preview.status === "error") {
              slot.innerHTML = `<span class="muted" style="font-size:0.8rem;color:var(--warn);">Drive API HTTP ${esc(preview.code)}${preview.detail ? `: ${esc(preview.detail)}` : ""}</span><a href="${driveUrl}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open in Google Drive</a>`;
              return;
            }
            const viewUrl = preview.webViewLink || driveUrl;
            const fallbackToBlob = async (reason) => {
              const isImage = (f.mimeType || preview.mimeType || "").startsWith("image/");
              const sizeOk = (f.sizeBytes || preview.sizeBytes || 0) <= 10 * 1024 * 1024;
              if (isImage && sizeOk && state.driveToken) {
                slot.innerHTML = `<span class="muted" style="font-size:0.8rem;">Loading image via Drive API…</span>`;
                const blobUrl = await catalog.fetchDriveMediaBlobUrl(
                  driveFileId,
                  state.driveToken,
                  f.mimeType || preview.mimeType
                );
                if (blobUrl) {
                  slot.innerHTML = `<img src="${blobUrl}" alt="${esc(effectiveTitle)}" class="preview-img" /><a href="${esc(viewUrl)}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open full image in Google Drive</a>`;
                  return;
                }
              }
              slot.innerHTML = `<span class="muted" style="font-size:0.8rem;">${esc(reason)}</span><a href="${esc(viewUrl)}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open full image in Google Drive</a>`;
            };

            if (preview.thumbnailLink) {
              slot.innerHTML = `<img id="drawerPreviewImg" src="${esc(preview.thumbnailLink)}" alt="${esc(effectiveTitle)}" class="preview-img" referrerpolicy="no-referrer" /><a href="${esc(viewUrl)}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open full image in Google Drive</a>`;
              const imgEl = document.getElementById("drawerPreviewImg");
              if (imgEl) {
                imgEl.addEventListener("error", () => {
                  fallbackToBlob("Drive thumbnail URL blocked by browser/CORS — tap link below to view.");
                }, { once: true });
              }
            } else {
              await fallbackToBlob("No thumbnail generated by Drive yet for this file.");
            }
          } catch (err) {
            slot.innerHTML = `<span class="muted" style="font-size:0.8rem;color:var(--warn);">Preview error: ${esc(err.message)}</span><a href="${driveUrl}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open in Google Drive</a>`;
          }
        };

        const handleDrawerConnect = async () => {
          const slot = document.getElementById("previewSlot");
          if (slot) slot.innerHTML = `<span class="muted" style="font-size:0.8rem;">Waiting for Google permission popup…</span>`;
          try {
            await connectDrivePreviews();
            await loadDetailPreview();
          } catch (err) {
            drivePreviewStatus.textContent = `Drive connect failed: ${err.message}`;
            if (slot) {
              slot.innerHTML = `<span class="muted" style="font-size:0.8rem;color:var(--warn);">Could not connect Drive: ${esc(err.message)}</span><button id="drawerConnectDriveBtn" type="button">Try again</button><a href="${driveUrl}" target="_blank" rel="noopener" style="font-size:0.82rem;">Open in Google Drive</a>`;
              const retryBtn = document.getElementById("drawerConnectDriveBtn");
              if (retryBtn) retryBtn.addEventListener("click", handleDrawerConnect);
            }
          }
        };

        if (state.driveToken) {
          loadDetailPreview();
        } else {
          const dBtn = document.getElementById("drawerConnectDriveBtn");
          if (dBtn) dBtn.addEventListener("click", handleDrawerConnect);
        }

        // Save manual overrides (1 write, never mutates extracted EXIF).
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

        // Safe operation queue buttons.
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
              reason: "Queued from Data Inspector",
            });
            opMsg.textContent = `Queued quarantine op ${op.id} (pending approval in Operations tab).`;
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
                reason: "Queued move from Data Inspector",
              });
              opMsg.textContent = `Queued move op ${op.id} (pending approval in Operations tab).`;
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
              reason: "Queued rename from Data Inspector",
            });
            opMsg.textContent = `Queued rename op ${op.id} (pending approval in Operations tab).`;
          } catch (err) {
            opMsg.textContent = `Error: ${err.message}`;
          }
        });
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
          (f) => {
            const fid = f.driveFileId || f.id;
            const thumb = state.driveToken
              ? `<img class="thumb-sm" data-thumb-id="${esc(fid)}" alt="" referrerpolicy="no-referrer" />`
              : "";
            return `
          <tr>
            <td><div class="file-cell">${thumb}<div><button class="link-btn" data-file-id="${esc(fid)}">${esc(f.manual?.title || f.name)}</button><div class="muted mono" style="font-size:0.74rem;">${esc(f.relPath)}</div></div></div></td>
            <td>${stateBadge(f.state)}</td>
            <td>${esc(f.ext || "")}</td>
            <td>${esc(formatBytes(f.sizeBytes))}</td>
            <td>${esc((f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—")}</td>
            <td>${f.hasGps ? `<span class="badge ok">GPS</span>` : `<span class="muted">—</span>`}</td>
          </tr>`;
          }
        )
        .join("");

      const cardsMobile = state.files.items
        .map(
          (f) => {
            const fid = f.driveFileId || f.id;
            const thumb = state.driveToken
              ? `<img class="thumb-sm" data-thumb-id="${esc(fid)}" alt="" referrerpolicy="no-referrer" />`
              : "";
            return `
          <div class="item-card">
            <div class="file-cell" style="justify-content:space-between;">
              <div class="file-cell" style="min-width:0;">${thumb}<button class="link-btn" data-file-id="${esc(fid)}">${esc(f.manual?.title || f.name)}</button></div>
              ${stateBadge(f.state)}
            </div>
            <div class="muted" style="font-size:0.78rem;">${esc(formatBytes(f.sizeBytes))} &middot; ${esc(f.ext || "")} &middot; ${esc((f.manual?.takenAt || f.takenAt || "").slice(0, 10) || "—")} ${f.hasGps ? "&middot; GPS" : ""}</div>
          </div>`;
          }
        )
        .join("");

      viewContent.innerHTML = `
        <div class="toolbar">
          <select id="filterFolder"><option value="">All folders</option>${folderOpts}</select>
          <select id="filterYear"><option value="">All years</option>${yearOpts}</select>
          <select id="filterState">
            <option value="all" ${state.files.filterState === "all" ? "selected" : ""}>All states</option>
            <option value="present" ${state.files.filterState === "present" ? "selected" : ""}>Present</option>
            <option value="quarantined" ${state.files.filterState === "quarantined" ? "selected" : ""}>Quarantined</option>
            <option value="missing" ${state.files.filterState === "missing" ? "selected" : ""}>Missing</option>
          </select>
          ${!state.driveToken ? `<button id="filesConnectDriveBtn" type="button" style="font-size:0.78rem;padding:0.35rem 0.65rem;">Show thumbnails</button>` : ""}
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
      const filesConnectBtn = document.getElementById("filesConnectDriveBtn");
      if (filesConnectBtn) {
        filesConnectBtn.addEventListener("click", async () => {
          filesConnectBtn.disabled = true;
          filesConnectBtn.textContent = "Connecting…";
          try {
            await connectDrivePreviews();
          } catch (err) {
            filesConnectBtn.disabled = false;
            filesConnectBtn.textContent = "Show thumbnails";
            drivePreviewStatus.textContent = `Drive connect failed: ${err.message}`;
          }
        });
      }
      viewContent.querySelectorAll("[data-file-id]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.fileId));
      });
      if (state.driveToken) {
        const imgs = Array.from(viewContent.querySelectorAll("img[data-thumb-id]"));
        const loadThumb = async (imgEl) => {
          const id = imgEl.dataset.thumbId;
          if (!id || !state.driveToken || imgEl.dataset.loaded) return;
          imgEl.dataset.loaded = "1";
          if (state.previewCache.has(id)) {
            const cached = state.previewCache.get(id);
            if (cached) imgEl.src = cached;
            return;
          }
          try {
            const p = await catalog.fetchDrivePreview(id, state.driveToken);
            if (p.status === "ok" && p.thumbnailLink) {
              state.previewCache.set(id, p.thumbnailLink);
              imgEl.src = p.thumbnailLink;
            } else {
              state.previewCache.set(id, null);
              if (p.status === "expired") {
                state.driveToken = null;
                updateDriveStatusUi();
              }
            }
          } catch (_) {
            state.previewCache.set(id, null);
          }
        };
        if ("IntersectionObserver" in window) {
          const observer = new IntersectionObserver((entries, obs) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                obs.unobserve(entry.target);
                loadThumb(entry.target);
              }
            }
          }, { rootMargin: "120px" });
          imgs.forEach((img) => observer.observe(img));
        } else {
          imgs.slice(0, 20).forEach(loadThumb);
        }
      }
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
      drawLocationsView();
    }

    function drawLocationsView() {
      const clusters = new Map();
      for (const f of state.locations.items) {
        if (!f.gps || typeof f.gps.lat !== "number" || typeof f.gps.lng !== "number") continue;
        // Group roughly into ~1.1 km cells (0.01 deg).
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

      viewContent.innerHTML = `
        <div class="banner">Private GPS clusters (~1 km grid) built from <strong>${state.locations.items.length}</strong> loaded geotagged files (out of ${(state.stats?.hasGpsCount ?? 0).toLocaleString()} total).</div>
        <div class="list-stack">${cards || `<div class="panel muted">No geotagged photos loaded.</div>`}</div>
        ${state.locations.cursor ? `<div class="pager"><button id="loadMoreLocations" class="secondary">Load next 100 geotagged files</button></div>` : ""}`;

      viewContent.querySelectorAll("[data-loc-file]").forEach((btn) => {
        btn.addEventListener("click", () => showFileDetail(btn.dataset.locFile));
      });
      const more = document.getElementById("loadMoreLocations");
      if (more) more.addEventListener("click", () => loadLocationsPage(true));
    }

    async function renderLocations() {
      viewContent.innerHTML = `<p class="muted">Loading geotagged files...</p>`;
      await loadLocationsPage(false);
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

    async function loadOperations() {
      const res = await catalog.fetchOperations({
        status: state.operations.filterStatus,
        pageSize: 50,
      });
      state.operations.items = res.items;
      drawOperationsView();
    }

    function drawOperationsView() {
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

      viewContent.innerHTML = `
        <div class="panel">
          <div class="section-heading">Safe Operations Worker (Phase 4)</div>
          <p class="muted" style="font-size:0.82rem;margin-bottom:0.5rem;">
            Approved operations run out-of-band via <code>kreier.sync@gmail.com</code> OAuth2 with pre- and post-flight SHA-256 verification. Permanent deletion is disabled by design.
          </p>
          <pre class="json-box">PYTHONPATH=src .venv/bin/python -m photo_gc apply-ops --root-folder-id &lt;FOLDER_ID&gt; --execute</pre>
        </div>
        <div class="toolbar">
          <select id="opStatusFilter">${opts}</select>
          <span class="muted" style="font-size:0.8rem;">${state.operations.items.length} operation(s)</span>
        </div>
        <div class="list-stack">${cards || `<div class="panel muted">No operations queued yet. Open any file in Files or Duplicates to queue a reversible Quarantine, Move, or Rename.</div>`}</div>`;

      document.getElementById("opStatusFilter").addEventListener("change", (e) => {
        state.operations.filterStatus = e.target.value;
        loadOperations();
      });
      viewContent.querySelectorAll("[data-op-file]").forEach((b) => {
        b.addEventListener("click", () => showFileDetail(b.dataset.opFile));
      });
      viewContent.querySelectorAll("[data-op-approve]").forEach((b) => {
        b.addEventListener("click", async () => {
          await catalog.updateOperationStatus(b.dataset.opApprove, "approved");
          await loadOperations();
        });
      });
      viewContent.querySelectorAll("[data-op-cancel]").forEach((b) => {
        b.addEventListener("click", async () => {
          await catalog.updateOperationStatus(b.dataset.opCancel, "cancelled");
          await loadOperations();
        });
      });
      viewContent.querySelectorAll("[data-op-revert]").forEach((b) => {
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
          await loadOperations();
        });
      });
    }

    async function renderOperations() {
      viewContent.innerHTML = `<p class="muted">Loading operations queue...</p>`;
      await loadOperations();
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
      locations: renderLocations,
      duplicates: renderDuplicates,
      operations: renderOperations,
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
        state.driveToken = null;
        updateDriveStatusUi();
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
        updateDriveStatusUi();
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
