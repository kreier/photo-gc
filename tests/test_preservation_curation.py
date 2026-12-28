"""Synthetic unit tests for ADR-0008 (Multi-Zone Roots, Tombstones, Two-Stage _to_purge)
and ADR-0009 (Burst Stacks, Best-File Representation & Selective Cloud Export)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.classifier import is_excluded
from photo_gc.cli import main as cli_main
from photo_gc.config import DEFAULT_EXCLUDE_PATTERNS, ScanRootConfig
from photo_gc.curation import (
    detect_burst_proposals,
    evaluate_export_subset,
    select_best_delivery_file,
)
from photo_gc.firestore_store import save_local_state
from photo_gc.models import DriveItem
from photo_gc.ops_worker import execute_operation, swap_duplicate_operation
from photo_gc.planner import CatalogState, plan_full_scan


class FakeDriveMutator:
    def __init__(self, files: dict[str, dict[str, Any]]) -> None:
        self.files = {k: dict(v) for k, v in files.items()}
        self.folders: dict[tuple[str, str], str] = {}
        self.calls: list[str] = []

    def get_file_meta(self, file_id: str) -> dict[str, Any]:
        return dict(self.files[file_id])

    def move_file(
        self, file_id: str, new_parent_id: str, remove_parent_ids: list[str]
    ) -> dict[str, Any]:
        self.calls.append(f"move:{file_id}->{new_parent_id}")
        f = self.files[file_id]
        parents = [p for p in f.get("parents", []) if p not in remove_parent_ids]
        if new_parent_id not in parents:
            parents.append(new_parent_id)
        f["parents"] = parents
        return dict(f)

    def rename_file(self, file_id: str, new_name: str) -> dict[str, Any]:
        self.calls.append(f"rename:{file_id}->{new_name}")
        self.files[file_id]["name"] = new_name
        return dict(f := self.files[file_id])

    def ensure_folder(self, parent_id: str, name: str) -> str:
        key = (parent_id, name)
        if key not in self.folders:
            self.folders[key] = f"{parent_id}_{name}"
        return self.folders[key]


class TestAdr0008PreservationAndTombstones(unittest.TestCase):
    def test_scan_root_role_does_not_alter_config_hash_and_excludes_synology(self) -> None:
        staging = ScanRootConfig(root_id="primary", drive_folder_id="folder_1", role="staging")
        canonical = ScanRootConfig(root_id="primary", drive_folder_id="folder_1", role="canonical")
        self.assertEqual(staging.config_hash, canonical.config_hash)
        self.assertEqual(canonical.to_firestore_doc()["role"], "canonical")

        with self.assertRaises(ValueError):
            ScanRootConfig(root_id="bad", drive_folder_id="folder_1", role="invalid")

        self.assertTrue(is_excluded("2024/@eaDir/IMG_1.jpg/SYNOPHOTO_THUMB_M.jpg", "SYNOPHOTO_THUMB_M.jpg", DEFAULT_EXCLUDE_PATTERNS))
        self.assertTrue(is_excluded("#recycle/IMG_1.jpg", "IMG_1.jpg", DEFAULT_EXCLUDE_PATTERNS))
        self.assertTrue(is_excluded("_exports/icloud/IMG_1.jpg", "IMG_1.jpg", DEFAULT_EXCLUDE_PATTERNS))

    def test_promote_creates_refined_curated_folders_and_sets_canonical_role(self) -> None:
        drive = FakeDriveMutator(
            {
                "f1": {
                    "id": "f1",
                    "name": "IMG_0001.JPG",
                    "parents": ["raw_ds216"],
                    "sha256Checksum": "a" * 64,
                }
            }
        )
        res = execute_operation(
            "op_prom_1",
            {
                "type": "promote",
                "status": "approved",
                "driveFileId": "f1",
                "expectedSha256": "a" * 64,
                "targetRootId": "curated",
                "targetRootFolderId": "curated_root",
                "targetRelDir": "2024/2024-07 Vacation",
            },
            drive=drive,
            root_folder_id="raw_root",
            dry_run=False,
            now="2026-12-27T18:00:00+00:00",
        )
        self.assertEqual(res.status, "completed")
        self.assertEqual(res.file_update["scanRootId"], "curated")
        self.assertEqual(res.file_update["rootRole"], "canonical")
        self.assertEqual(res.file_update["relPath"], "2024/2024-07 Vacation/IMG_0001.JPG")
        self.assertEqual(drive.files["f1"]["parents"], ["curated_root_2024_2024-07 Vacation"])

    def test_two_stage_quarantine_then_to_purge_records_tombstone_and_keeps_thumb(self) -> None:
        sha = "b" * 64
        drive = FakeDriveMutator(
            {
                "f_dup": {
                    "id": "f_dup",
                    "name": "dup.jpg",
                    "parents": ["raw_dir"],
                    "sha256Checksum": sha,
                    "size": "4096",
                }
            }
        )

        # Direct purge on a non-quarantined present file MUST be refused!
        refused = execute_operation(
            "op_bad_purge",
            {
                "type": "purge_quarantined",
                "status": "approved",
                "driveFileId": "f_dup",
                "reasonCode": "exact_duplicate",
            },
            drive=drive,
            root_folder_id="root",
            dry_run=False,
            catalog_file={"state": "present", "sha256": sha},
        )
        self.assertEqual(refused.status, "failed")
        self.assertIn("must be in state 'quarantined'", refused.message)
        self.assertEqual(drive.calls, [])

        # Stage 1: Quarantine
        q_res = execute_operation(
            "op_q1",
            {
                "type": "quarantine",
                "status": "approved",
                "driveFileId": "f_dup",
                "fromRootId": "primary",
                "fromRelPath": "raw/ds216/2019/dup.jpg",
                "fromName": "dup.jpg",
                "keptDriveFileId": "f_kept",
                "keptRelPath": "2019/2019-05/dup.jpg",
                "expectedSha256": sha,
            },
            drive=drive,
            root_folder_id="root",
            dry_run=False,
            now="2026-12-27T18:05:00+00:00",
            catalog_file={
                "driveFileId": "f_dup",
                "photoId": "p_1",
                "scanRootId": "primary",
                "rootRole": "staging",
                "relPath": "raw/ds216/2019/dup.jpg",
                "name": "dup.jpg",
                "mimeType": "image/jpeg",
                "ext": "jpg",
                "sizeBytes": 4096,
                "sha256": sha,
                "thumbPath": f"thumbs/{sha}.webp",
                "state": "present",
            },
        )
        self.assertEqual(q_res.status, "completed")
        self.assertEqual(q_res.file_update["state"], "quarantined")
        self.assertIsNotNone(q_res.quarantine_doc)
        q_id, q_payload = q_res.quarantine_doc
        self.assertEqual(q_id, "q_op_q1")
        self.assertEqual(q_payload["originalRelPath"], "raw/ds216/2019/dup.jpg")

        # Stage 2: Approved purge_quarantined -> moves to _quarantine/_to_purge/2026-12-27 + records tombstone
        p_res = execute_operation(
            "op_p1",
            {
                "type": "purge_quarantined",
                "status": "approved",
                "driveFileId": "f_dup",
                "quarantineItemId": q_id,
                "originalRelPath": "raw/ds216/2019/dup.jpg",
                "originalName": "dup.jpg",
                "expectedSha256": sha,
                "reasonCode": "exact_duplicate",
                "reasonNote": "Duplicate of curated 2019/2019-05/dup.jpg",
                "approvedBy": "matthias.kreier@gmail.com",
            },
            drive=drive,
            root_folder_id="root",
            dry_run=False,
            now="2026-12-27T18:10:00+00:00",
            catalog_file={
                "driveFileId": "f_dup",
                "photoId": "p_1",
                "scanRootId": "primary",
                "rootRole": "staging",
                "state": "quarantined",
                "sha256": sha,
                "sizeBytes": 4096,
                "mimeType": "image/jpeg",
                "ext": "jpg",
                "thumbPath": f"thumbs/{sha}.webp",
            },
        )
        self.assertEqual(p_res.status, "completed")
        self.assertEqual(p_res.file_update["state"], "purged")
        self.assertEqual(p_res.file_update["relPath"], "_quarantine/_to_purge/2026-12-27/dup.jpg")
        self.assertEqual(drive.files["f_dup"]["parents"], ["root__quarantine__to_purge_2026-12-27"])

        self.assertIsNotNone(p_res.tombstone_doc)
        t_sha, t_doc = p_res.tombstone_doc
        self.assertEqual(t_sha, sha)
        self.assertEqual(t_doc["reasonCode"], "exact_duplicate")
        self.assertEqual(t_doc["thumbPath"], f"thumbs/{sha}.webp")  # Decision #3: keep thumb!
        self.assertEqual(t_doc["origins"][0]["relPath"], "raw/ds216/2019/dup.jpg")

    def test_swap_duplicate_operation(self) -> None:
        op = {
            "type": "quarantine",
            "status": "pending",
            "driveFileId": "f_cand",
            "fromParentId": "p_raw",
            "fromRelPath": "raw/a.jpg",
            "fromName": "a.jpg",
            "keptDriveFileId": "f_kept",
            "keptParentId": "p_cur",
            "keptRelPath": "2024/a.jpg",
            "keptName": "a.jpg",
        }
        swapped = swap_duplicate_operation(op, now="2026-12-27T18:00:00+00:00")
        self.assertEqual(swapped["driveFileId"], "f_kept")
        self.assertEqual(swapped["fromRelPath"], "2024/a.jpg")
        self.assertEqual(swapped["keptDriveFileId"], "f_cand")
        self.assertEqual(swapped["keptRelPath"], "raw/a.jpg")

    def test_scanner_reappearance_guard_and_canonical_scoped_public_stats(self) -> None:
        tomb_sha = "c" * 64
        existing = CatalogState(
            files={
                "cur_1": {
                    "driveFileId": "cur_1",
                    "photoId": "cur_1",
                    "scanRootId": "curated",
                    "rootRole": "canonical",
                    "parentId": "cur_dir",
                    "relPath": "2025/hero.jpg",
                    "name": "hero.jpg",
                    "mimeType": "image/jpeg",
                    "ext": "jpg",
                    "sizeBytes": 5000,
                    "state": "present",
                    "sha256": "1" * 64,
                    "year": 2025,
                    "hasGps": True,
                }
            },
            tombstones={
                tomb_sha: {
                    "sha256": tomb_sha,
                    "reasonCode": "quality_reject",
                    "deletedAt": "2026-12-25T10:00:00+00:00",
                    "origins": [{"relPath": "raw/old_blurry.jpg"}],
                }
            },
        )
        raw_cfg = ScanRootConfig(root_id="primary", drive_folder_id="raw_root", role="staging")
        observed = [
            DriveItem(
                id="reappear_1",
                name="IMG_REIMPORT.JPG",
                mime_type="image/jpeg",
                file_extension="jpg",
                parents=("raw_root",),
                parent_id="raw_root",
                rel_path="SD_CARD/IMG_REIMPORT.JPG",
                size_bytes=2048,
                sha256=tomb_sha,
            )
        ]
        plan = plan_full_scan(
            config=raw_cfg,
            observed_items=observed,
            existing_state=existing,
            now="2026-12-27T18:15:00+00:00",
            run_id="run_reappear",
        )
        upserted = plan.file_upserts["reappear_1"]
        self.assertTrue(upserted["previouslyDeleted"])
        self.assertEqual(upserted["tombstoneMatch"]["reasonCode"], "quality_reject")
        self.assertEqual(upserted["tombstoneMatch"]["originalRelPath"], "raw/old_blurry.jpg")
        self.assertTrue(any(e.event_type == "previously_deleted_reappearance" for e in plan.events))

        # Primary stats reflect the 1 canonical file (no double-counting with staging!),
        # while reporting stagingFiles=1, canonicalFiles=1, tombstoneCount=1.
        self.assertEqual(plan.stats_library["totalFiles"], 1)
        self.assertEqual(plan.stats_library["canonicalFiles"], 1)
        self.assertEqual(plan.stats_library["stagingFiles"], 1)
        self.assertEqual(plan.stats_library["tombstoneCount"], 1)


class TestAdr0009BurstStacksAndExportSubset(unittest.TestCase):
    def test_8_shot_burst_keeps_all_8_in_archive_and_exports_only_best_1(self) -> None:
        files: dict[str, dict[str, Any]] = {}
        # 8 rapid burst frames taken 0.5s apart on Canon R6; frame #3 is marked Pick!
        for i in range(1, 9):
            fid = f"burst_{i}"
            files[fid] = {
                "driveFileId": fid,
                "photoId": fid,
                "scanRootId": "curated",
                "rootRole": "canonical",
                "relPath": f"2026/2026-08/IMG_000{i}.JPG",
                "name": f"IMG_000{i}.JPG",
                "ext": "jpg",
                "mimeType": "image/jpeg",
                "sizeBytes": 3_000_000 + i * 10_000,
                "state": "present",
                "sha256": f"{i:064x}",
                "cameraModel": "Canon EOS R6",
                "takenAt": f"2026-08-10T14:00:0{i // 2}Z",
                "rating": 4,  # Even though all 8 have 4 stars, burst collapse exports ONLY the Pick!
                "pickStatus": "pick" if i == 3 else "neutral",
            }

        # Step 1: Detect burst proposal automatically
        proposals = detect_burst_proposals(files, window_seconds=3.0, min_size=3)
        self.assertEqual(len(proposals), 1)
        prop = proposals[0]
        self.assertEqual(len(prop["memberPhotoIds"]), 8)
        self.assertEqual(prop["recommendedPrimaryPhotoId"], "burst_3")

        # Dismissing a dedupeKey suppresses future proposals
        suppressed = detect_burst_proposals(
            files,
            window_seconds=3.0,
            min_size=3,
            dismissed_dedupe_keys={prop["dedupeKey"]},
        )
        self.assertEqual(len(suppressed), 0)

        # Step 2: Materialize stack onto the 8 burst files + add a RAW+JPEG companion pair
        for i in range(1, 9):
            fid = f"burst_{i}"
            files[fid]["stackId"] = "stack_01"
            files[fid]["isStackPrimary"] = i == 3

        # Logical photo `portrait_1` has both a 45 MB .CR3 RAW and an 8 MB .JPG companion
        files["p1_raw"] = {
            "driveFileId": "p1_raw",
            "photoId": "portrait_1",
            "rootRole": "canonical",
            "relPath": "2026/2026-08/DSC_99.CR3",
            "name": "DSC_99.CR3",
            "ext": "cr3",
            "mimeType": "image/x-canon-cr3",
            "sizeBytes": 45_000_000,
            "state": "present",
            "sha256": "d" * 64,
            "rating": 5,
            "pickStatus": "neutral",
        }
        files["p1_jpg"] = {
            "driveFileId": "p1_jpg",
            "photoId": "portrait_1",
            "rootRole": "canonical",
            "relPath": "2026/2026-08/DSC_99.JPG",
            "name": "DSC_99.JPG",
            "ext": "jpg",
            "mimeType": "image/jpeg",
            "sizeBytes": 8_000_000,
            "state": "present",
            "sha256": "e" * 64,
            "rating": 5,
            "pickStatus": "neutral",
        }

        best_rep = select_best_delivery_file([files["p1_raw"], files["p1_jpg"]])
        self.assertIsNotNone(best_rep)
        self.assertEqual(best_rep["driveFileId"], "p1_jpg")

        # Step 3: Evaluate export subset -> 9 candidate logical photos, 7 burst frames suppressed, 2 exported!
        manifest = evaluate_export_subset(files, profile_id="icloud", target="icloud", min_rating=3)
        self.assertEqual(manifest["summary"]["candidatePhotos"], 9)
        self.assertEqual(manifest["summary"]["suppressedBurstFrames"], 7)
        self.assertEqual(manifest["summary"]["exportedPhotos"], 2)
        exported_file_ids = {it["selectedDriveFileId"] for it in manifest["items"]}
        self.assertEqual(exported_file_ids, {"burst_3", "p1_jpg"})

        # Step 4: Test CLI `export-manifest` subcommand against local state
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "state.json"
            out_path = Path(tmp) / "icloud-manifest.json"
            save_local_state(state_path, CatalogState(files=files))
            rc = cli_main(
                [
                    "export-manifest",
                    "--profile",
                    "icloud",
                    "--local-state",
                    str(state_path),
                    "--output",
                    str(out_path),
                ]
            )
            self.assertEqual(rc, 0)
            written = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(written["summary"]["exportedPhotos"], 2)


if __name__ == "__main__":
    unittest.main()
