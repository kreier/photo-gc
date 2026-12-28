"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  verifyBearerToken,
  normalizePosixPath,
  toUtcIso,
  mapFileStateToDiffStatus,
  mapFileDocToEntry,
  encodeCursor,
  decodeCursor,
  parseIndexQuery,
  computeSummaryDigest,
  buildSummaryResponse,
  buildFullResponse,
} = require("./index_api");

const ALLOWED_ENTRY_KEYS = new Set([
  "id",
  "path",
  "original_path",
  "size_bytes",
  "sha256",
  "status",
  "is_canonical",
  "reason",
  "mime_type",
  "first_seen_at",
  "updated_at",
]);

test("verifyBearerToken enforces constant-time exact Bearer matching", () => {
  assert.equal(verifyBearerToken("Bearer secret-123", "secret-123").ok, true);
  assert.equal(verifyBearerToken("bearer secret-123", "secret-123").ok, true);

  assert.equal(verifyBearerToken(undefined, "secret-123").ok, false);
  assert.equal(verifyBearerToken("Basic secret-123", "secret-123").ok, false);
  assert.equal(verifyBearerToken("Bearer secret-124", "secret-123").ok, false);
  assert.equal(verifyBearerToken("Bearer short", "secret-123").ok, false);
  assert.equal(verifyBearerToken("Bearer any", "").ok, false);
});

test("normalizePosixPath handles slashes, NFC, backslashes, and blocks traversal", () => {
  assert.equal(normalizePosixPath("/2024/01/photo.jpg"), "2024/01/photo.jpg");
  assert.equal(normalizePosixPath("./2024\\01\\photo.jpg"), "2024/01/photo.jpg");
  // Decomposed NFD "e\u0301" -> NFC "\u00e9"
  assert.equal(normalizePosixPath("cafe\u0301/pic.jpg"), "caf\u00e9/pic.jpg");
  assert.equal(normalizePosixPath("../secret.jpg"), "");
  assert.equal(normalizePosixPath("2024/../../etc/passwd"), "");
  assert.equal(normalizePosixPath(""), "");
});

test("mapFileDocToEntry conforms strictly to photo-diff entry schema", () => {
  assert.equal(mapFileStateToDiffStatus("present", "canonical"), "active");
  assert.equal(mapFileStateToDiffStatus("present", "quarantine"), "quarantined");
  assert.equal(mapFileStateToDiffStatus("quarantined", "staging"), "quarantined");
  assert.equal(mapFileStateToDiffStatus("purged", "staging"), "deleted");
  assert.equal(mapFileStateToDiffStatus("missing", "canonical"), "missing");
  assert.equal(mapFileStateToDiffStatus("excluded", "canonical"), null);

  const active = mapFileDocToEntry("drive_1", {
    driveFileId: "drive_1",
    relPath: "2024/01/sample.jpg",
    sizeBytes: 3145728,
    sha256: "A".repeat(64),
    state: "present",
    rootRole: "canonical",
    mimeType: "image/jpeg",
    firstSeenAt: "2024-01-15T10:20:30+00:00",
    lastSeenAt: "2026-12-20T08:00:00.123Z",
  });
  assert.equal(active.status, "active");
  assert.equal(active.is_canonical, true);
  assert.equal(active.sha256, "a".repeat(64));
  assert.equal(active.first_seen_at, "2024-01-15T10:20:30Z");
  assert.equal(active.updated_at, "2026-12-20T08:00:00Z");
  for (const k of Object.keys(active)) {
    assert.ok(ALLOWED_ENTRY_KEYS.has(k), `Unexpected key: ${k}`);
  }

  const deleted = mapFileDocToEntry("drive_2", {
    relPath: "_quarantine/_to_purge/2026-12-27/dup.jpg",
    originalRelPath: "2024/dup.jpg",
    sizeBytes: 2048,
    sha256: "b".repeat(64),
    state: "purged",
    rootRole: "staging",
    deleteReason: "exact_duplicate",
    purgedAt: "2026-12-27T12:00:00Z",
  });
  assert.equal(deleted.status, "deleted");
  assert.equal(deleted.is_canonical, false);
  assert.equal(deleted.original_path, "2024/dup.jpg");
  assert.equal(deleted.reason, "exact_duplicate");

  assert.equal(mapFileDocToEntry("excl_1", { state: "excluded", relPath: ".DS_Store" }), null);
  assert.equal(toUtcIso("not-a-date"), null);
});

test("parseIndexQuery validates summary, since, cursor, and limit", () => {
  const s = parseIndexQuery({ summary: "true" });
  assert.equal(s.ok, true);
  assert.equal(s.isSummary, true);

  const cur = encodeCursor({ id: "abc123", u: "2026-12-01T00:00:00Z" });
  assert.deepEqual(decodeCursor(cur), { id: "abc123", u: "2026-12-01T00:00:00Z" });

  const q = parseIndexQuery({ since: "2026-12-01T00:00:00Z", limit: "250", cursor: cur });
  assert.equal(q.ok, true);
  assert.equal(q.since, "2026-12-01T00:00:00Z");
  assert.equal(q.limit, 250);
  assert.deepEqual(q.cursor, { id: "abc123", u: "2026-12-01T00:00:00Z" });

  assert.equal(parseIndexQuery({ limit: "0" }).ok, false);
  assert.equal(parseIndexQuery({ limit: "50001" }).ok, false);
  assert.equal(parseIndexQuery({ since: "nope" }).ok, false);
  assert.equal(parseIndexQuery({ cursor: "!!!bad!!!" }).ok, false);
});

test("buildSummaryResponse and buildFullResponse produce valid spec v1.0 payloads", () => {
  const byStatus = {
    active: { count: 100, size_bytes: 500000 },
    quarantined: { count: 2, size_bytes: 4000 },
    deleted: { count: 1, size_bytes: 2000 },
    missing: { count: 0, size_bytes: 0 },
  };
  const digest = computeSummaryDigest(byStatus);
  const summary = buildSummaryResponse({
    diffSummary: { by_status: byStatus, digest_sha256: digest, last_modified: "2026-12-27T20:00:00Z" },
    generatedAt: "2026-12-28T09:00:00Z",
  });
  assert.equal(summary.schema_version, "1.0");
  assert.equal(summary.source, "photo-gc");
  assert.equal(summary.mode, "summary");
  assert.equal(summary.total_files, 103);
  assert.equal(summary.total_bytes, 506000);
  assert.equal(summary.digest_sha256, digest);
  assert.equal("entries" in summary, false);

  const fallback = buildSummaryResponse({
    libraryStats: {
      canonicalFiles: 50,
      totalBytes: 250000,
      quarantinedFiles: 3,
      purgedFiles: 2,
      missingFiles: 1,
      lastSyncedAt: "2026-12-28T08:00:00Z",
    },
    generatedAt: "2026-12-28T09:00:00Z",
  });
  assert.equal(fallback.total_files, 56);
  assert.equal(fallback.by_status.active.count, 50);
  assert.equal(fallback.by_status.deleted.count, 2);

  const entries = [
    mapFileDocToEntry("f1", {
      relPath: "2024/a.jpg",
      sizeBytes: 1234,
      sha256: "a".repeat(64),
      state: "present",
      rootRole: "canonical",
      mimeType: "image/jpeg",
      lastSeenAt: "2026-12-27T18:00:00Z",
    }),
  ];
  const full = buildFullResponse({
    entries,
    totalFiles: 10,
    totalBytes: 12340,
    hasMore: true,
    nextCursor: encodeCursor({ id: "f1" }),
    limit: 1,
    generatedAt: "2026-12-28T09:00:00Z",
  });
  assert.equal(full.mode, "full");
  assert.equal(full.pagination.has_more, true);
  assert.equal(full.pagination.returned, 1);
  assert.equal(full.entries.length, 1);
});
