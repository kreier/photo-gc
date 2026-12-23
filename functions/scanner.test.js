"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GOOGLE_FOLDER_MIME,
  classifyDriveItem,
  extractTechnicalMetadata,
  assertPublicStatsSafe,
  computeCountsResult,
  computeDuplicateGroups,
  computeFullPublicStats,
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
