import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.config import GOOGLE_FOLDER_MIME, ScanRootConfig
from photo_gc.firestore_store import (
    InMemoryCatalogStore,
    QuotaExceededError,
    apply_plan_to_state,
    build_write_ops,
    chunk_ops,
    load_local_state,
    save_local_state,
)
from photo_gc.models import DriveItem
from photo_gc.planner import CatalogState, plan_full_scan


class TestFirestoreGuard(unittest.TestCase):
    def _make_plan(self, count: int):
        cfg = ScanRootConfig(root_id="primary", drive_folder_id="root_id")
        items = [
            DriveItem(
                id="s24_id",
                name="S24",
                mime_type=GOOGLE_FOLDER_MIME,
                parents=("root_id",),
                parent_id="root_id",
                rel_path="raw/S24",
            )
        ]
        for i in range(count):
            items.append(
                DriveItem(
                    id=f"f{i}",
                    name=f"img_{i:04d}.jpg",
                    mime_type="image/jpeg",
                    file_extension="jpg",
                    parents=("s24_id",),
                    parent_id="s24_id",
                    rel_path=f"raw/S24/img_{i:04d}.jpg",
                    size_bytes=1024,
                    sha256=f"{i:064x}",
                )
            )
        return plan_full_scan(
            config=cfg,
            observed_items=items,
            existing_state=CatalogState(),
            new_page_token="tok_1",
            now="2026-12-21T12:00:00+00:00",
            run_id="run_guard",
        )

    def test_chunks_batches_within_firestore_limit(self) -> None:
        plan = self._make_plan(300)
        ops = build_write_ops(plan)
        batches = chunk_ops(ops, batch_size=250)
        self.assertTrue(all(len(b) <= 250 for b in batches))
        self.assertEqual(sum(len(b) for b in batches), len(ops))

    def test_max_writes_guardrail_blocks_oversized_commit(self) -> None:
        plan = self._make_plan(10)
        store = InMemoryCatalogStore()
        with self.assertRaises(QuotaExceededError):
            store.commit_plan(plan, max_writes=5)
        self.assertEqual(store.collections, {})

    def test_in_memory_commit_and_reload(self) -> None:
        plan = self._make_plan(3)
        store = InMemoryCatalogStore()
        written = store.commit_plan(plan, max_writes=100)
        self.assertEqual(written, plan.estimated_writes)
        self.assertEqual(store.collections["stats"]["library"]["totalFiles"], 3)
        reloaded = store.load_state("primary")
        self.assertEqual(len(reloaded.files), 3)
        self.assertEqual(reloaded.sync_state["startPageToken"], "tok_1")

    def test_local_state_round_trip(self) -> None:
        plan = self._make_plan(2)
        state = apply_plan_to_state(CatalogState(), plan)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            save_local_state(path, state)
            loaded = load_local_state(path)
            self.assertEqual(sorted(loaded.files.keys()), ["f0", "f1"])
            self.assertEqual(loaded.sync_state["startPageToken"], "tok_1")


if __name__ == "__main__":
    unittest.main()
