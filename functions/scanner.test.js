"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GOOGLE_FOLDER_MIME,
  classifyDriveItem,
  extractTechnicalMetadata,
  assertPublicStatsSafe,
  computeCountsResult,
  buildScopedFolderTree,
  buildParentBatchQuery,
  accumulateBatchFileCounts,
  finalizeCountsFromFolderMap,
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
} = require("./scanner");

test("computeCountsResult rolls up folders and preserves existing metadata", () => {
  const items = [
    { id: "raw", name: "raw", parentId: "root", relPath: "raw", mimeType: GOOGLE_FOLDER_MIME },
    { id: "s24", name: "S24", parentId: "raw", relPath: "raw/S24", mimeType: GOOGLE_FOLDER_MIME },
    { id: "f1", name: "a.jpg", parentId: "s24", relPath: "raw/S24/a.jpg", mimeType: "image/jpeg", size: "1000" },
    { id: "f2", name: "b.jpg", parentId: "s24", relPath: "raw/S24/b.jpg", mimeType: "image/jpeg", size: "2000" },
    { id: "f3", name: "c.jpg", parentId: "raw", relPath: "raw/c.jpg", mimeType: "image/jpeg", size: "500" },
    { id: "f4", name: ".DS_Store", parentId: "raw", relPath: "raw/.DS_Store", mimeType: "application/octet-stream", size: "128" },
    { id: "f5", name: "trash.jpg", parentId: "raw", relPath: "raw/trash.jpg", mimeType: "image/jpeg", size: "999", trashed: true },
  ];

  const existingStats = {
    totalFiles: 1,
    totalPhotos: 1,
    byYear: { "2024": 1 },
    byCamera: { "samsung SM-S928B": 1 },
    hasGpsCount: 1,
    duplicateGroupCount: 2,
    duplicateExtraBytes: 4096,
    lastFullScanAt: "2026-12-20T00:00:00.000Z",
  };

  const { folderMap, statsLibrary, summary } = computeCountsResult({
    rootFolderId: "root",
    observedItems: items,
    existingStats,
    now: "2026-12-23T13:00:00.000Z",
  });

  assert.equal(summary.totalFiles, 3);
  assert.equal(summary.totalFolders, 3);
  assert.equal(summary.totalBytes, 3500);
  assert.equal(summary.excluded, 1);

  assert.equal(folderMap.s24.directFileCount, 2);
  assert.equal(folderMap.s24.totalFileCount, 2);
  assert.equal(folderMap.raw.directFileCount, 1);
  assert.equal(folderMap.raw.totalFileCount, 3);
  assert.equal(folderMap.root.totalBytes, 3500);

  assertPublicStatsSafe(statsLibrary);
  assert.equal(statsLibrary.byYear["2024"], 1);
  assert.equal(statsLibrary.byCamera["samsung SM-S928B"], 1);
  assert.equal(statsLibrary.hasGpsCount, 1);
  assert.equal(statsLibrary.lastScanMode, "counts");
  assert.equal(statsLibrary.lastFullScanAt, "2026-12-20T00:00:00.000Z");
});

test("classifyDriveItem and extractTechnicalMetadata handle EXIF, GPS, and findings", () => {
  const media = {
    id: "img1",
    name: "DSC0001.JPG",
    relPath: "raw/DSC0001.JPG",
    mimeType: "image/jpeg",
    fileExtension: "JPG",
    sha256Checksum: "a".repeat(64),
    imageMediaMetadata: {
      time: "2023:07:14 19:42:08",
      width: 4000,
      height: 3000,
      cameraMake: "Sony",
      cameraModel: "ILCE-7M4",
      location: { latitude: 13.75, longitude: 100.5, altitude: 12 },
    },
  };
  const cls = classifyDriveItem(media);
  assert.equal(cls.kind, "file");
  assert.equal(cls.ext, "jpg");

  const meta = extractTechnicalMetadata(media, cls.ext);
  assert.equal(meta.takenAt, "2023-07-14T19:42:08");
  assert.equal(meta.takenAtSource, "exif");
  assert.equal(meta.year, 2023);
  assert.equal(meta.hasGps, true);
  assert.deepEqual(meta.gps, { lat: 13.75, lng: 100.5, alt: 12 });

  const noHash = { id: "x", name: "a.jpg", relPath: "a.jpg", mimeType: "image/jpeg" };
  assert.equal(classifyDriveItem(noHash).kind, "finding");
  assert.equal(classifyDriveItem(noHash).reason, "missing_checksum");

  const gdoc = { id: "d", name: "notes", relPath: "notes", mimeType: "application/vnd.google-apps.document" };
  assert.equal(classifyDriveItem(gdoc).kind, "finding");
  assert.equal(classifyDriveItem(gdoc).reason, "google_native");
});

test("computeDuplicateGroups and computeFullPublicStats stay allowlisted", () => {
  const fileRecords = {
    f1: {
      driveFileId: "f1", photoId: "f1", state: "present", sha256: "b".repeat(64),
      sizeBytes: 1000, year: 2024, mimeType: "image/jpeg", ext: "jpg",
      cameraMake: "samsung", cameraModel: "samsung SM-S928B", hasGps: true,
      takenAt: "2024-05-01T10:00:00", takenAtSource: "exif",
    },
    f2: {
      driveFileId: "f2", photoId: "f2", state: "present", sha256: "b".repeat(64),
      sizeBytes: 1000, year: 2024, mimeType: "image/jpeg", ext: "jpg",
      cameraMake: "samsung", cameraModel: "samsung SM-S928B", hasGps: false,
      takenAt: "2024-05-01T10:00:00", takenAtSource: "exif",
    },
  };
  const dups = computeDuplicateGroups(fileRecords, "2026-12-23T13:00:00.000Z");
  assert.equal(Object.keys(dups).length, 1);
  assert.equal(dups["b".repeat(64)].extraBytes, 1000);
  assert.equal(dups["b".repeat(64)].hasConflict, false);

  const stats = computeFullPublicStats({
    fileRecords,
    folderMap: { root: {} },
    activeFindingsCount: 0,
    duplicateGroups: dups,
    now: "2026-12-23T13:00:00.000Z",
  });
  assertPublicStatsSafe(stats);
  assert.equal(stats.totalFiles, 2);
  assert.equal(stats.duplicateGroupCount, 1);
  assert.equal(stats.byCamera["samsung SM-S928B"], 2);
  assert.equal(stats.byYear["2024"], 2);
  assert.equal(stats.lastScanMode, "full");
});

test("computeFolderFingerprint is order-independent and detects metadata changes", () => {
  const a = { id: "1", name: "a.jpg", size: "100", modifiedTime: "2025-01-01T00:00:00Z", sha256Checksum: "aaa" };
  const b = { id: "2", name: "b.jpg", size: "200", modifiedTime: "2025-01-02T00:00:00Z", sha256Checksum: "bbb" };
  const fp1 = computeFolderFingerprint([a, b]);
  const fp2 = computeFolderFingerprint([b, a]);
  assert.equal(fp1, fp2);

  const bChanged = Object.assign({}, b, { sha256Checksum: "ccc" });
  const fp3 = computeFolderFingerprint([a, bChanged]);
  assert.notEqual(fp1, fp3);
});

test("buildFolderDirectSummary and aggregateStatsFromFolders roll up incrementally", () => {
  const s1 = buildFolderDirectSummary([
    { state: "present", sizeBytes: 100, year: 2024, mimeType: "image/jpeg", ext: "jpg", hasGps: true, cameraMake: "Sony", cameraModel: "A7IV" },
    { state: "present", sizeBytes: 200, year: 2023, mimeType: "image/jpeg", ext: "jpg", hasGps: false },
  ], 1);
  const s2 = buildFolderDirectSummary([
    { state: "present", sizeBytes: 400, year: 2024, mimeType: "image/heic", ext: "heic", hasGps: true },
  ], 0);

  const folderMap = {
    root: { folderId: "root", parentId: "", directFileCount: 0, directBytes: 0, directSummary: null },
    f1: { folderId: "f1", parentId: "root", directFileCount: 2, directBytes: 300, directSummary: s1 },
    f2: { folderId: "f2", parentId: "f1", directFileCount: 1, directBytes: 400, directSummary: s2 },
    unscanned: { folderId: "unscanned", parentId: "root", directFileCount: 5, directBytes: 1000 },
  };
  recomputeRecursiveFolderCounts(folderMap);
  assert.equal(folderMap.f1.totalFileCount, 3);
  assert.equal(folderMap.f1.totalBytes, 700);
  assert.equal(folderMap.root.totalFileCount, 8);
  assert.equal(folderMap.root.totalBytes, 1700);

  const stats = aggregateStatsFromFolders({
    folderMap,
    existingStats: {},
    now: "2026-12-23T14:00:00.000Z",
    scanMode: "full",
  });
  assertPublicStatsSafe(stats);
  assert.equal(stats.totalFiles, 8);
  assert.equal(stats.totalBytes, 1700);
  assert.equal(stats.hasGpsCount, 2);
  assert.equal(stats.findingsCount, 1);
  assert.equal(stats.byYear["2024"], 2);
  assert.equal(stats.byYear["2023"], 1);
  assert.equal(stats.byExtension.heic, 1);
  assert.equal(stats.byCamera["Sony A7IV"], 1);
});

test("computeCountsFromBulkListing scopes strictly to rootFolderId and excludes patterns", () => {
  const allFolders = [
    { id: "raw", name: "raw", parents: ["root"] },
    { id: "s24", name: "S24", parents: ["raw"] },
    { id: "q", name: "_quarantine", parents: ["root"] },
    { id: "other_root", name: "Unrelated", parents: ["somewhere_else"] },
  ];
  const allFiles = [
    { id: "f1", name: "a.jpg", parents: ["s24"], size: "1000" },
    { id: "f2", name: "b.jpg", parents: ["raw"], size: "2000" },
    { id: "f3", name: "q.jpg", parents: ["q"], size: "9999" },
    { id: "f4", name: "ext.jpg", parents: ["other_root"], size: "8888" },
  ];

  const { folderMap, statsLibrary, summary } = computeCountsFromBulkListing({
    rootFolderId: "root",
    allFolders,
    allFiles,
    existingStats: { byYear: { "2025": 42 } },
    now: "2026-12-24T03:00:00.000Z",
  });

  assert.equal(summary.totalFiles, 2);
  assert.equal(summary.totalFolders, 3); // root + raw + s24 (excludes _quarantine & other_root)
  assert.equal(summary.totalBytes, 3000);
  assert.equal(folderMap.s24.directFileCount, 1);
  assert.equal(folderMap.raw.totalFileCount, 2);
  assert.equal(folderMap.root.totalBytes, 3000);
  assert.equal(statsLibrary.byYear["2025"], 42);
  assertPublicStatsSafe(statsLibrary);
});

test("ADR-0008: excludes Synology @eaDir/#recycle, scopes stats to canonical, and matches tombstones", () => {
  const synoThumb = {
    id: "syn1",
    name: "SYNOPHOTO_THUMB_M.jpg",
    relPath: "2024/@eaDir/IMG_1.jpg/SYNOPHOTO_THUMB_M.jpg",
    mimeType: "image/jpeg",
    sha256Checksum: "1".repeat(64),
  };
  assert.equal(classifyDriveItem(synoThumb).kind, "excluded");

  const tombSha = "c".repeat(64);
  const match = resolveTombstoneMatch(tombSha.toUpperCase(), {
    [tombSha]: {
      deletedAt: "2026-12-27T18:00:00Z",
      reasonCode: "quality_reject",
      origins: [{ relPath: "raw/ds216/blurry.jpg" }],
    },
  });
  assert.equal(match.reasonCode, "quality_reject");
  assert.equal(match.originalRelPath, "raw/ds216/blurry.jpg");
  assert.equal(resolveTombstoneMatch("f".repeat(64), {}), null);

  // Canonical-first public stats prevent double-counting RAW + Curated
  const folderMap = {
    raw_dir: {
      folderId: "raw_dir",
      scanRootId: "primary",
      rootRole: "staging",
      directFileCount: 100,
      directBytes: 500000,
      directSummary: { files: 100, bytes: 500000, hasGpsCount: 20, findingsCount: 0, byYear: { "2020": 100 }, byMimeType: {}, byExtension: {}, byCamera: {} },
    },
    cur_dir: {
      folderId: "cur_dir",
      scanRootId: "curated",
      rootRole: "canonical",
      directFileCount: 25,
      directBytes: 125000,
      directSummary: { files: 25, bytes: 125000, hasGpsCount: 10, findingsCount: 0, byYear: { "2024": 25 }, byMimeType: {}, byExtension: {}, byCamera: {} },
    },
  };
  const stats = aggregateStatsFromFolders({
    folderMap,
    existingStats: { tombstoneCount: 4 },
    now: "2026-12-27T18:30:00Z",
  });
  assertPublicStatsSafe(stats);
  assert.equal(stats.totalFiles, 25);
  assert.equal(stats.canonicalFiles, 25);
  assert.equal(stats.stagingFiles, 100);
  assert.equal(stats.tombstoneCount, 4);
  assert.deepEqual(stats.byYear, { "2024": 25 });

  // Duplicate groups order canonical copies first (kept) and staging copies second (quarantine candidate)
  const dups = computeDuplicateGroups(
    {
      z_raw: { driveFileId: "a_raw", rootRole: "staging", relPath: "raw/a.jpg", state: "present", sha256: "d".repeat(64), sizeBytes: 500 },
      z_cur: { driveFileId: "z_cur", rootRole: "canonical", relPath: "2024/a.jpg", state: "present", sha256: "d".repeat(64), sizeBytes: 500 },
    },
    "2026-12-27T18:30:00Z"
  );
  assert.equal(dups["d".repeat(64)].keptFileId, "z_cur");
  assert.equal(dups["d".repeat(64)].fileIds[1], "a_raw");
});

test("ADR-0009: burst proposal detector and zero-build ES module export evaluator", async () => {
  const records = {};
  for (let i = 1; i <= 8; i++) {
    records[`b${i}`] = {
      driveFileId: `b${i}`,
      photoId: `b${i}`,
      rootRole: "canonical",
      state: "present",
      mimeType: "image/jpeg",
      ext: "jpg",
      sizeBytes: 2000000 + i * 1000,
      cameraModel: "Sony ILCE-7M4",
      takenAt: `2026-07-01T12:00:0${Math.floor(i / 2)}Z`,
      rating: 4,
      pickStatus: i === 5 ? "pick" : "neutral",
    };
  }
  const props = detectBurstProposalsFromRecords(records, { windowSeconds: 3, minSize: 3 });
  assert.equal(props.length, 1);
  assert.equal(props[0].recommendedPrimaryPhotoId, "b5");
  assert.equal(
    detectBurstProposalsFromRecords(records, { dismissedKeys: new Set([props[0].dedupeKey]) }).length,
    0
  );

  // Dynamically import the zero-build browser ES module `public/js/curation.js`
  const curation = await import("../public/js/curation.js");
  const filesList = Object.values(records).map((r) => ({
    ...r,
    stackId: "stack_burst_1",
    isStackPrimary: r.driveFileId === "b5",
  }));

  const collapsed = curation.collapseBurstStacksForGrid(filesList, { collapseStacks: true });
  assert.equal(collapsed.visibleItems.length, 1);
  assert.equal(collapsed.visibleItems[0].driveFileId, "b5");
  assert.equal(collapsed.stackCountsById.stack_burst_1, 8);

  const exportManifest = curation.evaluateExportSubset(filesList, {
    profileId: "icloud",
    target: "icloud",
    requireCanonical: true,
    minRating: 3,
    collapseStacks: true,
  });
  assert.equal(exportManifest.summary.candidatePhotos, 8);
  assert.equal(exportManifest.summary.suppressedBurstFrames, 7);
  assert.equal(exportManifest.summary.exportedPhotos, 1);
  assert.equal(exportManifest.items[0].selectedDriveFileId, "b5");

  const swapped = curation.swapDuplicateOperationPayload({
    type: "quarantine",
    status: "pending",
    driveFileId: "raw_1",
    fromRelPath: "raw/img.jpg",
    keptDriveFileId: "cur_1",
    keptRelPath: "2026/img.jpg",
  });
  assert.equal(swapped.driveFileId, "cur_1");
  assert.equal(swapped.keptDriveFileId, "raw_1");
});

test("v1.1.3: buildFolderTree groups LIBRARY/RAW, sums subfolders recursively, and expands 1 layer", async () => {
  const curation = await import("../public/js/curation.js");
  const folders = [
    { folderId: "lib_root", name: "root", parentId: "", relPath: "", scanRootId: "curated", rootRole: "canonical", directFileCount: 0, directBytes: 0 },
    { folderId: "lib_2024", name: "2024", parentId: "lib_root", relPath: "2024", scanRootId: "curated", rootRole: "canonical", directFileCount: 2, directBytes: 200 },
    { folderId: "lib_2024_07", name: "2024-07", parentId: "lib_2024", relPath: "2024/2024-07", scanRootId: "curated", rootRole: "canonical", directFileCount: 5, directBytes: 500 },
    { folderId: "raw_root", name: "root", parentId: "", relPath: "", scanRootId: "primary", rootRole: "staging", directFileCount: 1, directBytes: 100 },
    { folderId: "raw_ds216", name: "ds216", parentId: "raw_root", relPath: "ds216", scanRootId: "primary", rootRole: "staging", directFileCount: 10, directBytes: 1000 },
    { folderId: "raw_s24", name: "S24", parentId: "raw_root", relPath: "S24", scanRootId: "primary", rootRole: "staging", directFileCount: 3, directBytes: 300 },
    { folderId: "raw_ds216_old", name: "2019", parentId: "raw_ds216", relPath: "ds216/2019", scanRootId: "primary", rootRole: "staging", directFileCount: 4, directBytes: 400 },
  ];

  const tree = curation.buildFolderTree(folders, [
    { rootId: "curated", role: "canonical", label: "LIBRARY" },
    { rootId: "primary", role: "staging", label: "RAW" },
  ]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].name, "LIBRARY");
  assert.equal(tree[0].sumFileCount, 7);
  assert.equal(tree[0].sumBytes, 700);
  assert.equal(tree[0].descendantFolderCount, 2);

  assert.equal(tree[1].name, "RAW");
  assert.equal(tree[1].sumFileCount, 18); // 1 root + 10 ds216 + 4 ds216/2019 + 3 S24
  assert.equal(tree[1].sumBytes, 1800);
  assert.equal(tree[1].descendantFolderCount, 3);

  // Collapsed by default -> ONLY 2 zone rows
  const collapsed = curation.flattenVisibleFolderTree(tree, new Set());
  assert.equal(collapsed.length, 2);

  // Expand RAW by 1 layer -> RAW + ds216 + S24 (NOT ds216/2019!)
  const oneLayer = curation.flattenVisibleFolderTree(tree, new Set(["__zone__:staging"]));
  assert.deepEqual(
    oneLayer.map((r) => `${r.depth}:${r.node.name}`),
    ["0:LIBRARY", "0:RAW", "1:ds216", "1:S24"]
  );
  assert.equal(oneLayer[2].node.sumFileCount, 14); // ds216 (10) + 2019 (4)

  // Expand ds216 too -> reveals 2019
  const twoLayers = curation.flattenVisibleFolderTree(
    tree,
    new Set(["__zone__:staging", "raw_ds216"])
  );
  assert.deepEqual(
    twoLayers.map((r) => `${r.depth}:${r.node.name}`),
    ["0:LIBRARY", "0:RAW", "1:ds216", "2:2019", "1:S24"]
  );
});

test("v1.1.4: shared photo-gc/ parent root splits library/ into LIBRARY and raw/ into RAW", async () => {
  const curation = await import("../public/js/curation.js");

  // Backend helper
  assert.equal(resolveEffectiveRootRole("library", "staging"), "canonical");
  assert.equal(resolveEffectiveRootRole("library/2024/01", "staging"), "canonical");
  assert.equal(resolveEffectiveRootRole("raw", "staging"), "staging");
  assert.equal(resolveEffectiveRootRole("raw/ds216", "staging"), "staging");
  assert.equal(resolveEffectiveRootRole("_quarantine/2026-12-28", "staging"), "quarantine");
  assert.equal(resolveEffectiveRootRole("2024/01", "canonical"), "canonical");

  // Frontend tree with stale Firestore docs (everything currently marked staging under primary)
  const folders = [
    { folderId: "pgc_root", name: "root", parentId: "", relPath: "", scanRootId: "primary", rootRole: "staging", directFileCount: 0, directBytes: 0 },
    { folderId: "lib_dir", name: "library", parentId: "pgc_root", relPath: "library", scanRootId: "primary", rootRole: "staging", directFileCount: 0, directBytes: 0 },
    { folderId: "lib_2025", name: "2025", parentId: "lib_dir", relPath: "library/2025", scanRootId: "primary", rootRole: "staging", directFileCount: 12, directBytes: 1200 },
    { folderId: "raw_dir", name: "raw", parentId: "pgc_root", relPath: "raw", scanRootId: "primary", rootRole: "staging", directFileCount: 0, directBytes: 0 },
    { folderId: "raw_ds216", name: "ds216", parentId: "raw_dir", relPath: "raw/ds216", scanRootId: "primary", rootRole: "staging", directFileCount: 50, directBytes: 5000 },
  ];

  const tree = curation.buildFolderTree(folders, [{ rootId: "primary", role: "staging", label: "photo-gc" }]);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].name, "LIBRARY");
  assert.equal(tree[0].sumFileCount, 12);
  assert.equal(tree[0].sumBytes, 1200);
  assert.equal(tree[0].children.map((c) => c.name).join(","), "2025");

  assert.equal(tree[1].name, "RAW");
  assert.equal(tree[1].sumFileCount, 50);
  assert.equal(tree[1].sumBytes, 5000);
  assert.equal(tree[1].children.map((c) => c.name).join(","), "ds216");
  assert.equal(curation.SHELL_CACHE_NAME, "photo-gc-shell-v48");
});

test("v1.1.5: resumable parent-batched count helpers scope, exclude, dedupe, and finalize cleanly", () => {
  const allFolders = [
    { id: "lib", name: "library", parents: ["pgc"] },
    { id: "lib_2025", name: "2025", parents: ["lib"] },
    { id: "raw", name: "raw", parents: ["pgc"] },
    { id: "q", name: "_quarantine", parents: ["pgc"] },
    { id: "ea", name: "@eaDir", parents: ["pgc"] },
    { id: "outside", name: "OtherDriveFolder", parents: ["elsewhere"] },
  ];

  const { folderMap, excludedFolders } = buildScopedFolderTree({
    rootFolderId: "pgc",
    scanRootId: "primary",
    rootRole: "staging",
    allFolders,
    now: "2026-12-28T22:40:00.000Z",
  });

  // Excludes _quarantine and @eaDir, ignores unrelated outside folder
  assert.equal(excludedFolders, 2);
  assert.deepEqual(Object.keys(folderMap).sort(), ["lib", "lib_2025", "pgc", "raw"]);
  assert.equal(folderMap.lib.rootRole, "canonical");
  assert.equal(folderMap.lib_2025.rootRole, "canonical");
  assert.equal(folderMap.raw.rootRole, "staging");

  // Parent batch query wraps OR clauses safely and filters out folders + trash
  const q = buildParentBatchQuery(["lib", "lib_2025"]);
  assert.equal(
    q,
    "('lib' in parents or 'lib_2025' in parents) and mimeType != 'application/vnd.google-apps.folder' and trashed = false"
  );

  // Batch 1 counts canonical folders, handles multi-parent file once, and skips .DS_Store / trashed
  const batch1 = accumulateBatchFileCounts({
    batchFolderIds: ["lib", "lib_2025"],
    files: [
      { name: "a.jpg", parents: ["outside", "lib_2025"], size: "1500" },
      { name: "b.jpg", parents: ["lib", "lib_2025"], size: "2500" },
      { name: ".DS_Store", parents: ["lib_2025"], size: "64" },
      { name: "trash.jpg", parents: ["lib_2025"], size: "9999", trashed: true },
      { name: "raw_ignored.jpg", parents: ["raw"], size: "4000" },
    ],
    folderMap,
  });
  assert.equal(batch1.excluded, 1);
  assert.equal(batch1.fileCount, 2);
  assert.deepEqual(batch1.counts.lib, { count: 1, bytes: 2500 });
  assert.deepEqual(batch1.counts.lib_2025, { count: 1, bytes: 1500 });

  // Simulate resuming in Batch 2 for remaining folders
  const batch2 = accumulateBatchFileCounts({
    batchFolderIds: ["pgc", "raw"],
    files: [{ name: "r1.dng", parents: ["raw"], size: "4000" }],
    folderMap,
  });

  // Apply counts idempotently (re-applying batch1 overwrites, never double-counts)
  for (const [fid, st] of Object.entries(Object.assign({}, batch1.counts, batch1.counts, batch2.counts))) {
    folderMap[fid].directFileCount = st.count;
    folderMap[fid].directBytes = st.bytes;
  }

  const { statsLibrary, summary } = finalizeCountsFromFolderMap({
    folderMap,
    excluded: excludedFolders + batch1.excluded + batch2.excluded,
    existingStats: { byYear: { "2025": 2 }, lastFullScanAt: "2026-12-20T00:00:00.000Z" },
    now: "2026-12-28T22:45:00.000Z",
    scannerVersion: "1.1.5-fn",
  });

  assertPublicStatsSafe(statsLibrary);
  assert.equal(summary.totalFiles, 3);
  assert.equal(summary.totalBytes, 8000);
  assert.equal(summary.excluded, 3);
  assert.equal(folderMap.lib.totalFileCount, 2);
  assert.equal(folderMap.pgc.totalFileCount, 3);
  assert.equal(folderMap.pgc.totalBytes, 8000);
  // Canonical-first public stats (ADR-0008): primary reflects canonical library/ (2 files, 4000 bytes)
  assert.equal(statsLibrary.totalFiles, 2);
  assert.equal(statsLibrary.canonicalFiles, 2);
  assert.equal(statsLibrary.stagingFiles, 1);
  assert.equal(statsLibrary.totalBytes, 4000);
  assert.equal(statsLibrary.totalFolders, 2);
  assert.equal(statsLibrary.byYear["2025"], 2);
  assert.equal(statsLibrary.lastFullScanAt, "2026-12-20T00:00:00.000Z");
});

test("v1.1.6: shouldRunScheduledMetadataScan respects opt-in, lock, queue, and daily cadence", () => {
  const nowMs = Date.parse("2026-12-29T08:00:00.000Z");

  // Disabled by default (zero surprise background billing)
  assert.deepEqual(
    shouldRunScheduledMetadataScan({ syncData: { scanQueue: [{ id: "f1" }] }, nowMs }),
    { run: false, reason: "disabled" }
  );

  // Skips while another run holds an active lease lock
  assert.deepEqual(
    shouldRunScheduledMetadataScan({
      syncData: {
        autoBackgroundEnabled: true,
        scanQueue: [{ id: "f1" }],
        scanLock: { runId: "run_1", owner: "manual", expiresAtMs: nowMs + 60_000 },
      },
      nowMs,
    }),
    { run: false, reason: "locked", lockedBy: "manual" }
  );

  // Resumes queued folders once any previous lock has expired
  assert.deepEqual(
    shouldRunScheduledMetadataScan({
      syncData: {
        autoBackgroundEnabled: true,
        scanQueue: [{ id: "f1" }, { id: "f2" }],
        scanLock: { runId: "run_old", owner: "scheduler", expiresAtMs: nowMs - 1000 },
      },
      nowMs,
    }),
    { run: true, mode: "resume", reason: "queued_folders", queueLength: 2 }
  );

  // Idle when queue is empty and daily pass is off
  assert.deepEqual(
    shouldRunScheduledMetadataScan({
      syncData: { autoBackgroundEnabled: true, autoDailyEnabled: false, scanQueue: [] },
      nowMs,
    }),
    { run: false, reason: "idle" }
  );

  // Idle when daily pass ran recently (< 24h ago)
  assert.deepEqual(
    shouldRunScheduledMetadataScan({
      syncData: {
        autoBackgroundEnabled: true,
        autoDailyEnabled: true,
        scanQueue: [],
        lastFullScanAt: "2026-12-28T20:00:00.000Z",
      },
      nowMs,
    }),
    { run: false, reason: "idle" }
  );

  // Triggers daily incremental pass when >= 24h have elapsed
  assert.deepEqual(
    shouldRunScheduledMetadataScan({
      syncData: {
        autoBackgroundEnabled: true,
        autoDailyEnabled: true,
        scanQueue: [],
        lastFullScanAt: "2026-12-27T20:00:00.000Z",
      },
      nowMs,
    }),
    { run: true, mode: "daily", reason: "daily_due", queueLength: 0 }
  );
});

test("v1.1.7: computeZoneStatsAndOverlap splits LIBRARY/RAW and calculates exact SHA-256 gap", () => {
  const folderMap = {
    lib_root: { relPath: "library", rootRole: "staging" },
    lib_2025: { relPath: "library/2025", rootRole: "canonical" },
    raw_root: { relPath: "raw", rootRole: "staging" },
  };
  const fileRecords = {
    c1: {
      driveFileId: "c1", photoId: "c1", state: "present", relPath: "library/2025/a.jpg", rootRole: "staging",
      sha256: "a".repeat(64), sizeBytes: 1000, year: 2025, hasGps: true, mimeType: "image/jpeg", ext: "jpg",
      cameraMake: "Sony", cameraModel: "A7IV",
    },
    c2: {
      driveFileId: "c2", photoId: "c2", state: "present", relPath: "library/2025/lib_only.jpg", rootRole: "canonical",
      sha256: "b".repeat(64), sizeBytes: 2000, year: 2025, hasGps: false, mimeType: "image/jpeg", ext: "jpg",
    },
    r1: {
      driveFileId: "r1", photoId: "r1", state: "present", relPath: "raw/a.jpg", rootRole: "staging",
      sha256: "a".repeat(64), sizeBytes: 1000, year: 2025, hasGps: true, mimeType: "image/jpeg", ext: "jpg",
    },
    r2: {
      driveFileId: "r2", photoId: "r2", state: "present", relPath: "raw/a_dup.jpg", rootRole: "staging",
      sha256: "a".repeat(64), sizeBytes: 1000, year: 2025, hasGps: true, mimeType: "image/jpeg", ext: "jpg",
    },
    r3: {
      driveFileId: "r3", photoId: "r3", state: "present", relPath: "raw/new_from_phone.jpg", rootRole: "staging",
      sha256: "c".repeat(64), sizeBytes: 3000, year: 2024, hasGps: false, mimeType: "image/heic", ext: "heic",
    },
  };

  const res = computeZoneStatsAndOverlap({ fileRecords, folderMap, now: "2026-12-29T10:55:00.000Z" });
  assert.equal(res.zones.canonical.totalFiles, 2);
  assert.equal(res.zones.canonical.totalBytes, 3000);
  assert.equal(res.zones.canonical.totalFolders, 2);
  assert.equal(res.zones.canonical.hasGpsCount, 1);
  assert.equal(res.zones.canonical.byCamera["Sony A7IV"], 1);

  assert.equal(res.zones.staging.totalFiles, 3);
  assert.equal(res.zones.staging.totalBytes, 5000);
  assert.equal(res.zones.staging.totalFolders, 1);
  assert.equal(res.zones.staging.duplicateGroupCount, 1);
  assert.equal(res.zones.staging.duplicateExtraBytes, 1000);

  assert.equal(res.overlap.inBothCount, 1);
  assert.equal(res.overlap.inBothBytes, 1000);
  assert.equal(res.overlap.rawOnlyCount, 1);
  assert.equal(res.overlap.rawOnlyBytes, 3000);
  assert.equal(res.overlap.libraryOnlyCount, 1);
  assert.equal(res.overlap.libraryOnlyBytes, 2000);
  assert.deepEqual(res.overlap.byYear["2025"], { inBoth: 1, rawOnly: 0, libraryOnly: 1 });
  assert.deepEqual(res.overlap.byYear["2024"], { inBoth: 0, rawOnly: 1, libraryOnly: 0 });
});

test("v1.1.8: computeLocationClusters aggregates GPS into compact 1-read tuples per zone", () => {
  const fileRecords = {
    a1: { driveFileId: "a1", state: "present", relPath: "library/2025/a1.jpg", gps: { lat: 13.751, lng: 100.501 }, thumbStatus: "ready", thumbPath: "thumbs/aa.webp" },
    a2: { driveFileId: "a2", state: "present", relPath: "library/2025/a2.jpg", gps: { lat: 13.754, lng: 100.503 } },
    a3: { driveFileId: "a3", state: "present", relPath: "raw/a3.jpg", gps: { lat: 52.52, lng: 13.405 } },
    bad: { driveFileId: "bad", state: "missing", relPath: "library/gone.jpg", gps: { lat: 10, lng: 10 } },
    nogps: { driveFileId: "nogps", state: "present", relPath: "library/no.jpg" },
  };
  const doc = computeLocationClusters({ fileRecords, now: "2026-12-29T11:20:00.000Z" });
  assert.equal(doc.precisionDeg, 0.01);
  assert.equal(doc.schemaVersion, 2);
  assert.equal(doc.zones.canonical.totalGeotagged, 2);
  assert.equal(doc.zones.canonical.clusterCount, 1);
  assert.deepEqual(doc.zones.canonical.clusters[0], [13.75, 100.5, 2, "a1", "thumbs/aa.webp", { unknown: 2 }]);
  assert.equal(doc.zones.staging.totalGeotagged, 1);
  assert.equal(doc.zones.staging.clusterCount, 1);
  assert.deepEqual(doc.zones.staging.clusters[0], [52.52, 13.41, 1, "a3", "", { unknown: 1 }]);
});

test("v1.2.0: event folder parsing, README frontmatter round-trip & catalog.json", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  // Single-day legacy MMDD
  const p1 = mod.parseEventFolderName("0827_Heidepark", "2011");
  assert.equal(p1.category, "easy_single");
  assert.equal(p1.autoTransferable, true);
  assert.equal(p1.suggestedFolderName, "2011-08-27_heidepark");
  assert.equal(p1.dateStart, "2011-08-27");
  assert.equal(p1.dateEnd, "2011-08-27");
  assert.equal(p1.eventId, "2011-08-27_heidepark");

  // CamelCase + Vietnamese diacritics transliteration
  const p2 = mod.parseEventFolderName("1124_Wedding Tẩn và Trang Liên", "2024");
  assert.equal(p2.category, "easy_single");
  assert.equal(p2.suggestedFolderName, "2024-11-24_wedding-tan-va-trang-lien");
  assert.equal(p2.suggestedTitle, "Wedding Tẩn và Trang Liên");

  // German umlauts + eszett
  const p3 = mod.parseEventFolderName("0904_Scheeßel", "2015");
  assert.equal(p3.suggestedFolderName, "2015-09-04_scheessel");

  // Range: trailing MMDD
  const p4 = mod.parseEventFolderName("0228_afrika_0416", "2000");
  assert.equal(p4.category, "easy_range");
  assert.equal(p4.suggestedFolderName, "2000-02-28_to_04-16_afrika");
  assert.equal(p4.dateStart, "2000-02-28");
  assert.equal(p4.dateEnd, "2000-04-16");

  // Range: trailing DD
  const p5 = mod.parseEventFolderName("0508_Ruegen_12", "2008");
  assert.equal(p5.category, "easy_range");
  assert.equal(p5.suggestedFolderName, "2008-05-08_to_05-12_ruegen");

  // Hyphenated code must NOT become a date range
  const p6 = mod.parseEventFolderName("1029_PhnomPenh_S-21", "2017");
  assert.equal(p6.category, "easy_single");
  assert.equal(p6.suggestedFolderName, "2017-10-29_phnom-penh-s-21");

  const p7 = mod.parseEventFolderName("0825_IGS-HCMC_2014-15", "2016");
  assert.equal(p7.category, "easy_single");
  assert.equal(p7.suggestedFolderName, "2016-08-25_igs-hcmc-2014-15");

  // Canonical check (and legacy MM-DD_ upgrade check)
  const p8 = mod.parseEventFolderName("2022-04-14_school-power-consumption", "2022");
  assert.equal(p8.category, "canonical");
  assert.equal(p8.needsRename, false);

  const p8b = mod.parseEventFolderName("04-14_school-power-consumption", "2022");
  assert.equal(p8b.category, "easy_single");
  assert.equal(p8b.suggestedFolderName, "2022-04-14_school-power-consumption");

  // Special 1232-1234 year-wide buckets now sort to beginning of year (YYYY-00-00_)
  const p9 = mod.parseEventFolderName("1232_Familie_WhatsApp", "2020");
  assert.equal(p9.category, "special_yearwide");
  assert.equal(p9.autoTransferable, false);
  assert.equal(p9.suggestedFolderName, "2020-00-00_familie-whatsapp");

  // Month-only
  const p10 = mod.parseEventFolderName("05_kanutour_oder", "1999");
  assert.equal(p10.category, "month_only");
  assert.equal(p10.suggestedFolderName, "1999-05-01_kanutour-oder");

  // README round-trip
  const md = mod.formatEventReadme(
    {
      id: "2024-11-24_wedding-tan-va-trang-lien",
      title: "Wedding Tẩn và Trang Liên",
      date_start: "2024-11-24",
      date_end: "2024-11-24",
      location: "Ho Chi Minh City",
      people: ["Tẩn", "Trang Liên"],
      tags: ["wedding", "family"],
      cover: "IMG_0001.JPG",
      visibility: "shared",
    },
    "Great celebration."
  );
  const parsed = mod.parseEventReadme(md);
  assert.equal(parsed.id, "2024-11-24_wedding-tan-va-trang-lien");
  assert.equal(parsed.title, "Wedding Tẩn và Trang Liên");
  assert.deepEqual(parsed.people, ["Tẩn", "Trang Liên"]);
  assert.deepEqual(parsed.tags, ["wedding", "family"]);
  assert.equal(parsed.visibility, "shared");
  assert.equal(parsed.body, "Great celebration.");

  // Library summary & catalog.json
  const summaryRes = mod.classifyLibraryEventFolders(
    [
      { id: "lib", relPath: "library" },
      { id: "y2011", relPath: "library/2011", totalFileCount: 10 },
      { id: "e1", relPath: "library/2011/0827_Heidepark", totalFileCount: 10, totalBytes: 5000 },
      { id: "y2022", relPath: "library/2022", totalFileCount: 5 },
      { id: "e2", relPath: "library/2022/2022-04-14_school-power-consumption", totalFileCount: 5, totalBytes: 2000 },
      { id: "y2026", relPath: "library/2026", totalFileCount: 0 },
      { id: "col", relPath: "library/collections", totalFileCount: 20 },
      { id: "sub", relPath: "library/2011/0827_Heidepark/raw_sub", totalFileCount: 2 },
    ],
    { e1: { title: "Heidepark Trip", visibility: "public", date_start: "2011-08-27", date_end: "2011-08-27" } }
  );
  assert.equal(summaryRes.summary.totalYears, 3);
  assert.deepEqual(summaryRes.summary.emptyYears, ["2026"]);
  assert.equal(summaryRes.summary.totalEvents, 2);
  assert.equal(summaryRes.summary.canonicalCount, 1);
  assert.equal(summaryRes.summary.autoTransferableCount, 1);
  assert.equal(summaryRes.summary.readmeDraftCount, 1);
  assert.equal(summaryRes.summary.readmeMissingCount, 1);

  const catalogJson = mod.buildEventCatalogJson(summaryRes.events, { now: "2026-12-30T00:00:00.000Z" });
  assert.equal(catalogJson.schema, "photo-gc-event-catalog-v1");
  assert.equal(catalogJson.summary.byVisibility.public, 1);
  assert.equal(catalogJson.summary.byVisibility.private, 1);
});

test("v1.2.1: validateDriveFolderName and computeRenamedFolderRelPath", () => {
  assert.deepEqual(validateDriveFolderName(" 08-27_heidepark "), {
    valid: true,
    name: "08-27_heidepark",
  });
  assert.equal(validateDriveFolderName("").valid, false);
  assert.equal(validateDriveFolderName("..").valid, false);
  assert.equal(validateDriveFolderName("a/b").valid, false);
  assert.equal(validateDriveFolderName("a\\b").valid, false);
  assert.equal(
    computeRenamedFolderRelPath("library/2011/0827_Heidepark", "08-27_heidepark"),
    "library/2011/08-27_heidepark"
  );
  assert.equal(computeRenamedFolderRelPath("0827_Heidepark", "08-27_heidepark"), "08-27_heidepark");
});

test("v1.3.0: README geo frontmatter, duration, leaderboard sorting & On This Day", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  const md = mod.formatEventReadme(
    {
      id: "2024-02-14_to_02-19_mekongtrip",
      title: "Mekong Trip",
      date_start: "2024-02-14",
      date_end: "2024-02-19",
      location: "Mekong Delta, Vietnam",
      geo: "10.0452, 105.7469",
      people: ["Alice", "Bob", "Carol"],
      tags: ["travel"],
      cover: "IMG_1.JPG",
      visibility: "shared",
    },
    "Great boat trip."
  );
  const fnParsed = parseEventReadmeFrontmatter(md);
  assert.equal(fnParsed.id, "2024-02-14_to_02-19_mekongtrip");
  assert.equal(fnParsed.geo, "10.0452, 105.7469");
  assert.deepEqual(fnParsed.people, ["Alice", "Bob", "Carol"]);
  assert.equal(fnParsed.visibility, "shared");

  const uiParsed = mod.parseEventReadme(md);
  assert.equal(uiParsed.geo, "10.0452, 105.7469");

  assert.equal(mod.computeEventDurationDays("2024-02-14", "2024-02-19"), 6);
  assert.equal(mod.computeEventDurationDays("2024-02-14", "2024-02-14"), 1);
  assert.equal(mod.computeEventDurationDays("", ""), null);

  const evs = [
    { relPath: "a", totalFiles: 100, people: ["A"], durationDays: 1, totalBytes: 500, dateStart: "2025-12-30", dateEnd: "2025-12-30", year: "2025" },
    { relPath: "b", totalFiles: 25, people: ["A", "B", "C"], durationDays: 10, totalBytes: 2000, dateStart: "2020-05-01", dateEnd: "2020-05-10", year: "2020" },
  ];
  assert.equal(mod.sortEventsForLeaderboard(evs, "files")[0].relPath, "a");
  assert.equal(mod.sortEventsForLeaderboard(evs, "people")[0].relPath, "b");
  assert.equal(mod.sortEventsForLeaderboard(evs, "duration")[0].relPath, "b");
  assert.equal(mod.sortEventsForLeaderboard(evs, "bytes")[0].relPath, "b");
  assert.equal(mod.sortEventsForLeaderboard(evs, "newest")[0].relPath, "a");
  assert.equal(mod.sortEventsForLeaderboard(evs, "oldest")[0].relPath, "b");

  const otd = mod.findOnThisDayEvents(evs, new Date("2026-12-30T12:00:00Z"));
  assert.equal(otd.length, 1);
  assert.equal(otd[0].relPath, "a");
});

test("v1.4.0: geo validation, date->folder sync & full frontmatter validator", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  assert.equal(mod.parseGeoCoords("").empty, true);
  assert.equal(mod.parseGeoCoords("10.7769, 106.7009").valid, true);
  assert.equal(mod.parseGeoCoords("95, 10").valid, false);
  assert.equal(mod.parseGeoCoords("not-coords").valid, false);

  assert.equal(
    mod.buildEventFolderNameFromDates("2024-03-10", "2024-03-10", "Trung Tam Pictures"),
    "2024-03-10_trung-tam-pictures"
  );
  assert.equal(
    mod.buildEventFolderNameFromDates("2024-03-10", "2024-03-15", "2024-03-01_trung-tam-pictures"),
    "2024-03-10_to_03-15_trung-tam-pictures"
  );

  const ok = mod.validateEventFrontmatter(
    {
      id: "2024-03-10_trung-tam-pictures",
      title: "Trung Tam Pictures",
      date_start: "2024-03-10",
      date_end: "2024-03-10",
      geo: "10.7769, 106.7009",
      visibility: "private",
    },
    "2024-03-10_trung-tam-pictures",
    "2024"
  );
  assert.equal(ok.valid, true);
  assert.equal(ok.clean, true);

  const bad = mod.validateEventFrontmatter(
    {
      id: "wrong-id",
      title: "",
      date_start: "2024-03-15",
      date_end: "2024-03-10",
      geo: "200, 10",
      visibility: "private",
    },
    "2024-03-15_test",
    "2024"
  );
  assert.equal(bad.valid, false);
  assert.ok(bad.errCount >= 3);
  assert.ok(bad.byField.id);
  assert.ok(bad.byField.title);
  assert.ok(bad.byField.date_end);
  assert.ok(bad.byField.geo);
});

test("v1.5.0: haversine distance, GPS spread summary & markdown heading sync", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  const d0 = mod.haversineDistanceKm({ lat: 10.7769, lng: 106.7009 }, { lat: 10.7769, lng: 106.7009 });
  assert.equal(d0, 0);
  const d1 = mod.haversineDistanceKm({ lat: 10.7769, lng: 106.7009 }, { lat: 10.7869, lng: 106.7009 });
  assert.ok(d1 > 1.0 && d1 < 1.2);
  assert.equal(mod.formatDistance(0.14), "140 m");
  assert.equal(mod.formatDistance(1.23), "1.2 km");
  assert.equal(mod.formatDistance(42.4), "42 km");

  const sum = mod.summarizeGeotaggedPoints([
    { name: "a.jpg", lat: 10.77, lng: 106.7 },
    { name: "b.jpg", lat: 10.79, lng: 106.72 },
  ]);
  assert.equal(sum.count, 2);
  assert.ok(sum.maxSpreadKm > 2 && sum.maxSpreadKm < 4);
  assert.equal(sum.centroid.lat, 10.78);
  assert.equal(sum.centroid.lng, 106.71);

  assert.equal(mod.syncMarkdownHeadingTitle("# Old Title\n\nBody text", "New Title"), "# New Title\n\nBody text");
  assert.equal(mod.syncMarkdownHeadingTitle("", "Fresh Title"), "# Fresh Title");
  assert.equal(mod.syncMarkdownHeadingTitle("Notes only", "Added Title"), "# Added Title\n\nNotes only");
});

test("v1.5.1: stale folder detection, YYYY-00-00, subfolder audit, cluster years & import piles", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  // 1. Stale folder cleanup (e.g. relocated "1903-1974")
  const stale = findStaleFolderIds({
    existingFoldersById: {
      f_keep: { scanRootId: "primary", relPath: "library/2025" },
      f_old: { scanRootId: "primary", relPath: "library/1903-1974" },
      f_other_root: { scanRootId: "secondary", relPath: "archive/x" },
    },
    activeFolderMap: { f_keep: { relPath: "library/2025" } },
    rootId: "primary",
  });
  assert.deepEqual(stale, ["f_old"]);
  assert.deepEqual(
    findStaleFolderIds({ existingFoldersById: { f_old: { scanRootId: "primary" } }, activeFolderMap: {}, rootId: "primary" }),
    []
  );

  // 2. Generic year-bucket YYYY-00-00_event-slug
  assert.equal(mod.isCanonicalEventFolderName("2026-00-00_family-misc"), true);
  assert.equal(mod.isCanonicalEventFolderName("2026-00-05_bad"), false);
  const gParsed = mod.parseEventFolderName("2026-00-00_family-misc", "2026");
  assert.equal(gParsed.category, "canonical");
  assert.equal(gParsed.isGenericYearBucket, true);
  assert.equal(gParsed.dateStart, "2026-00-00");
  assert.equal(mod.buildEventFolderNameFromDates("2026-00-00", "2026-00-00", "Family Misc"), "2026-00-00_family-misc");
  const gVal = mod.validateEventFrontmatter(
    { id: "2026-00-00_family-misc", title: "Family Misc", date_start: "2026-00-00", date_end: "2026-00-00", visibility: "private" },
    "2026-00-00_family-misc",
    "2026"
  );
  assert.equal(gVal.valid, true);
  assert.equal(gVal.clean, true);

  // 3. Multi-day event subfolder schema check (DD_event-slug -> YYYY-MM-DD_event-slug)
  const sub1 = mod.parseEventSubfolderName("14_city-tour", "2018-07-12_to_07-19_trip", "2018");
  assert.equal(sub1.category, "fixable");
  assert.equal(sub1.autoTransferable, true);
  assert.equal(sub1.suggestedFolderName, "2018-07-14_city-tour");

  const subCross = mod.parseEventSubfolderName("02_beach", "2018-07-29_to_08-05_island", "2018");
  assert.equal(subCross.autoTransferable, true);
  assert.equal(subCross.suggestedFolderName, "2018-08-02_beach");

  const subOk = mod.parseEventSubfolderName("2018-07-14_city-tour", "2018-07-12_to_07-19_trip", "2018");
  assert.equal(subOk.category, "canonical");
  assert.equal(subOk.needsRename, false);

  const subMmDd = mod.parseEventSubfolderName("07-15_harbor", "2018-07-12_to_07-19_trip", "2018");
  assert.equal(subMmDd.autoTransferable, true);
  assert.equal(subMmDd.suggestedFolderName, "2018-07-15_harbor");

  const audit = mod.classifyEventSubfolders(
    [
      { folderId: "s1", relPath: "library/2018/2018-07-12_to_07-19_trip/14_city-tour", totalFiles: 22 },
      { folderId: "s2", relPath: "library/2018/2018-07-12_to_07-19_trip/2018-07-15_museum", totalFiles: 10 },
      { folderId: "s3", relPath: "library/2004/2004-00-00_bolschoi/20040104_EvgeniOnegin", totalFiles: 8 },
      { folderId: "s4", relPath: "library/_collections/2011-2016 Hofkoh Party/2013-05-19_Gartenparty", totalFiles: 12 },
    ],
    [
      { relPath: "library/2018/2018-07-12_to_07-19_trip", isYearCollection: false },
      { relPath: "library/2004/2004-00-00_bolschoi", isYearCollection: true },
    ]
  );
  assert.equal(audit.summary.total, 3);
  assert.equal(audit.summary.collectionSubCount, 1);
  assert.equal(audit.summary.yearCollectionSubCount, 1);
  assert.equal(audit.summary.eventSubCount, 2);
  assert.equal(audit.summary.canonicalCount, 1);
  assert.equal(audit.summary.fixableCount, 2);
  assert.equal(audit.summary.autoFixableCount, 2);
  assert.equal(mod.parseEventSubfolderName("20040104_EvgeniOnegin", "2004-00-00_bolschoi", "2004").suggestedFolderName, "2004-01-04_evgeni-onegin");
  assert.equal(mod.parseEventSubfolderName("2012-02_Schnee", "", "2012").category, "manual");
  assert.equal(mod.parseEventSubfolderName("2012-02_Schnee", "", "2012").suggestedFolderName, "2012-02-01_schnee");

  // 4. Cluster year aggregation helpers
  const locDoc = computeLocationClusters({
    fileRecords: {
      c1: { driveFileId: "c1", state: "present", relPath: "library/2014/a.jpg", year: 2014, gps: { lat: 1.35, lng: 103.82 } },
      c2: { driveFileId: "c2", state: "present", relPath: "library/2013/b.jpg", year: 2013, gps: { lat: 1.35, lng: 103.82 } },
      c3: { driveFileId: "c3", state: "present", relPath: "library/2011/c.jpg", year: 2011, gps: { lat: 1.35, lng: 103.82 } },
    },
  });
  const cluster = locDoc.zones.canonical.clusters[0];
  assert.deepEqual(cluster[5], { 2014: 1, 2013: 1, 2011: 1 });
  const ySum = mod.summarizeClusterYears([cluster]);
  assert.equal(ySum.label, "2011–14");
  const breakdown = mod.getClusterYearBreakdown(ySum.byYear);
  assert.deepEqual(breakdown, [
    { year: "2014", count: 1 },
    { year: "2013", count: 1 },
    { year: "2011", count: 1 },
  ]);

  // 5. RAW import piles aggregation
  const impDoc = computeImportPiles({
    fileRecords: {
      lib1: { driveFileId: "lib1", state: "present", relPath: "library/2025/a.jpg", sha256: "sha_a", sizeBytes: 100 },
      r_ds1: { driveFileId: "r_ds1", state: "present", relPath: "raw/ds216/2025/a.jpg", sha256: "sha_a", sizeBytes: 100, takenAt: "2025-07-01T10:00:00Z", year: 2025 },
      r_s24_1: { driveFileId: "r_s24_1", state: "present", relPath: "raw/S24/sg/b.jpg", sha256: "sha_b", sizeBytes: 200, takenAt: "2025-07-14T10:00:00Z", year: 2025, gps: { lat: 1.35, lng: 103.82 } },
      r_s24_2: { driveFileId: "r_s24_2", state: "present", relPath: "raw/S24/sg/c.jpg", sha256: "sha_c", sizeBytes: 300, takenAt: "2025-07-14T11:00:00Z", year: 2025, gps: { lat: 1.35, lng: 103.82 } },
      r_s24_3: { driveFileId: "r_s24_3", state: "present", relPath: "raw/S24/old/d.jpg", sha256: "sha_a", sizeBytes: 100, takenAt: "2025-01-01T10:00:00Z", year: 2025 },
    },
  });
  assert.equal(impDoc.canonicalTotalFiles, 1);
  assert.equal(impDoc.totalRawFiles, 4);
  assert.equal(impDoc.totalImported, 2);
  assert.equal(impDoc.totalUnimported, 2);
  const s24 = impDoc.sources.find((s) => s.source === "S24");
  assert.equal(s24.unimportedCount, 2);
  assert.equal(s24.importedCount, 1);
  assert.equal(s24.dayPiles[0].key, "2025-07-14");
  assert.equal(s24.dayPiles[0].unimported, 2);
  assert.equal(mod.suggestImportFolderName(s24.dayPiles[0], "Singapore", ""), "2025-07-14_singapore-sg");
  const ds216 = impDoc.sources.find((s) => s.source === "ds216");
  assert.equal(ds216.isFrozenBaseline, true);
  assert.equal(ds216.unimportedCount, 0);

  // 6. Single-day vs multi-day vs year collection counters & Library year sorting
  const cls = mod.classifyLibraryEventFolders([
    { folderId: "y2025", relPath: "library/2025", totalFileCount: 100 },
    { folderId: "e_single", relPath: "library/2025/2025-05-01_park", totalFileCount: 20 },
    { folderId: "e_multi", relPath: "library/2025/2025-07-10_to_07-15_alps", totalFileCount: 50 },
    { folderId: "e_coll", relPath: "library/2025/2025-00-00_misc", totalFileCount: 30 },
    { folderId: "y2024", relPath: "library/2024", totalFileCount: 200 },
    { folderId: "e24_1", relPath: "library/2024/2024-03-01_a", totalFileCount: 10 },
  ]);
  assert.equal(cls.summary.totalFolders, 4);
  assert.equal(cls.summary.totalEvents, 3);
  assert.equal(cls.summary.singleDayEventCount, 2);
  assert.equal(cls.summary.multiDayEventCount, 1);
  assert.equal(cls.summary.yearCollectionCount, 1);
  assert.equal(mod.sortLibraryYears(cls.years, "events_desc")[0].year, "2025");
  assert.equal(mod.sortLibraryYears(cls.years, "pictures_desc")[0].year, "2024");
  assert.equal(mod.sortLibraryYears(cls.years, "year_desc")[0].year, "2025");
});

test("v1.5.2: copy multiplicity, source parity & imported_copy vs canonical_dup", () => {
  const fileRecords = {
    l1: { driveFileId: "l1", state: "present", relPath: "library/2025/a.jpg", rootRole: "canonical", sha256: "aaa", sizeBytes: 100 },
    l2: { driveFileId: "l2", state: "present", relPath: "library/2025/dup_a.jpg", rootRole: "canonical", sha256: "aaa", sizeBytes: 100 },
    l3: { driveFileId: "l3", state: "present", relPath: "library/2025/b.jpg", rootRole: "canonical", sha256: "bbb", sizeBytes: 200 },
    d1: { driveFileId: "d1", state: "present", relPath: "raw/ds216/a.jpg", rootRole: "staging", sha256: "aaa", sizeBytes: 100 },
    d2: { driveFileId: "d2", state: "present", relPath: "raw/ds216/b.jpg", rootRole: "staging", sha256: "bbb", sizeBytes: 200 },
    i1: { driveFileId: "i1", state: "present", relPath: "raw/iCloud/c1.jpg", rootRole: "staging", sha256: "ccc", sizeBytes: 300 },
    i2: { driveFileId: "i2", state: "present", relPath: "raw/iCloud/c2.jpg", rootRole: "staging", sha256: "ccc", sizeBytes: 300 },
    i3: { driveFileId: "i3", state: "present", relPath: "raw/iCloud/c3.jpg", rootRole: "staging", sha256: "ccc", sizeBytes: 300 },
    i4: { driveFileId: "i4", state: "present", relPath: "raw/iCloud/b.jpg", rootRole: "staging", sha256: "bbb", sizeBytes: 200 },
  };
  const z = computeZoneStatsAndOverlap({ fileRecords, folderMap: {}, now: "2026-12-30T13:20:00Z" });
  assert.equal(z.overlap.combinedUniqueSha, 3);
  assert.equal(z.zones.canonical.multiplicity.singleCount, 1);
  assert.equal(z.zones.canonical.multiplicity.dup2Count, 1);
  assert.equal(z.zones.canonical.multiplicity.duplicateGroupCount, 1);
  assert.equal(z.zones.canonical.multiplicity.extraFiles, 1);
  assert.equal(z.zones.staging.multiplicity.dup2Count, 1); // bbb (ds216 + iCloud)
  assert.equal(z.zones.staging.multiplicity.dup3Count, 1); // ccc (i1, i2, i3)
  assert.equal(z.zones.staging.multiplicity.extraFiles, 3);
  assert.equal(z.ds216Parity.matchPct, 100);
  assert.equal(z.ds216Parity.libraryOnlyCount, 0);
  assert.equal(z.ds216Parity.ds216OnlyCount, 0);
  const icloud = z.sources.find((s) => s.source === "iCloud");
  assert.equal(icloud.importedSha, 1);
  assert.equal(icloud.unimportedSha, 1);
  assert.equal(icloud.shareOfLibraryPct, 50);

  const dups = computeDuplicateGroups(fileRecords, "2026-12-30T13:20:00Z");
  assert.equal(dups.aaa.relation, "canonical_dup");
  assert.equal(dups.bbb.relation, "imported_copy");
  assert.equal(dups.ccc.relation, "staging_dup");
});

test("v1.5.6: Google Maps URL parser & archive coherence report (checks 1–6)", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  // Google Maps / OSM paste parser
  assert.deepEqual(
    mod.parseGoogleMapsInput("10.7769, 106.7009"),
    { valid: true, empty: false, lat: 10.7769, lng: 106.7009, source: "coords" }
  );
  assert.deepEqual(
    mod.parseGoogleMapsInput("https://www.google.com/maps/place/Marina+Bay/@1.2834,103.8607,15z/data=!3d1.28355!4d103.86088"),
    { valid: true, empty: false, lat: 1.28355, lng: 103.86088, source: "gmaps_pin" }
  );
  assert.deepEqual(
    mod.parseGoogleMapsInput("https://www.google.com/maps/@48.13715,11.57612,17z"),
    { valid: true, empty: false, lat: 48.13715, lng: 11.57612, source: "gmaps_at" }
  );
  assert.deepEqual(
    mod.parseGoogleMapsInput("https://www.google.com/maps?q=35.6895,139.6917"),
    { valid: true, empty: false, lat: 35.6895, lng: 139.6917, source: "gmaps_query" }
  );
  assert.equal(mod.parseGoogleMapsInput("not a map link").valid, false);
  // Exact DMS coordinates & short Google Maps link detection
  const dms = mod.parseGoogleMapsInput(`10°45'37.8"N 106°41'23.1"E`);
  assert.equal(dms.valid, true);
  assert.equal(dms.source, "dms");
  assert.ok(Math.abs(dms.lat - 10.7605) < 0.0001);
  assert.ok(Math.abs(dms.lng - 106.68975) < 0.0001);
  assert.equal(mod.isShortMapUrl("https://maps.app.goo.gl/NdMxA6rtm96FPyc87"), true);
  assert.equal(mod.isShortMapUrl("https://www.google.com/maps/@10,106,15z"), false);

  // Archive coherence report
  const coh = computeArchiveCoherenceReport({
    fileRecords: {
      f1: { driveFileId: "f1", parentId: "ev1", name: "IMG_1.JPG", relPath: "library/2016/2016-01-01_a/IMG_1.JPG", rootRole: "canonical", state: "present", mimeType: "image/jpeg", takenAt: "2006-08-01T10:00:00Z", takenAtSource: "exif", thumbStatus: "ready", thumbPath: "thumbs/a.webp" },
      f2: { driveFileId: "f2", parentId: "ev1", name: "IMG_2.JPG", relPath: "library/2016/2016-01-01_a/IMG_2.JPG", rootRole: "staging", state: "present", mimeType: "image/jpeg", takenAt: "", thumbStatus: "none" },
    },
    folderMap: { ev1: { relPath: "library/2016/2016-01-01_a" } },
    eventDrafts: { ev1: { cover: "MISSING.JPG" } },
  });
  assert.equal(coh.brokenCoverCount, 1);
  assert.equal(coh.exifYearMismatchCount, 1);
  assert.equal(coh.missingExifDateCount, 1);
  assert.equal(coh.missingThumbCount, 1);
  assert.equal(coh.invalidRootRoleCount, 1);
  assert.equal(coh.validImageCount, 2);
});

test("v1.5.8: Import Helper separates EXIF/filename dates from upload-date fallback & extracts clues", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  const imp = computeImportPiles({
    fileRecords: {
      h1: { driveFileId: "h1", state: "present", relPath: "raw/iCloud/a.heic", name: "IMG_1.HEIC", ext: "heic", sha256: "h1", takenAt: "2025-07-14T10:00:00Z", takenAtSource: "exif", sizeBytes: 100 },
      j1: { driveFileId: "j1", state: "present", relPath: "raw/iCloud/b.jpg", name: "singapore_beach_1.jpg", ext: "jpg", sha256: "j1", takenAt: "2026-12-26T10:00:00Z", takenAtSource: "createdTime", sizeBytes: 200 },
      j2: { driveFileId: "j2", state: "present", relPath: "raw/iCloud/c.jpg", name: "singapore_beach_2.jpg", ext: "jpg", sha256: "j2", takenAt: "2026-12-26T10:05:00Z", takenAtSource: "createdTime", sizeBytes: 200 },
      f1: { driveFileId: "f1", state: "present", relPath: "raw/iCloud/d.jpg", name: "IMG_20240809_120000.jpg", ext: "jpg", sha256: "f1", takenAt: "2026-12-26T10:10:00Z", takenAtSource: "createdTime", sizeBytes: 150 },
    },
  });
  assert.equal(imp.schemaVersion, 2);
  const ic = imp.sources.find((s) => s.source === "iCloud");
  assert.equal(ic.exifCount, 2); // 1 real EXIF + 1 filename date
  assert.equal(ic.fallbackDateCount, 2);
  const datedOnly = mod.filterAndSortImportPiles(ic.dayPiles, { dateQuality: "dated", status: "unimported" });
  assert.equal(datedOnly.length, 2);
  assert.ok(datedOnly.some((p) => p.key === "2025-07-14" && p.exifCount === 1));
  assert.ok(datedOnly.some((p) => p.key === "2024-08-09" && p.filenameDateCount === 1));
  const fallbackOnly = mod.filterAndSortImportPiles(ic.dayPiles, { dateQuality: "fallback", status: "unimported" });
  assert.equal(fallbackOnly.length, 1);
  assert.equal(fallbackOnly[0].key, "2026-12-26");
  assert.ok(fallbackOnly[0].clues.includes("singapore"));
  assert.equal(mod.suggestImportFolderName(fallbackOnly[0], "", ""), "2026-12-26_singapore");
  const heicOnly = mod.filterAndSortImportPiles(ic.dayPiles, { dateQuality: "dated", extFilter: "heic_raw", status: "unimported" });
  assert.equal(heicOnly.length, 1);
  assert.equal(heicOnly[0].key, "2025-07-14");
  assert.equal(mod.suggestImportFolderName({ key: "2018-02-21", folderHint: "iCloud", clues: [] }, "", ""), "2018-02-21_event");
  assert.equal(mod.suggestImportFolderName({ key: "2018-02-21", folderHint: "iCloud", clues: [] }, "Singapore", ""), "2018-02-21_singapore");
});

test("v1.5.11: buildEventHeatmapYearData builds 2004–2027 GitHub calendar grid", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  const hm = mod.buildEventHeatmapYearData(
    [
      { folderId: "e1", title: "Day Trip", dateStart: "2024-07-02", dateEnd: "2024-07-02", eventKind: "single_day", totalFiles: 60 },
      { folderId: "e2", title: "Summer Tour", dateStart: "2024-07-01", dateEnd: "2024-07-03", eventKind: "multi_day", totalFiles: 90 },
      { folderId: "yc", title: "Misc", dateStart: "2024-00-00", isYearCollection: true, totalFiles: 50 },
    ],
    2024
  );
  assert.equal(hm.year, 2024);
  assert.equal(hm.totalActiveDays, 3);
  assert.equal(hm.totalSingleDays, 1);
  assert.equal(hm.totalMultiDays, 3);
  assert.equal(hm.maxPics, 90);
  const flat = hm.weeks.flat().filter((c) => c.inYear);
  assert.equal(flat.length, 366);
  const jul2 = flat.find((c) => c.date === "2024-07-02");
  assert.equal(jul2.data.singleCount, 1);
  assert.equal(jul2.data.multiCount, 1);
});

test("v1.5.13: duplicate thumb sharing, subfolder README audit, route hash, mergeImportSourcePiles & exif_only filter", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  // 1. computeDuplicateGroups propagates ready thumbPath and mimeType across copies
  const sha = "5a8bd5f040a1d33aff2a00000000000000000000000000000000000000000001";
  const groups = computeDuplicateGroups(
    {
      f1: { driveFileId: "f1", state: "present", rootRole: "canonical", relPath: "library/2010/1108_SDW_1110/Henry/Feier/DSC00764.jpg", name: "DSC00764.jpg", mimeType: "image/jpeg", sha256: sha, sizeBytes: 1000, thumbStatus: "ready", thumbPath: `thumbs/${sha}.webp` },
      f2: { driveFileId: "f2", state: "present", rootRole: "canonical", relPath: "library/2010/1108_SDW_1110/Henry/Feier/DSC00758.jpg", name: "DSC00758.jpg", mimeType: "image/jpeg", sha256: sha, sizeBytes: 1000 },
    },
    "2027-01-01T00:00:00Z"
  );
  assert.equal(groups[sha].thumbPath, `thumbs/${sha}.webp`);
  assert.equal(groups[sha].thumbStatus, "ready");
  assert.equal(groups[sha].filesMeta[1].thumbPath, `thumbs/${sha}.webp`);
  assert.equal(groups[sha].filesMeta[1].thumbStatus, "ready");
  assert.equal(groups[sha].filesMeta[1].mimeType, "image/jpeg");

  // Frontend fallback resolves canonical SHA-256 thumb path even for older duplicate docs
  assert.equal(
    mod.resolveDuplicateCopyThumbPath({ sha256: sha, filesMeta: [{ driveFileId: "f2" }] }, { driveFileId: "f2" }),
    `thumbs/${sha}.webp`
  );

  // 2. Subfolder README audit & template generation
  const subAudit = mod.classifyEventSubfolders(
    [
      { folderId: "s1", relPath: "library/2024/2024-07-01_to_07-03_trip/2024-07-01_arrival", totalFiles: 12, hasReadme: true },
      { folderId: "s2", relPath: "library/2024/2024-07-01_to_07-03_trip/2024-07-02_hike", totalFiles: 25, hasReadme: false },
    ],
    [
      { folderId: "e1", relPath: "library/2024/2024-07-01_to_07-03_trip", eventKind: "multi_day", title: "Summer Trip", location: "Alps", geo: "47.0, 11.0" },
    ],
    {}
  );
  assert.equal(subAudit.summary.readmeReadyCount, 1);
  assert.equal(subAudit.summary.readmeMissingCount, 1);
  assert.equal(subAudit.summary.multiDayParentsMissingSubReadme, 1);
  const md = mod.buildSubfolderReadmeTemplate(subAudit.items[1], { location: "Alps", geo: "47.0, 11.0", visibility: "private" });
  assert.ok(md.includes('location: "Alps"'));
  assert.ok(md.includes("## Story"));

  // 3. History hash routing round-trip & backwards compatibility
  const h = mod.buildRouteHash({ tab: "review", reviewSubTab: "duplicates" });
  assert.equal(h, "#/review/duplicates");
  assert.deepEqual(mod.parseRouteHash(h), {
    tab: "review",
    reviewSubTab: "duplicates",
    systemSubTab: null,
    filterYear: "",
    filterParent: "",
  });
  assert.equal(mod.parseRouteHash("#/review/import").tab, "import");
  assert.equal(mod.parseRouteHash("#/import").tab, "import");
  assert.equal(mod.buildRouteHash({ tab: "library", filterYear: "2024" }), "#/library?year=2024");

  // 4. Merged Import sources & exif_only filter
  const merged = mod.mergeImportSourcePiles(
    [
      { source: "s24", isFrozenBaseline: false, dayPiles: [{ key: "2025-05-01", year: "2025", dateQuality: "dated", exifCount: 10, filenameDateCount: 0, total: 10, unimported: 10, imported: 0, bytes: 100, unimportedBytes: 100, extCounts: { jpg: 10 }, clues: ["trip"], gpsCount: 10, centerLat: 10, centerLng: 20 }] },
      { source: "iCloud", isFrozenBaseline: false, dayPiles: [{ key: "2025-05-01", year: "2025", dateQuality: "dated", exifCount: 5, filenameDateCount: 0, total: 5, unimported: 5, imported: 0, bytes: 50, unimportedBytes: 50, extCounts: { heic: 5 }, clues: [], gpsCount: 0, centerLat: null, centerLng: null }, { key: "2025-05-02", year: "2025", dateQuality: "dated", exifCount: 0, filenameDateCount: 4, total: 4, unimported: 4, imported: 0, bytes: 40, unimportedBytes: 40, extCounts: { jpg: 4 }, clues: [] }] },
      { source: "ds216", isFrozenBaseline: true, dayPiles: [{ key: "2010-01-01", year: "2010", dateQuality: "dated", exifCount: 50, total: 50, unimported: 50 }] },
    ],
    "day"
  );
  assert.equal(merged.length, 2); // ds216 excluded
  const may1 = merged.find((p) => p.key === "2025-05-01");
  assert.equal(may1.unimported, 15);
  assert.equal(may1.exifCount, 15);
  const exifOnly = mod.filterAndSortImportPiles(merged, { dateQuality: "exif_only", status: "unimported" });
  assert.equal(exifOnly.length, 1);
  assert.equal(exifOnly[0].key, "2025-05-01");

  // 5. Option B: template pool folders excluded from photo counts across scanner
  const { DEFAULT_EXCLUDE_PATTERNS } = require("./scanner");
  assert.ok(DEFAULT_EXCLUDE_PATTERNS.includes("library/_template/**"));
  assert.ok(DEFAULT_EXCLUDE_PATTERNS.includes("library/_templates/**"));
  const tplRes = classifyDriveItem(
    { name: "README.md", relPath: "library/_template/event-001/README.md", mimeType: "text/markdown" },
    {}
  );
  assert.equal(tplRes.kind, "excluded");
});

test("v1.5.14: findSameDayLibraryEvents and classifyImportCollisions (GPS/size/res/stem)", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  const hits = mod.findSameDayLibraryEvents("2016-10-06", [
    { folderId: "e1", currentName: "2016-10-06_angkor-wat", dateStart: "2016-10-06", dateEnd: "2016-10-06", isYearCollection: false },
    { folderId: "e2", currentName: "2016-10-01_to_10-08_trip", dateStart: "2016-10-01", dateEnd: "2016-10-08", isYearCollection: false },
    { folderId: "e3", currentName: "2016-00-00_misc", dateStart: "2016-00-00", isYearCollection: true },
  ]);
  assert.equal(hits.length, 2);

  const report = mod.classifyImportCollisions(
    [
      { driveFileId: "r_exact", name: "IMG_1.JPG", sha256: "aaa", sizeBytes: 1000, width: 3264, height: 2448, hasGps: false },
      { driveFileId: "r_gps", name: "IMG_2.JPG", sha256: "bbb", sizeBytes: 1562, width: 3264, height: 2448, hasGps: true },
      { driveFileId: "r_heic", name: "IMG_3.HEIC", sha256: "ccc", sizeBytes: 2200, width: 4032, height: 3024, hasGps: true },
      { driveFileId: "r_keep", name: "IMG_4.JPG", sha256: "ddd", sizeBytes: 1000, width: 1600, height: 1200, hasGps: false },
      { driveFileId: "r_new", name: "IMG_5.JPG", sha256: "eee", sizeBytes: 3500, width: 3264, height: 2448, hasGps: true },
    ],
    [
      { driveFileId: "l1", name: "IMG_1.jpg", sha256: "aaa", sizeBytes: 1000, width: 3264, height: 2448, hasGps: false },
      { driveFileId: "l2", name: "IMG_2.jpg", sha256: "xxx", sizeBytes: 1289, width: 3264, height: 2448, hasGps: false },
      { driveFileId: "l3", name: "IMG_3.jpg", sha256: "yyy", sizeBytes: 1800, width: 3264, height: 2448, hasGps: false },
      { driveFileId: "l4", name: "IMG_4.jpg", sha256: "zzz", sizeBytes: 2000, width: 3264, height: 2448, hasGps: false },
    ]
  );
  assert.equal(report.summary.exactCount, 1);
  assert.equal(report.summary.newCount, 1);
  assert.equal(report.summary.collisionCount, 3);
  assert.equal(report.summary.rawHasGpsOnlyCount, 2);
  assert.equal(report.summary.higherResCount, 1);
  assert.equal(report.summary.formatDiffCount, 1);
  assert.equal(report.summary.upgradeCount, 2);
  assert.equal(report.summary.keepLibraryCount, 1);
});

test("v1.6.0: library/data SQLite exclusions and transferLogToCsv", async () => {
  const path = require("path");
  const { pathToFileURL } = require("url");
  const { DEFAULT_EXCLUDE_PATTERNS } = require("./scanner");
  const mod = await import(
    pathToFileURL(path.resolve(__dirname, "../public/js/curation.js")).href
  );

  assert.ok(DEFAULT_EXCLUDE_PATTERNS.includes("library/data/**"));
  assert.ok(DEFAULT_EXCLUDE_PATTERNS.includes("*.sqlite"));
  assert.equal(
    classifyDriveItem({ name: "catalog.sqlite", relPath: "library/data/catalog.sqlite", mimeType: "application/octet-stream" }, {}).kind,
    "excluded"
  );

  const csv = mod.transferLogToCsv({
    transferId: "tr_test",
    eventRelPath: "library/2019/2019-07-11_doha",
    movedFiles: [{ driveFileId: "m1", name: "IMG_1.JPG", fromParentId: "raw1" }],
    failedFiles: [{ driveFileId: "f1", name: "IMG_2.HEIC", error: "Missing Editor, check \"raw/\"" }],
  });
  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes("tr_test,moved,m1,IMG_1.JPG"));
  assert.ok(lines[2].includes('"Missing Editor, check ""raw/"""'));
});
