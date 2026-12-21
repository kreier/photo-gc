import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.config import GOOGLE_FOLDER_MIME, ScanRootConfig
from photo_gc.firestore_store import apply_plan_to_state
from photo_gc.models import DriveItem, assert_public_stats_safe
from photo_gc.planner import CatalogState, plan_full_scan, plan_incremental_scan


def _folder(fid: str, name: str, parent_id: str, rel_path: str) -> DriveItem:
    return DriveItem(
        id=fid,
        name=name,
        mime_type=GOOGLE_FOLDER_MIME,
        parents=(parent_id,),
        parent_id=parent_id,
        rel_path=rel_path,
    )


def _img(
    fid: str,
    name: str,
    parent_id: str,
    rel_path: str,
    sha256: str,
    size: int = 1000,
    exif_time: str | None = "2025:05:10 10:00:00",
    gps: dict | None = None,
    ext: str = "jpg",
    mime: str = "image/jpeg",
    rev: str = "r1",
    modified: str = "2025-05-10T10:00:00Z",
    trashed: bool = False,
) -> DriveItem:
    meta: dict = {"width": 4000, "height": 3000, "cameraMake": "samsung", "cameraModel": "SM-S928B"}
    if exif_time:
        meta["time"] = exif_time
    if gps:
        meta["location"] = gps
    return DriveItem(
        id=fid,
        name=name,
        mime_type=mime,
        file_extension=ext,
        parents=(parent_id,),
        parent_id=parent_id,
        rel_path=rel_path,
        size_bytes=size,
        sha256=sha256,
        head_revision_id=rev,
        modified_time=modified,
        created_time=modified,
        image_media_metadata=meta,
        trashed=trashed,
    )


class TestPlannerScenarios(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = ScanRootConfig(
            root_id="primary",
            drive_folder_id="root_id",
            max_inline_versions=2,
        )
        self.base_folders = [
            _folder("raw_id", "raw", "root_id", "raw"),
            _folder("s24_id", "S24", "raw_id", "raw/S24"),
        ]

    def test_scenario_1_standard_photo_and_private_gps(self) -> None:
        item = _img(
            "f1",
            "img_001.jpg",
            "s24_id",
            "raw/S24/img_001.jpg",
            "1" * 64,
            size=2048,
            gps={"latitude": 13.75, "longitude": 100.50},
        )
        plan = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, item],
            existing_state=CatalogState(),
            new_page_token="tok_1",
            now="2026-12-21T12:00:00+00:00",
            run_id="run_1",
        )
        self.assertEqual(plan.stats_library["totalPhotos"], 1)
        self.assertEqual(plan.stats_library["totalFiles"], 1)
        self.assertEqual(plan.stats_library["totalBytes"], 2048)
        self.assertEqual(plan.stats_library["hasGpsCount"], 1)
        self.assertEqual(plan.stats_library["byCamera"], {"samsung SM-S928B": 1})
        # Exact GPS stored privately on file doc, never on stats/library.
        self.assertEqual(plan.file_upserts["f1"]["gps"], {"lat": 13.75, "lng": 100.50})
        self.assertNotIn("gps", plan.stats_library)
        self.assertNotIn("f1", str(plan.stats_library))
        # Lazy photo materialization: zero stub photo docs created.
        self.assertEqual(plan.photo_upserts, {})
        # Folder rollups walk up S24 -> raw -> root.
        self.assertEqual(plan.folder_upserts["s24_id"]["directFileCount"], 1)
        self.assertEqual(plan.folder_upserts["raw_id"]["directFileCount"], 0)
        self.assertEqual(plan.folder_upserts["raw_id"]["totalFileCount"], 1)
        self.assertEqual(plan.folder_upserts["root_id"]["totalBytes"], 2048)

    def test_scenario_2_exact_duplicates_stay_separate_files(self) -> None:
        a = _img("f1", "a.jpg", "s24_id", "raw/S24/a.jpg", "a" * 64, size=5000)
        b = _img("f2", "a_copy.jpg", "s24_id", "raw/S24/a_copy.jpg", "a" * 64, size=5000)
        plan = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, a, b],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_dup",
        )
        self.assertEqual(len(plan.file_upserts), 2)
        self.assertNotEqual(plan.file_upserts["f1"]["photoId"], plan.file_upserts["f2"]["photoId"])
        dup = plan.duplicate_group_upserts["a" * 64]
        self.assertEqual(dup["fileIds"], ["f1", "f2"])
        self.assertEqual(dup["extraBytes"], 5000)
        self.assertFalse(dup["hasConflict"])
        self.assertEqual(plan.stats_library["duplicateGroupCount"], 1)

    def test_scenario_3_raw_plus_jpeg_companion_proposal(self) -> None:
        raw = _img("r1", "DSC_01.DNG", "s24_id", "raw/S24/DSC_01.DNG", "2" * 64, ext="dng", mime="image/x-adobe-dng")
        jpg = _img("j1", "DSC_01.JPG", "s24_id", "raw/S24/DSC_01.JPG", "3" * 64, ext="jpg", mime="image/jpeg")
        plan = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, raw, jpg],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_raw",
        )
        self.assertEqual(len(plan.companion_proposals), 1)
        self.assertEqual(plan.companion_proposals[0]["kind"], "raw_plus_jpeg")

    def test_scenario_4_in_place_modification_and_version_overflow(self) -> None:
        state = CatalogState()
        for idx in range(1, 5):
            item = _img(
                "f1",
                "edit.jpg",
                "s24_id",
                "raw/S24/edit.jpg",
                sha256=str(idx) * 64,
                rev=f"rev_{idx}",
                modified=f"2025-05-10T10:0{idx}:00Z",
            )
            plan = plan_full_scan(
                config=self.cfg,
                observed_items=[*self.base_folders, item],
                existing_state=state,
                now=f"2026-12-21T12:0{idx}:00+00:00",
                run_id=f"run_{idx}",
            )
            if idx == 4:
                self.assertEqual(plan.file_upserts["f1"]["currentVersion"], 4)
                self.assertEqual(len(plan.file_upserts["f1"]["versions"]), 2)
                self.assertEqual(len(plan.version_overflow_upserts), 1)
                self.assertEqual(plan.version_overflow_upserts[0][1], "v0003")
            state = apply_plan_to_state(state, plan)

    def test_scenario_5_move_and_rename_preserves_drive_id(self) -> None:
        item1 = _img("f1", "temp.jpg", "s24_id", "raw/S24/temp.jpg", "5" * 64)
        plan1 = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, item1],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_1",
        )
        state = apply_plan_to_state(CatalogState(), plan1)

        moved = _img("f1", "family.jpg", "sorted_id", "library/2025/family.jpg", "5" * 64)
        plan2 = plan_full_scan(
            config=self.cfg,
            observed_items=[
                *self.base_folders,
                _folder("sorted_id", "2025", "root_id", "library/2025"),
                moved,
            ],
            existing_state=state,
            now="2026-12-21T12:05:00+00:00",
            run_id="run_2",
        )
        self.assertEqual(plan2.scan_run.summary["moved"], 1)
        self.assertEqual(plan2.file_upserts["f1"]["photoId"], "f1")
        self.assertEqual(plan2.file_upserts["f1"]["relPath"], "library/2025/family.jpg")
        self.assertEqual(plan2.events[0].event_type, "file_moved")

    def test_scenario_6_missing_and_restore_and_explicit_photo(self) -> None:
        item1 = _img("f1", "gone.jpg", "s24_id", "raw/S24/gone.jpg", "6" * 64)
        plan1 = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, item1],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_1",
        )
        state = apply_plan_to_state(CatalogState(), plan1)
        # Simulate an explicit lazy Photo record for f1.
        state.photos["f1"] = {"photoId": "f1", "status": "active"}

        plan2 = plan_full_scan(
            config=self.cfg,
            observed_items=self.base_folders,
            existing_state=state,
            now="2026-12-21T12:05:00+00:00",
            run_id="run_2",
        )
        self.assertEqual(plan2.file_upserts["f1"]["state"], "missing")
        self.assertEqual(plan2.photo_upserts["f1"]["status"], "missing")
        self.assertEqual(plan2.stats_library["missingFiles"], 1)
        self.assertEqual(plan2.stats_library["totalFiles"], 0)
        state = apply_plan_to_state(state, plan2)

        plan3 = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, item1],
            existing_state=state,
            now="2026-12-21T12:10:00+00:00",
            run_id="run_3",
        )
        self.assertEqual(plan3.scan_run.summary["restored"], 1)
        self.assertEqual(plan3.file_upserts["f1"]["state"], "present")

    def test_scenario_7_finding_promotion_preserves_provenance(self) -> None:
        cfg_no_dng = ScanRootConfig(
            root_id="primary",
            drive_folder_id="root_id",
            supported_extensions=("jpg",),
        )
        dng = _img("d1", "shot.dng", "s24_id", "raw/S24/shot.dng", "7" * 64, ext="dng", mime="image/x-adobe-dng")
        plan1 = plan_full_scan(
            config=cfg_no_dng,
            observed_items=[*self.base_folders, dng],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_1",
        )
        self.assertEqual(len(plan1.finding_upserts), 1)
        self.assertEqual(plan1.stats_library["findingsCount"], 1)
        state = apply_plan_to_state(CatalogState(), plan1)

        cfg_with_dng = ScanRootConfig(
            root_id="primary",
            drive_folder_id="root_id",
            supported_extensions=("jpg", "dng"),
        )
        plan2 = plan_full_scan(
            config=cfg_with_dng,
            observed_items=[*self.base_folders, dng],
            existing_state=state,
            now="2026-12-21T12:05:00+00:00",
            run_id="run_2",
        )
        self.assertEqual(plan2.scan_run.summary["findingsClassified"], 1)
        promoted = next(iter(plan2.finding_upserts.values()))
        self.assertEqual(promoted["state"], "classified")
        self.assertEqual(promoted["classifiedFileId"], "d1")
        self.assertEqual(plan2.stats_library["findingsCount"], 0)
        self.assertEqual(plan2.stats_library["totalFiles"], 1)

    def test_scenario_10_unavailable_or_partial_root_never_marks_missing(self) -> None:
        item1 = _img("f1", "safe.jpg", "s24_id", "raw/S24/safe.jpg", "8" * 64)
        plan1 = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, item1],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_1",
        )
        state = apply_plan_to_state(CatalogState(), plan1)

        failed = plan_full_scan(
            config=self.cfg,
            observed_items=[],
            existing_state=state,
            scan_status="failed",
            errors=[{"error": "network timeout"}],
            now="2026-12-21T12:05:00+00:00",
            run_id="run_fail",
        )
        self.assertEqual(failed.file_upserts, {})
        self.assertIsNone(failed.sync_state_update)
        self.assertEqual(failed.events[0].event_type, "root_unavailable")

        partial = plan_full_scan(
            config=self.cfg,
            observed_items=self.base_folders,
            existing_state=state,
            scan_status="partial",
            errors=[{"folderId": "s24_id", "error": "403"}],
            now="2026-12-21T12:06:00+00:00",
            run_id="run_partial",
        )
        self.assertEqual(partial.scan_run.summary["missing"], 0)
        self.assertNotIn("f1", partial.file_upserts)
        self.assertIsNone(partial.sync_state_update)

    def test_scenario_11_hash_conflict_flagged_not_merged(self) -> None:
        a = _img("f1", "a.jpg", "s24_id", "raw/S24/a.jpg", "9" * 64, exif_time="2024:01:01 10:00:00")
        b = _img("f2", "b.jpg", "s24_id", "raw/S24/b.jpg", "9" * 64, exif_time="2025:06:15 15:00:00")
        plan = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, a, b],
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_conflict",
        )
        dup = plan.duplicate_group_upserts["9" * 64]
        self.assertTrue(dup["hasConflict"])
        self.assertEqual(plan.scan_run.summary["hashConflicts"], 1)
        self.assertTrue(any(e.event_type == "hash_conflict" for e in plan.events))

    def test_incremental_sync_handles_new_trashed_and_removed(self) -> None:
        f1 = _img("f1", "keep.jpg", "s24_id", "raw/S24/keep.jpg", "1" * 64)
        f2 = _img("f2", "trash.jpg", "s24_id", "raw/S24/trash.jpg", "2" * 64)
        f3 = _img("f3", "rm.jpg", "s24_id", "raw/S24/rm.jpg", "3" * 64)
        plan1 = plan_full_scan(
            config=self.cfg,
            observed_items=[*self.base_folders, f1, f2, f3],
            existing_state=CatalogState(),
            new_page_token="tok_1",
            now="2026-12-21T12:00:00+00:00",
            run_id="run_1",
        )
        state = apply_plan_to_state(CatalogState(), plan1)

        f4 = _img("f4", "new.jpg", "s24_id", "raw/S24/new.jpg", "4" * 64)
        f2_trashed = _img("f2", "trash.jpg", "s24_id", "raw/S24/trash.jpg", "2" * 64, trashed=True)
        inc = plan_incremental_scan(
            config=self.cfg,
            changed_items=[f4, f2_trashed],
            removed_ids=["f3"],
            existing_state=state,
            new_page_token="tok_2",
            now="2026-12-21T12:15:00+00:00",
            run_id="inc_1",
        )
        self.assertEqual(inc.scan_run.summary["discovered"], 1)
        self.assertEqual(inc.scan_run.summary["missing"], 2)
        self.assertEqual(inc.stats_library["totalFiles"], 2)
        self.assertEqual(inc.sync_state_update["startPageToken"], "tok_2")

    def test_determinism_independent_of_input_order(self) -> None:
        items = [
            *self.base_folders,
            _img("f2", "z.jpg", "s24_id", "raw/S24/z.jpg", "b" * 64),
            _img("f1", "a.jpg", "s24_id", "raw/S24/a.jpg", "a" * 64),
        ]
        p1 = plan_full_scan(
            config=self.cfg,
            observed_items=items,
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_det",
        )
        p2 = plan_full_scan(
            config=self.cfg,
            observed_items=list(reversed(items)),
            existing_state=CatalogState(),
            now="2026-12-21T12:00:00+00:00",
            run_id="run_det",
        )
        self.assertEqual(
            [e.to_firestore_doc() for e in p1.events],
            [e.to_firestore_doc() for e in p2.events],
        )
        self.assertEqual(p1.stats_library, p2.stats_library)

    def test_public_stats_privacy_guardrail(self) -> None:
        with self.assertRaises(ValueError):
            assert_public_stats_safe({"totalFiles": 1, "gps": {"lat": 1, "lng": 2}})
        with self.assertRaises(ValueError):
            assert_public_stats_safe({"totalFiles": 1, "driveFileId": "secret"})


if __name__ == "__main__":
    unittest.main()
