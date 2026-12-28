"use strict";

/**
 * Pure request-parsing, Bearer-auth verification, entry-mapping, and pagination
 * logic for `GET /api/v1/index`, conforming strictly to `kreier/photo-diff`
 * `spec/openapi.yaml` and `spec/index.schema.json` (`schema_version: "1.0"`).
 *
 * Zero Firebase / Google SDK imports so this module can be unit-tested directly
 * with `node --test` and validated against the upstream JSON Schema.
 */

const crypto = require("crypto");
const posix = require("path").posix;

const SCHEMA_VERSION = "1.0";
const SOURCE_ID = "photo-gc";
const DEFAULT_LIMIT = 5000;
const MAX_LIMIT = 50000;
const SHA256_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const VALID_STATUSES = ["active", "quarantined", "deleted", "missing"];

/**
 * Constant-time Bearer token check.
 * Returns `{ ok: true }` or `{ ok: false, error, message }`.
 */
function verifyBearerToken(authHeader, expectedToken) {
  if (!expectedToken || typeof expectedToken !== "string" || !expectedToken.trim()) {
    return {
      ok: false,
      statusCode: 401,
      error: "unauthorized",
      message: "API Bearer token is not configured on the server.",
    };
  }
  const raw = typeof authHeader === "string" ? authHeader.trim() : "";
  if (!raw.toLowerCase().startsWith("bearer ")) {
    return {
      ok: false,
      statusCode: 401,
      error: "unauthorized",
      message: "Valid Bearer token required.",
    };
  }
  const provided = raw.slice(7).trim();
  const expectedBuf = Buffer.from(expectedToken.trim(), "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return {
      ok: false,
      statusCode: 401,
      error: "unauthorized",
      message: "Valid Bearer token required.",
    };
  }
  if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      ok: false,
      statusCode: 401,
      error: "unauthorized",
      message: "Valid Bearer token required.",
    };
  }
  return { ok: true };
}

/**
 * Normalize a relative library path to POSIX UTF-8 NFC with no leading slash
 * and no `..` traversal segments (matches spec pattern `^(?!/)(?!.*(?:^|/)\.\.(?:/|$)).+`).
 */
function normalizePosixPath(rawPath) {
  let p = String(rawPath || "").normalize("NFC").replace(/\\/g, "/").trim();
  p = p.replace(/^\/+/, "");
  while (p.startsWith("./")) {
    p = p.slice(2);
  }
  if (!p) return "";
  const normalized = posix.normalize(p).replace(/^\/+/, "");
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized.endsWith("/..")
  ) {
    return "";
  }
  return normalized;
}

/**
 * Convert Firestore Timestamp, Date, ISO string, or EXIF string to strict
 * UTC ISO 8601 (`YYYY-MM-DDTHH:MM:SSZ`), or `null` if invalid/missing.
 */
function toUtcIso(val) {
  if (!val) return null;
  if (typeof val === "object" && typeof val.toDate === "function") {
    const d = val.toDate();
    return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  const s = String(val).trim();
  if (!s) return null;
  if (ISO_UTC_RE.test(s)) return s;
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function normalizeSha256(val) {
  if (typeof val !== "string") return null;
  const lower = val.trim().toLowerCase();
  return SHA256_RE.test(lower) ? lower : null;
}

/**
 * Map internal `photo-gc` file state & rootRole into `photo-diff` status enum:
 * `active` | `quarantined` | `deleted` | `missing`, or `null` to skip (`excluded`).
 */
function mapFileStateToDiffStatus(state, rootRole) {
  const s = String(state || "present").toLowerCase();
  const r = String(rootRole || "staging").toLowerCase();
  if (s === "excluded") return null;
  if (s === "purged" || s === "trashed" || s === "deleted") return "deleted";
  if (s === "quarantined") return "quarantined";
  if (s === "missing") return "missing";
  if (s === "present") return r === "quarantine" ? "quarantined" : "active";
  return "active";
}

/**
 * Map a Firestore `files/{driveFileId}` document to a schema-strict
 * `photo-diff` entry (`additionalProperties: false`).
 */
function mapFileDocToEntry(docId, doc) {
  if (!doc || typeof doc !== "object") return null;
  const status = mapFileStateToDiffStatus(doc.state, doc.rootRole);
  if (!status) return null;

  const entryPath = normalizePosixPath(doc.relPath || doc.name || docId);
  if (!entryPath) return null;

  const rawOrig =
    doc.originalRelPath ||
    (doc.tombstoneMatch && doc.tombstoneMatch.originalRelPath) ||
    null;
  const originalPath = rawOrig ? normalizePosixPath(rawOrig) || null : null;

  let reason = null;
  if (status === "deleted") {
    reason = doc.deleteReason || (doc.tombstoneMatch && doc.tombstoneMatch.reasonCode) || "deleted";
  } else if (status === "quarantined") {
    reason = doc.quarantineReason || (doc.tombstoneMatch && doc.tombstoneMatch.reasonCode) || "quarantined";
  } else if (status === "missing") {
    reason = "not_found_on_last_scan";
  }

  const sizeBytes = Math.max(0, Math.round(Number(doc.sizeBytes) || 0));
  const firstSeenAt = toUtcIso(doc.firstSeenAt || doc.createdTime);
  const updatedAt = toUtcIso(
    doc.lastSeenAt ||
      doc.purgedAt ||
      doc.quarantinedAt ||
      doc.curationUpdatedAt ||
      doc.modifiedTime ||
      doc.firstSeenAt
  );

  return {
    id: String(doc.driveFileId || docId),
    path: entryPath,
    original_path: originalPath,
    size_bytes: sizeBytes,
    sha256: normalizeSha256(doc.sha256),
    status,
    is_canonical: doc.rootRole === "canonical",
    reason,
    mime_type: doc.mimeType ? String(doc.mimeType) : null,
    first_seen_at: firstSeenAt,
    updated_at: updatedAt,
  };
}

function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(token) {
  if (!token || typeof token !== "string") return null;
  try {
    const raw = Buffer.from(token.trim(), "base64url").toString("utf8");
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch (_err) {
    return null;
  }
}

/**
 * Parse and validate query parameters for `GET /api/v1/index`.
 */
function parseIndexQuery(query = {}) {
  const summaryRaw = String(query.summary || "").trim().toLowerCase();
  const isSummary = summaryRaw === "true" || summaryRaw === "1";

  let since = null;
  if (query.since !== undefined && query.since !== null && String(query.since).trim() !== "") {
    since = toUtcIso(query.since);
    if (!since) {
      return {
        ok: false,
        statusCode: 400,
        error: "invalid_since",
        message: "Query parameter 'since' must be a valid ISO 8601 timestamp.",
      };
    }
  }

  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined && query.limit !== null && String(query.limit).trim() !== "") {
    const parsed = Number(query.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      return {
        ok: false,
        statusCode: 400,
        error: "invalid_limit",
        message: `Query parameter 'limit' must be an integer between 1 and ${MAX_LIMIT}.`,
      };
    }
    limit = parsed;
  }

  const cursorRaw =
    query.cursor !== undefined && query.cursor !== null && String(query.cursor).trim() !== ""
      ? String(query.cursor).trim()
      : null;
  let cursor = null;
  if (cursorRaw) {
    cursor = decodeCursor(cursorRaw);
    if (!cursor || typeof cursor.id !== "string" || !cursor.id) {
      return {
        ok: false,
        statusCode: 400,
        error: "invalid_cursor",
        message: "Query parameter 'cursor' is malformed.",
      };
    }
  }

  return {
    ok: true,
    isSummary,
    since,
    limit,
    cursorRaw,
    cursor,
  };
}

function emptyByStatus() {
  return {
    active: { count: 0, size_bytes: 0 },
    quarantined: { count: 0, size_bytes: 0 },
    deleted: { count: 0, size_bytes: 0 },
    missing: { count: 0, size_bytes: 0 },
  };
}

function computeSummaryFromEntries(entries) {
  const byStatus = emptyByStatus();
  let totalBytes = 0;
  let lastModified = null;

  for (const e of entries || []) {
    if (!e || !byStatus[e.status]) continue;
    const sz = Math.max(0, Math.round(Number(e.size_bytes) || 0));
    byStatus[e.status].count += 1;
    byStatus[e.status].size_bytes += sz;
    totalBytes += sz;
    if (e.updated_at && (!lastModified || e.updated_at > lastModified)) {
      lastModified = e.updated_at;
    }
  }

  return {
    total_files: (entries || []).length,
    total_bytes: totalBytes,
    by_status: byStatus,
    last_modified: lastModified,
  };
}

/**
 * Deterministic SHA-256 digest of summary state (order-independent) for fast parity checks.
 */
function computeSummaryDigest(byStatus) {
  const canonical = VALID_STATUSES.map(
    (s) => `${s}:${Number(byStatus[s]?.count || 0)}:${Number(byStatus[s]?.size_bytes || 0)}`
  ).join("|");
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Build a `mode: "summary"` response strictly conforming to `spec/index.schema.json`.
 * Reads pre-aggregated `stats/diff_summary` when available, falling back cleanly
 * to `stats/library` (1 Firestore read total, never scanning `files/`).
 */
function buildSummaryResponse({
  diffSummary = null,
  libraryStats = null,
  generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
} = {}) {
  const ts = toUtcIso(generatedAt) || new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  if (diffSummary && diffSummary.by_status) {
    const byStatus = emptyByStatus();
    let totalFiles = 0;
    let totalBytes = 0;
    for (const s of VALID_STATUSES) {
      const b = diffSummary.by_status[s] || {};
      byStatus[s] = {
        count: Math.max(0, Math.round(Number(b.count) || 0)),
        size_bytes: Math.max(0, Math.round(Number(b.size_bytes) || 0)),
      };
      totalFiles += byStatus[s].count;
      totalBytes += byStatus[s].size_bytes;
    }
    return {
      schema_version: SCHEMA_VERSION,
      source: SOURCE_ID,
      generated_at: ts,
      mode: "summary",
      total_files: totalFiles,
      total_bytes: totalBytes,
      digest_sha256: normalizeSha256(diffSummary.digest_sha256) || null,
      last_modified: toUtcIso(diffSummary.last_modified),
      by_status: byStatus,
    };
  }

  const lib = libraryStats || {};
  const activeCount = Math.max(
    0,
    Math.round(
      Number(lib.canonicalFiles > 0 ? lib.canonicalFiles : lib.totalFiles) || 0
    )
  );
  const activeBytes = Math.max(0, Math.round(Number(lib.totalBytes) || 0));
  const quarantinedCount = Math.max(0, Math.round(Number(lib.quarantinedFiles) || 0));
  const deletedCount = Math.max(0, Math.round(Number(lib.purgedFiles) || 0));
  const missingCount = Math.max(0, Math.round(Number(lib.missingFiles) || 0));

  const byStatus = {
    active: { count: activeCount, size_bytes: activeBytes },
    quarantined: { count: quarantinedCount, size_bytes: 0 },
    deleted: { count: deletedCount, size_bytes: 0 },
    missing: { count: missingCount, size_bytes: 0 },
  };
  const totalFiles = activeCount + quarantinedCount + deletedCount + missingCount;

  return {
    schema_version: SCHEMA_VERSION,
    source: SOURCE_ID,
    generated_at: ts,
    mode: "summary",
    total_files: totalFiles,
    total_bytes: activeBytes,
    digest_sha256: null,
    last_modified: toUtcIso(lib.lastSyncedAt),
    by_status: byStatus,
  };
}

/**
 * Build a `mode: "full"` (paginated or `?since=` delta) response strictly
 * conforming to `spec/index.schema.json`.
 */
function buildFullResponse({
  entries,
  totalFiles,
  totalBytes,
  since = null,
  cursorRaw = null,
  nextCursor = null,
  hasMore = false,
  limit = DEFAULT_LIMIT,
  generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
}) {
  const ts = toUtcIso(generatedAt) || new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  let lastModified = null;
  let computedBytes = 0;
  for (const e of entries) {
    computedBytes += Math.max(0, Math.round(Number(e.size_bytes) || 0));
    if (e.updated_at && (!lastModified || e.updated_at > lastModified)) {
      lastModified = e.updated_at;
    }
  }

  return {
    schema_version: SCHEMA_VERSION,
    source: SOURCE_ID,
    generated_at: ts,
    mode: "full",
    total_files:
      typeof totalFiles === "number" && totalFiles >= 0
        ? Math.round(totalFiles)
        : entries.length,
    total_bytes:
      typeof totalBytes === "number" && totalBytes >= 0
        ? Math.round(totalBytes)
        : computedBytes,
    digest_sha256: null,
    since: since ? toUtcIso(since) : null,
    last_modified: lastModified,
    pagination: {
      cursor: cursorRaw || null,
      next_cursor: hasMore ? nextCursor : null,
      has_more: Boolean(hasMore),
      limit,
      returned: entries.length,
    },
    entries,
  };
}

module.exports = {
  SCHEMA_VERSION,
  SOURCE_ID,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  VALID_STATUSES,
  verifyBearerToken,
  normalizePosixPath,
  toUtcIso,
  normalizeSha256,
  mapFileStateToDiffStatus,
  mapFileDocToEntry,
  encodeCursor,
  decodeCursor,
  parseIndexQuery,
  emptyByStatus,
  computeSummaryFromEntries,
  computeSummaryDigest,
  buildSummaryResponse,
  buildFullResponse,
};
