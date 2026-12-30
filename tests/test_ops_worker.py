import sys
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.config import GOOGLE_FOLDER_MIME, ScanRootConfig
from photo_gc.models import DriveItem
from photo_gc.ops_worker import execute_operation
from photo_gc.planner import CatalogState, plan_full_scan


class FakeDriveMutator:
    def __init__(self, files: dict[str, dict[str, Any]], corrupt_after_move: bool = False) -> None:
        self.files = {k: dict(v) for k, v in files.items()}
        self.folders: dict[tuple[str, str], str] = {}
        self.calls: list[str] = []
        self.corrupt_after_move = corrupt_after_move

    def get_file_meta(self, file_id: str) -> dict[str, Any]:
        if file_id not in self.files:
            raise KeyError(file_id)
        return dict(self.files[file_id])

    def move_file(self, file_id: str, new_parent_id: str, remove_parent_ids: list[str]) -> dict[str, Any]:
        self.calls.append(f"move:{file_id}->{new_parent_id}")
        f = self.files[file_id]
        parents = [p for p in f.get("parents", []) if p not in remove_parent_ids]
        if new_parent_id not in parents:
            parents.append(new_parent_id)
        f["parents"] = parents
        if self.corrupt_after_move:
            f["sha256Checksum"] = "f" * 64
        return dict(f)

    def rename_file(self, file_id: str, new_name: str) -> dict[str, Any]:
        self.calls.append(f"rename:{file_id}->{new_name}")
        self.files[file_id]["name"] = new_name
        return dict(self.files[file_id])

    def ensure_folder(self, parent_id: str, name: str) -> str:
        key = (parent_id, name)
        if key not in self.folders:
            self.folders[key] = f"dir_{name}"
        return self.folders[key]


class TestOpsWorker(unittest.TestCase):
    def setUp(self) -> None:
        self.drive = FakeDriveMutator(
            {
                "f1": {
                    "id": "f1",
                    "name": "img_001.jpg",
                    "parents": ["s24_dir"],
                    "sha256Checksum": "a" * 64,
                }
            }
        )

    def test_skips_unapproved_pending_op(self) -> None:
        res = execute_operation(
            "op1",
            {"type": "quarantine", "status": "pending", "driveFileId": "f1"},
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(res.status, "skipped")
        self.assertEqual(self.drive.calls, [])

    def test_refuses_permanent_delete(self) -> None:
        res = execute_operation(
            "op_del",
            {"type": "delete", "status": "approved", "driveFileId": "f1"},
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(res.status, "failed")
        self.assertIn("disabled by design", res.message)
        self.assertEqual(self.drive.calls, [])

    def test_dry_run_performs_zero_mutations(self) -> None:
        res = execute_operation(
            "op_q",
            {
                "type": "quarantine",
                "status": "approved",
                "driveFileId": "f1",
                "expectedSha256": "a" * 64,
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=True,
        )
        self.assertEqual(res.status, "dry_run")
        self.assertEqual(self.drive.calls, [])

    def test_quarantine_and_revert_preserve_sha256(self) -> None:
        q = execute_operation(
            "op_q",
            {
                "type": "quarantine",
                "status": "approved",
                "driveFileId": "f1",
                "expectedSha256": "a" * 64,
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
            now="2026-12-21T16:00:00+00:00",
        )
        self.assertEqual(q.status, "completed")
        self.assertTrue(q.op_update["verified"])
        self.assertEqual(q.file_update["state"], "quarantined")
        self.assertEqual(q.op_update["previousParentId"], "s24_dir")
        self.assertIsNotNone(q.event_doc)

        rev = execute_operation(
            "op_rev",
            {
                "type": "revert",
                "status": "approved",
                "driveFileId": "f1",
                "targetParentId": q.op_update["previousParentId"],
                "targetName": q.op_update["previousName"],
                "expectedSha256": "a" * 64,
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(rev.status, "completed")
        self.assertEqual(self.drive.files["f1"]["parents"], ["s24_dir"])
        self.assertEqual(rev.file_update["state"], "present")

    def test_move_and_rename(self) -> None:
        mv = execute_operation(
            "op_m",
            {
                "type": "move",
                "status": "approved",
                "driveFileId": "f1",
                "targetParentId": "archive_2026",
                "expectedSha256": "a" * 64,
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(mv.status, "completed")
        self.assertEqual(self.drive.files["f1"]["parents"], ["archive_2026"])

        rn = execute_operation(
            "op_r",
            {
                "type": "rename",
                "status": "approved",
                "driveFileId": "f1",
                "targetName": "vacation.jpg",
                "expectedSha256": "a" * 64,
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(rn.status, "completed")
        self.assertEqual(self.drive.files["f1"]["name"], "vacation.jpg")

    def test_preflight_sha256_mismatch_aborts(self) -> None:
        res = execute_operation(
            "op_bad",
            {
                "type": "move",
                "status": "approved",
                "driveFileId": "f1",
                "targetParentId": "other_dir",
                "expectedSha256": "b" * 64,
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(res.status, "failed")
        self.assertIn("SHA-256 mismatch", res.message)
        self.assertEqual(self.drive.calls, [])

    def test_postflight_sha256_corruption_marks_failed(self) -> None:
        bad_drive = FakeDriveMutator(self.drive.files, corrupt_after_move=True)
        res = execute_operation(
            "op_corrupt",
            {
                "type": "move",
                "status": "approved",
                "driveFileId": "f1",
                "targetParentId": "other_dir",
                "expectedSha256": "a" * 64,
            },
            drive=bad_drive,
            root_folder_id="root",
            dry_run=False,
        )
        self.assertEqual(res.status, "failed")
        self.assertIn("Post-flight SHA-256 mismatch", res.message)

    def test_no_initial_discovery_events_cuts_writes(self) -> None:
        cfg = ScanRootConfig(root_id="primary", drive_folder_id="root_id")
        items = [
            DriveItem(
                id="s24_id",
                name="S24",
                mime_type=GOOGLE_FOLDER_MIME,
                parents=("root_id",),
                parent_id="root_id",
                rel_path="raw/S24",
            ),
            *[
                DriveItem(
                    id=f"f{i}",
                    name=f"img_{i}.jpg",
                    mime_type="image/jpeg",
                    file_extension="jpg",
                    parents=("s24_id",),
                    parent_id="s24_id",
                    rel_path=f"raw/S24/img_{i}.jpg",
                    size_bytes=100,
                    sha256=f"{i:064x}",
                )
                for i in range(10)
            ],
        ]
        with_events = plan_full_scan(
            config=cfg,
            observed_items=items,
            existing_state=CatalogState(),
            emit_discovery_events=True,
            now="2026-12-21T16:00:00+00:00",
            run_id="r1",
        )
        no_events = plan_full_scan(
            config=cfg,
            observed_items=items,
            existing_state=CatalogState(),
            emit_discovery_events=False,
            now="2026-12-21T16:00:00+00:00",
            run_id="r2",
        )
        self.assertEqual(len(with_events.events), 10)
        self.assertEqual(len(no_events.events), 0)
        self.assertEqual(with_events.estimated_writes - no_events.estimated_writes, 10)

    def test_folder_rename_updates_folder_not_file(self) -> None:
        self.drive.files["dir_ev1"] = {
            "id": "dir_ev1",
            "name": "0827_Heidepark",
            "parents": ["yr_2011"],
            "mimeType": GOOGLE_FOLDER_MIME,
        }
        res = execute_operation(
            "op_ren_dir",
            {
                "type": "rename",
                "status": "approved",
                "targetType": "folder",
                "driveFileId": "dir_ev1",
                "fromRelPath": "library/2011/0827_Heidepark",
                "targetName": "08-27_heidepark",
                "targetRelPath": "library/2011/08-27_heidepark",
            },
            drive=self.drive,
            root_folder_id="root",
            dry_run=False,
            now="2026-12-30T00:00:00+00:00",
        )
        self.assertEqual(res.status, "completed")
        self.assertEqual(res.file_update, {})
        self.assertEqual(res.folder_update["name"], "08-27_heidepark")
        self.assertEqual(res.folder_update["relPath"], "library/2011/08-27_heidepark")
        self.assertEqual(res.event_doc["entityType"], "folder")


if __name__ == "__main__":
    unittest.main()
