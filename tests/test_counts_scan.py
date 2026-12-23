import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.cli import build_parser
from photo_gc.config import GOOGLE_FOLDER_MIME, ScanRootConfig
from photo_gc.models import DriveItem, assert_public_stats_safe
from photo_gc.planner import plan_counts_scan


def _folder(fid: str, name: str, parent_id: str, rel_path: str) -> DriveItem:
    return DriveItem(
        id=fid,
        name=name,
        mime_type=GOOGLE_FOLDER_MIME,
        parents=(parent_id,),
        parent_id=parent_id,
        rel_path=rel_path,
    )


def _file(fid: str, name: str, parent_id: str, rel_path: str, size: int = 100, trashed: bool = False) -> DriveItem:
    return DriveItem(
        id=fid,
        name=name,
        mime_type="image/jpeg",
        parents=(parent_id,),
        parent_id=parent_id,
        rel_path=rel_path,
        size_bytes=size,
        trashed=trashed,
    )


class TestCountsScan(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = ScanRootConfig(root_id="primary", drive_folder_id="root_id")

    def test_counts_scan_writes_only_folders_and_stats_preserving_metadata(self) -> None:
        items = [
            _folder("raw_id", "raw", "root_id", "raw"),
            _folder("s24_id", "S24", "raw_id", "raw/S24"),
            _file("f1", "a.jpg", "s24_id", "raw/S24/a.jpg", size=1000),
            _file("f2", "b.jpg", "s24_id", "raw/S24/b.jpg", size=2000),
            _file("f3", "c.jpg", "raw_id", "raw/c.jpg", size=500),
            _file("f4", "trash.jpg", "raw_id", "raw/trash.jpg", size=9999, trashed=True),
            _file("f5", ".DS_Store", "raw_id", "raw/.DS_Store", size=128),
        ]
        prev_stats = {
            "totalFiles": 1,
            "totalPhotos": 1,
            "byYear": {"2024": 1},
            "byCamera": {"samsung SM-S928B": 1},
            "byMimeType": {"image/jpeg": 1},
            "byExtension": {"jpg": 1},
            "byCategory": {},
            "hasGpsCount": 1,
            "duplicateGroupCount": 2,
            "duplicateExtraBytes": 4096,
            "findingsCount": 0,
            "lastFullScanAt": "2026-12-20T00:00:00+00:00",
        }

        plan = plan_counts_scan(
            config=self.cfg,
            observed_items=items,
            existing_stats=prev_stats,
            now="2026-12-23T08:00:00+00:00",
            run_id="cnt_test",
        )

        # Zero per-file / event / finding / duplicate writes!
        self.assertEqual(plan.file_upserts, {})
        self.assertEqual(plan.events, [])
        self.assertEqual(plan.finding_upserts, {})
        self.assertEqual(plan.duplicate_group_upserts, {})
        self.assertEqual(plan.scan_run.mode, "counts")

        # Folder rollups (root + raw + S24).
        self.assertEqual(plan.folder_upserts["s24_id"]["directFileCount"], 2)
        self.assertEqual(plan.folder_upserts["s24_id"]["totalFileCount"], 2)
        self.assertEqual(plan.folder_upserts["s24_id"]["totalBytes"], 3000)
        self.assertEqual(plan.folder_upserts["raw_id"]["directFileCount"], 1)
        self.assertEqual(plan.folder_upserts["raw_id"]["totalFileCount"], 3)
        self.assertEqual(plan.folder_upserts["root_id"]["totalBytes"], 3500)

        # Stats updated counts while preserving prior metadata breakdowns.
        stats = plan.stats_library
        assert_public_stats_safe(stats)
        self.assertEqual(stats["totalFiles"], 3)
        self.assertEqual(stats["totalPhotos"], 3)
        self.assertEqual(stats["totalFolders"], 3)
        self.assertEqual(stats["totalBytes"], 3500)
        self.assertEqual(stats["byYear"], {"2024": 1})
        self.assertEqual(stats["byCamera"], {"samsung SM-S928B": 1})
        self.assertEqual(stats["hasGpsCount"], 1)
        self.assertEqual(stats["duplicateGroupCount"], 2)
        self.assertEqual(stats["lastScanMode"], "counts")
        self.assertEqual(stats["lastCountsScanAt"], "2026-12-23T08:00:00+00:00")
        self.assertEqual(stats["lastFullScanAt"], "2026-12-20T00:00:00+00:00")
        self.assertEqual(plan.scan_run.summary["excluded"], 1)

    def test_counts_scan_total_failure_preserves_existing_state(self) -> None:
        plan = plan_counts_scan(
            config=self.cfg,
            observed_items=[],
            scan_status="failed",
            errors=[{"folderId": "root_id", "error": "permission denied"}],
            now="2026-12-23T08:00:00+00:00",
            run_id="cnt_fail",
        )
        self.assertEqual(plan.folder_upserts, {})
        self.assertEqual(plan.stats_library, {})
        self.assertEqual(plan.scan_run.status, "failed")

    def test_cli_supports_counts_mode_and_process_scans(self) -> None:
        parser = build_parser()
        scan_args = parser.parse_args(["scan", "--mode", "counts", "--root-folder-id", "abc"])
        self.assertEqual(scan_args.mode, "counts")
        proc_args = parser.parse_args(["process-scans", "--root-folder-id", "abc", "--limit", "3"])
        self.assertEqual(proc_args.command, "process-scans")
        self.assertEqual(proc_args.limit, 3)


if __name__ == "__main__":
    unittest.main()
