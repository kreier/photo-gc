"""Synthetic unit tests for ADR-0011 SQLite catalog snapshot & perceptual similarity."""

from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path

from photo_gc.sqlite_catalog import (
    apply_change_events,
    build_catalog_from_records,
    canonical_copy_score,
    dhash_hamming_distance,
    dhash_hex_to_signed_and_bands,
    finalize_snapshot,
    find_similar_pairs,
    open_catalog_db,
)


class SqliteCatalogTest(unittest.TestCase):
    def test_dhash_bands_and_hamming_distance(self) -> None:
        a = dhash_hex_to_signed_and_bands("ff00aa550f0f33cc")
        b = dhash_hex_to_signed_and_bands("ff00aa550f0f33cd")
        self.assertIsNotNone(a)
        self.assertIsNotNone(b)
        assert a and b
        # MSB set -> signed negative int64
        self.assertLess(a[0], 0)
        self.assertEqual(dhash_hamming_distance(a[0], b[0]), 1)
        # First 3 bands identical (pigeonhole property)
        self.assertEqual(a[1:4], b[1:4])

    def test_canonical_copy_priority(self) -> None:
        stripped_lib = {
            "status": "active",
            "has_gps": 0,
            "exif_count": 2,
            "width": 3264,
            "height": 2448,
            "size_bytes": 1_289_000,
            "role": "library",
        }
        gps_raw = {
            "status": "active",
            "has_gps": 1,
            "exif_count": 3,
            "width": 3264,
            "height": 2448,
            "size_bytes": 1_562_000,
            "role": "raw",
        }
        self.assertGreater(canonical_copy_score(gps_raw), canonical_copy_score(stripped_lib))

        # Tie-breaker: library beats raw when metadata & size are identical
        same_raw = dict(gps_raw, role="raw")
        same_lib = dict(gps_raw, role="library")
        self.assertGreater(canonical_copy_score(same_lib), canonical_copy_score(same_raw))

    def test_build_similarity_replay_and_finalize(self) -> None:
        sha_orig = "a" * 64
        sha_wa = "b" * 64
        sha_other = "c" * 64
        sha_purged = "d" * 64

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "catalog.sqlite"
            conn = open_catalog_db(db_path, wal=True)
            counts = build_catalog_from_records(
                conn,
                folders=[
                    {"folderId": "fl1", "relPath": "library/2020/2020-05-01_trip", "rootRole": "canonical"},
                    {"folderId": "fr1", "relPath": "raw/iCloud", "rootRole": "staging"},
                ],
                files=[
                    # Original high-res with GPS in library
                    {
                        "driveFileId": "f_orig",
                        "relPath": "library/2020/2020-05-01_trip/IMG_1001.JPG",
                        "sha256": sha_orig,
                        "sizeBytes": 3_200_000,
                        "width": 4032,
                        "height": 3024,
                        "hasGps": True,
                        "gps": {"lat": 10.7, "lng": 106.6},
                        "takenAt": "2020-05-01T10:00:00Z",
                        "takenAtSource": "exif",
                        "cameraMake": "Apple",
                        "cameraModel": "iPhone 11",
                        "state": "present",
                    },
                    # Exact duplicate byte copy with same SHA-256 in raw (no GPS flag -> loses canonical)
                    {
                        "driveFileId": "f_dup_raw",
                        "relPath": "raw/iCloud/IMG_1001_copy.JPG",
                        "sha256": sha_orig,
                        "sizeBytes": 3_200_000,
                        "width": 4032,
                        "height": 3024,
                        "hasGps": False,
                        "state": "present",
                    },
                    # WhatsApp downscaled copy (different sha256, dhash distance 2)
                    {
                        "driveFileId": "f_wa",
                        "relPath": "raw/iCloud/IMG-20200501-WA0001.jpg",
                        "sha256": sha_wa,
                        "sizeBytes": 140_000,
                        "width": 1600,
                        "height": 1200,
                        "hasGps": False,
                        "state": "present",
                    },
                    # Unrelated image (very different dhash)
                    {
                        "driveFileId": "f_other",
                        "relPath": "library/2020/2020-05-01_trip/IMG_9999.JPG",
                        "sha256": sha_other,
                        "sizeBytes": 2_500_000,
                        "width": 4032,
                        "height": 3024,
                        "state": "present",
                    },
                ],
                tombstones=[
                    {"sha256": sha_purged, "reasonCode": "exact_duplicate", "reasonNote": "test purge", "deletedAt": "2027-01-01T00:00:00Z"}
                ],
                transfers=[
                    {"transferId": "tr_1", "type": "template_import", "status": "failed", "eventRelPath": "library/2019/2019-07-11_doha", "requestedCount": 118, "movedCount": 0, "failedCount": 118}
                ],
                dhash_by_sha256={
                    sha_orig: "123456789abcdef0",
                    sha_wa: "123456789abcdef3",  # hamming distance 2 from sha_orig
                    sha_other: "fedcba9876543210",
                },
            )
            self.assertEqual(counts["files"], 4)
            self.assertEqual(counts["images"], 4)  # 3 active from files + 1 rejected tombstone
            self.assertEqual(counts["dhash"], 3)
            self.assertEqual(counts["decisions"], 1)
            self.assertEqual(counts["transfers"], 1)

            # Verify BLOB(32) storage for file_sha256
            blob = conn.execute("SELECT file_sha256 FROM files WHERE gdrive_id = 'f_orig'").fetchone()[0]
            self.assertIsInstance(blob, bytes)
            self.assertEqual(len(blob), 32)

            # Perceptual similarity catches WhatsApp downscaled copy
            pairs = find_similar_pairs(conn, max_distance=6)
            self.assertEqual(len(pairs), 1)
            self.assertEqual(pairs[0].kind, "social_media_downscaled")
            self.assertEqual(pairs[0].distance, 2)
            orig_row = conn.execute("SELECT id FROM files WHERE gdrive_id = 'f_orig'").fetchone()[0]
            wa_row = conn.execute("SELECT id FROM files WHERE gdrive_id = 'f_wa'").fetchone()[0]
            self.assertEqual(pairs[0].keep_file_id, orig_row)
            self.assertEqual(pairs[0].other_file_id, wa_row)

            # Replay change events (quarantine + purge) and verify tombstone persists
            applied = apply_change_events(
                conn,
                [
                    {"action": "quarantine", "gdrive_id": "f_wa", "reason": "whatsapp_downscaled"},
                    {"action": "purge", "gdrive_id": "f_wa", "reason": "verified_duplicate"},
                ],
            )
            self.assertEqual(applied, 2)
            wa_state = conn.execute("SELECT status FROM files WHERE gdrive_id = 'f_wa'").fetchone()[0]
            self.assertEqual(wa_state, "purged")
            dec_count = conn.execute("SELECT COUNT(*) FROM decisions").fetchone()[0]
            self.assertEqual(dec_count, 3)

            # Finalize switches away from WAL to single-file DELETE journal
            finalize_snapshot(conn)
            jmode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
            self.assertEqual(jmode.lower(), "delete")
            conn.close()
            self.assertFalse(Path(str(db_path) + "-wal").exists())


if __name__ == "__main__":
    unittest.main()
