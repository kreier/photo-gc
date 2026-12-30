/**
 * Full-screen keyboard-driven Lightbox with 1-click reversible 5-star ratings,
 * Pick / Reject export flags, inline tags, and Burst Stack filmstrip (ADR-0009).
 *
 * Adapted from kreier/bilder's PhotoGallery Lightbox as a zero-build ES module.
 */

import { esc, formatBytes, parseTagList } from "./curation.js?v=1.5.12";

export class PhotoLightbox {
  constructor({ catalog, onFileUpdated, onOpenInspector }) {
    this.catalog = catalog;
    this.onFileUpdated = onFileUpdated || function () {};
    this.onOpenInspector = onOpenInspector || function () {};

    this.items = [];
    this.currentIndex = -1;
    this.stackMembers = [];
    this.drivePreviewMode = false;
    this.rootEl = null;

    this._onKeyDown = this._handleKeyDown.bind(this);
  }

  _ensureDom() {
    if (this.rootEl) return;
    const el = document.createElement("div");
    el.id = "lightboxBackdrop";
    el.className = "lb-backdrop hidden";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.addEventListener("click", (e) => {
      if (e.target === el) this.close();
    });
    document.body.appendChild(el);
    this.rootEl = el;
  }

  isOpen() {
    return Boolean(this.rootEl && !this.rootEl.classList.contains("hidden"));
  }

  async open(items, startFileId) {
    this._ensureDom();
    this.items = Array.isArray(items) ? items.slice() : [];
    if (!this.items.length) return;
    const idx = this.items.findIndex((f) => (f.driveFileId || f.id) === startFileId);
    this.currentIndex = idx >= 0 ? idx : 0;
    this.drivePreviewMode = false;
    this.rootEl.classList.remove("hidden");
    window.addEventListener("keydown", this._onKeyDown);
    await this._loadCurrent();
  }

  close() {
    if (!this.rootEl) return;
    this.rootEl.classList.add("hidden");
    this.rootEl.innerHTML = "";
    this.stackMembers = [];
    window.removeEventListener("keydown", this._onKeyDown);
  }

  currentFile() {
    return this.items[this.currentIndex] || null;
  }

  async goPrev() {
    if (this.currentIndex > 0) {
      this.currentIndex -= 1;
      this.drivePreviewMode = false;
      await this._loadCurrent();
    }
  }

  async goNext() {
    if (this.currentIndex < this.items.length - 1) {
      this.currentIndex += 1;
      this.drivePreviewMode = false;
      await this._loadCurrent();
    }
  }

  _handleKeyDown(e) {
    if (!this.isOpen()) return;
    const tag = (e.target && e.target.tagName) || "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
      return;
    }
    if (isTyping) return;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      this.goPrev();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      this.goNext();
    } else if (e.key >= "0" && e.key <= "5") {
      e.preventDefault();
      const num = Number(e.key);
      const cur = Number(this.currentFile()?.rating || 0);
      this._setRating(num === cur ? 0 : num);
    } else if (e.key === "p" || e.key === "P") {
      e.preventDefault();
      const next = this.currentFile()?.pickStatus === "pick" ? "neutral" : "pick";
      this._setPickStatus(next);
    } else if (e.key === "x" || e.key === "X") {
      e.preventDefault();
      const next = this.currentFile()?.pickStatus === "reject" ? "neutral" : "reject";
      this._setPickStatus(next);
    } else if ((e.key === "s" || e.key === "S") && this.currentFile()?.stackId) {
      e.preventDefault();
      this._setAsStackWinner(this.currentFile());
    } else if (e.key === "i" || e.key === "I") {
      e.preventDefault();
      const f = this.currentFile();
      if (f) {
        this.close();
        this.onOpenInspector(f.driveFileId || f.id);
      }
    }
  }

  async _setRating(rating) {
    const f = this.currentFile();
    if (!f) return;
    const fid = f.driveFileId || f.id;
    await this.catalog.updateFileCuration(fid, { rating });
    f.rating = rating;
    this._syncMemberInStack(fid, { rating });
    this.onFileUpdated(f);
    this._render();
  }

  async _setPickStatus(pickStatus) {
    const f = this.currentFile();
    if (!f) return;
    const fid = f.driveFileId || f.id;
    await this.catalog.updateFileCuration(fid, { pickStatus });
    f.pickStatus = pickStatus;
    this._syncMemberInStack(fid, { pickStatus });
    this.onFileUpdated(f);
    this._render();
  }

  async _setAsStackWinner(targetFile) {
    if (!targetFile || !targetFile.stackId) return;
    await this.catalog.setStackPrimary(targetFile.stackId, targetFile, this.stackMembers);
    const winnerId = targetFile.driveFileId || targetFile.id;
    for (const m of this.stackMembers) {
      const mid = m.driveFileId || m.id;
      m.isStackPrimary = mid === winnerId;
      if (mid === winnerId) m.pickStatus = "pick";
      else if (m.pickStatus === "pick") m.pickStatus = "neutral";
      const inList = this.items.find((x) => (x.driveFileId || x.id) === mid);
      if (inList) {
        inList.isStackPrimary = m.isStackPrimary;
        inList.pickStatus = m.pickStatus;
      }
    }
    this.onFileUpdated(targetFile);
    this._render();
  }

  _syncMemberInStack(fid, patch) {
    const m = this.stackMembers.find((x) => (x.driveFileId || x.id) === fid);
    if (m) Object.assign(m, patch);
  }

  async _loadCurrent() {
    const f = this.currentFile();
    if (!f) return;
    if (f.stackId) {
      try {
        this.stackMembers = await this.catalog.fetchStackMembers(f.stackId);
      } catch (_err) {
        this.stackMembers = [];
      }
    } else {
      this.stackMembers = [];
    }
    this._render();
  }

  _render() {
    const f = this.currentFile();
    if (!f || !this.rootEl) return;
    const fid = f.driveFileId || f.id;
    const title = (f.manual && f.manual.title) || f.name || fid;
    const taken = ((f.manual && f.manual.takenAt) || f.takenAt || "").slice(0, 19).replace("T", " ") || "Undated";
    const cam = [f.cameraMake, f.cameraModel].filter(Boolean).join(" ");
    const dims = f.width && f.height ? `${f.width}×${f.height}` : "";
    const rating = Number(f.rating || 0);
    const pick = f.pickStatus || "neutral";
    const zoneLabel = f.rootRole === "canonical" ? "Curated" : "RAW Staging";
    const zoneCls = f.rootRole === "canonical" ? "ok" : "info";
    const { previewUrl, viewUrl } = this.catalog.getDriveUrls(fid);
    const isImage = String(f.mimeType || "").startsWith("image/");

    const starsHtml = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<button type="button" class="star-btn ${n <= rating ? "lit" : ""}" data-lb-star="${n}" title="${n} star${n > 1 ? "s" : ""} (key ${n})">★</button>`
      )
      .join("");

    const tombWarnHtml = f.previouslyDeleted
      ? `<div class="banner err" style="margin:0;padding:0.45rem 0.7rem;font-size:0.78rem;">
           <strong>Previously Deleted Match:</strong> SHA-256 matches tombstone (${esc(f.tombstoneMatch?.reasonCode || "deleted")}${f.tombstoneMatch?.originalRelPath ? ` from ${esc(f.tombstoneMatch.originalRelPath)}` : ""}).
         </div>`
      : "";

    const stackStripHtml =
      this.stackMembers.length > 1
        ? `<div class="lb-stack-strip">
             <div class="item-row" style="margin-bottom:0.35rem;">
               <span style="font-size:0.78rem;font-weight:600;">⧉ Burst / Stack (${this.stackMembers.length} shots — all kept in archive, Pick exports to iCloud/Google Photos)</span>
               <div class="chip-row">
                 ${!f.isStackPrimary ? `<button type="button" class="ok-btn icon-btn" id="btnLbSetStackPrimary">★ Set This Shot as Burst Winner (S)</button>` : `<span class="badge ok">★ Export Winner</span>`}
               </div>
             </div>
             <div class="lb-filmstrip">
               ${this.stackMembers
                 .map((m, idx) => {
                   const mid = m.driveFileId || m.id;
                   const active = mid === fid;
                   const win = m.pickStatus === "pick" || m.isStackPrimary;
                   return `
                     <button type="button" class="lb-film-item ${active ? "active" : ""} ${win ? "winner" : ""}" data-lb-stack-jump="${esc(mid)}" title="${esc(m.name || mid)}">
                       <span class="lb-film-slot" data-lb-film-thumb="${esc(mid)}" data-thumb-path="${esc(m.thumbStatus === "ready" && m.thumbPath ? m.thumbPath : "")}">#${idx + 1}</span>
                       ${win ? `<span class="lb-film-win">★</span>` : ""}
                     </button>`;
                 })
                 .join("")}
             </div>
           </div>`
        : "";

    const stageMediaHtml =
      this.drivePreviewMode || !isImage
        ? `<iframe src="${esc(previewUrl)}" class="lb-iframe" title="${esc(title)}" allow="autoplay"></iframe>`
        : `<div id="lbImageSlot" class="lb-img-slot"><span class="muted">Loading WebP preview…</span></div>`;

    this.rootEl.innerHTML = `
      <div class="lb-modal">
        <div class="lb-top">
          <div style="min-width:0;">
            <div class="chip-row" style="align-items:center;">
              <strong class="truncate" style="font-size:0.98rem;max-width:440px;">${esc(title)}</strong>
              <span class="badge ${zoneCls}">${esc(zoneLabel)}</span>
              <span class="badge muted">${this.currentIndex + 1} / ${this.items.length}</span>
              ${f.hasGps ? `<span class="badge ok">GPS</span>` : ""}
            </div>
            <div class="muted" style="font-size:0.76rem;">
              ${esc([taken, cam, dims, formatBytes(f.sizeBytes), f.relPath].filter(Boolean).join(" · "))}
            </div>
          </div>
          <div class="chip-row">
            ${isImage ? `<button type="button" class="secondary icon-btn" id="btnLbToggleEmbed">${this.drivePreviewMode ? "WebP Preview" : "High-Res Drive Embed"}</button>` : ""}
            <a href="${esc(viewUrl)}" target="_blank" rel="noopener" class="btn secondary icon-btn" style="display:inline-flex;align-items:center;">Drive ↗</a>
            <button type="button" class="secondary icon-btn" id="btnLbInspector" title="Full Metadata &amp; Safe Move/Quarantine Drawer (I)">Inspector (I)</button>
            <button type="button" class="secondary icon-btn" id="btnLbClose" title="Close (Esc)">✕ Close</button>
          </div>
        </div>

        ${tombWarnHtml}

        <div class="lb-stage">
          <button type="button" class="lb-nav prev" id="btnLbPrev" ${this.currentIndex <= 0 ? "disabled" : ""} aria-label="Previous photo">‹</button>
          ${stageMediaHtml}
          <button type="button" class="lb-nav next" id="btnLbNext" ${this.currentIndex >= this.items.length - 1 ? "disabled" : ""} aria-label="Next photo">›</button>
        </div>

        <div class="lb-curation-bar">
          <div class="chip-row" style="align-items:center;">
            <div class="star-group" aria-label="Star rating">${starsHtml}</div>
            ${rating > 0 ? `<button type="button" class="link-btn muted" id="btnLbClearStars" style="font-size:0.74rem;">Clear</button>` : ""}
            <button type="button" class="${pick === "pick" ? "ok-btn" : "secondary"} icon-btn" id="btnLbPick" title="Toggle Pick for Cloud Export (P)">✓ Pick (P)</button>
            <button type="button" class="${pick === "reject" ? "err-btn" : "secondary"} icon-btn" id="btnLbReject" title="Toggle Reject (X)">✕ Reject (X)</button>
          </div>

          <form id="lbTagForm" class="chip-row" style="align-items:center;">
            ${(f.tags || [])
              .map(
                (t) =>
                  `<span class="badge info">#${esc(t)} <button type="button" class="tag-x" data-lb-rm-tag="${esc(t)}" aria-label="Remove tag ${esc(t)}">×</button></span>`
              )
              .join("")}
            <input type="text" id="lbNewTagInput" placeholder="+ Add tag (e.g. export)…" style="width:165px;padding:0.28rem 0.55rem;font-size:0.78rem;" />
            <button type="submit" class="secondary icon-btn">Tag</button>
          </form>
        </div>

        ${stackStripHtml}
      </div>`;

    document.getElementById("btnLbClose")?.addEventListener("click", () => this.close());
    document.getElementById("btnLbPrev")?.addEventListener("click", () => this.goPrev());
    document.getElementById("btnLbNext")?.addEventListener("click", () => this.goNext());
    document.getElementById("btnLbInspector")?.addEventListener("click", () => {
      this.close();
      this.onOpenInspector(fid);
    });
    document.getElementById("btnLbToggleEmbed")?.addEventListener("click", () => {
      this.drivePreviewMode = !this.drivePreviewMode;
      this._render();
    });

    this.rootEl.querySelectorAll("[data-lb-star]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const n = Number(btn.dataset.lbStar);
        this._setRating(n === rating ? 0 : n);
      });
    });
    document.getElementById("btnLbClearStars")?.addEventListener("click", () => this._setRating(0));
    document.getElementById("btnLbPick")?.addEventListener("click", () => {
      this._setPickStatus(pick === "pick" ? "neutral" : "pick");
    });
    document.getElementById("btnLbReject")?.addEventListener("click", () => {
      this._setPickStatus(pick === "reject" ? "neutral" : "reject");
    });
    document.getElementById("btnLbSetStackPrimary")?.addEventListener("click", () => {
      this._setAsStackWinner(f);
    });

    this.rootEl.querySelectorAll("[data-lb-stack-jump]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const targetId = btn.dataset.lbStackJump;
        let idx = this.items.findIndex((x) => (x.driveFileId || x.id) === targetId);
        if (idx < 0) {
          const member = this.stackMembers.find((m) => (m.driveFileId || m.id) === targetId);
          if (member) {
            this.items.splice(this.currentIndex + 1, 0, member);
            idx = this.currentIndex + 1;
          }
        }
        if (idx >= 0) {
          this.currentIndex = idx;
          this.drivePreviewMode = false;
          this._render();
        }
      });
    });

    document.getElementById("lbTagForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = document.getElementById("lbNewTagInput");
      const raw = (inp?.value || "").trim();
      if (!raw) return;
      const nextTags = parseTagList([...(f.tags || []), ...parseTagList(raw)]);
      await this.catalog.updateFileCuration(fid, { tags: nextTags });
      f.tags = nextTags;
      this.onFileUpdated(f);
      this._render();
    });

    this.rootEl.querySelectorAll("[data-lb-rm-tag]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const rm = btn.dataset.lbRmTag;
        const nextTags = (f.tags || []).filter((t) => t !== rm);
        await this.catalog.updateFileCuration(fid, { tags: nextTags });
        f.tags = nextTags;
        this.onFileUpdated(f);
        this._render();
      });
    });

    // Hydrate main WebP image (generating on-demand if not yet cached).
    if (isImage && !this.drivePreviewMode) {
      const slot = document.getElementById("lbImageSlot");
      this.catalog
        .getThumbnailUrl(f, { generateIfMissing: true })
        .then((res) => {
          if (!this.isOpen() || (this.currentFile()?.driveFileId || this.currentFile()?.id) !== fid) return;
          if (!res || !res.url || !slot) return;
          f.thumbPath = res.thumbPath;
          f.thumbStatus = "ready";
          slot.innerHTML = `<img src="${esc(res.url)}" alt="${esc(title)}" class="lb-img" />`;
        })
        .catch(() => {
          if (slot && this.isOpen()) {
            slot.innerHTML = `<iframe src="${esc(previewUrl)}" class="lb-iframe" title="${esc(title)}" allow="autoplay"></iframe>`;
          }
        });
    }

    // Hydrate burst filmstrip thumbnails from cache.
    this.rootEl.querySelectorAll("[data-lb-film-thumb]").forEach((el) => {
      const path = el.dataset.thumbPath;
      if (!path) return;
      this.catalog.getThumbnailUrlByPath(path).then((url) => {
        if (!url || !el.isConnected) return;
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        el.replaceWith(img);
      });
    });
  }
}
