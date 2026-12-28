"""Catalog storage adapters (local JSON state, in-memory, and Firestore Admin SDK)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .models import assert_public_stats_safe
from .planner import CatalogState, ScanPlan

MAX_FIRESTORE_BATCH_OPS = 450


class QuotaExceededError(RuntimeError):
    """Raised when a planned commit exceeds the configured `--max-writes` guardrail."""


def save_local_state(path: Path, state: CatalogState) -> None:
    """Persist catalog state to a local JSON file (for offline runs/testing)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "files": state.files,
        "photos": state.photos,
        "findings": state.findings,
        "folders": state.folders,
        "duplicateGroups": state.duplicate_groups,
        "tombstones": state.tombstones,
        "syncState": state.sync_state,
        "publicStats": state.public_stats,
    }
    path.write_text(json.dumps(payload, indent=2, sort_keys=True), encoding="utf-8")


def load_local_state(path: Path) -> CatalogState:
    """Load catalog state from a local JSON file if it exists."""
    if not path.exists():
        return CatalogState()
    raw = json.loads(path.read_text(encoding="utf-8"))
    return CatalogState(
        files=dict(raw.get("files") or {}),
        photos=dict(raw.get("photos") or {}),
        findings=dict(raw.get("findings") or {}),
        folders=dict(raw.get("folders") or {}),
        duplicate_groups=dict(raw.get("duplicateGroups") or {}),
        tombstones=dict(raw.get("tombstones") or {}),
        sync_state=dict(raw.get("syncState") or {}),
        public_stats=dict(raw.get("publicStats") or {}),
    )


def apply_plan_to_state(state: CatalogState, plan: ScanPlan) -> CatalogState:
    """Apply a ScanPlan to an in-memory CatalogState (returns updated copy)."""
    next_state = CatalogState(
        files={**state.files, **plan.file_upserts},
        photos={**state.photos, **plan.photo_upserts},
        findings={**state.findings, **plan.finding_upserts},
        folders={**state.folders, **plan.folder_upserts},
        duplicate_groups={**state.duplicate_groups, **plan.duplicate_group_upserts},
        tombstones=dict(state.tombstones),
        sync_state=dict(plan.sync_state_update or state.sync_state),
        public_stats=dict(plan.stats_library or state.public_stats),
    )
    for sha in plan.duplicate_group_deletes:
        next_state.duplicate_groups.pop(sha, None)
    return next_state


def build_write_ops(plan: ScanPlan) -> list[tuple[str, str, dict[str, Any] | None]]:
    """Flatten a ScanPlan into `(collection_path, doc_id, data_or_None_for_delete)`.

    Useful for dry-run auditing, batch splitting, and unit tests.
    """
    ops: list[tuple[str, str, dict[str, Any] | None]] = []

    ops.append(("scanRoots", plan.scan_run.root_id, plan.scan_root_doc))
    ops.append(("scanRuns", plan.scan_run.run_id, plan.scan_run.to_firestore_doc()))

    for fid, doc in sorted(plan.file_upserts.items()):
        ops.append(("files", fid, doc))
    for fid, ver_id, doc in plan.version_overflow_upserts:
        ops.append((f"files/{fid}/versions", ver_id, doc))
    for pid, doc in sorted(plan.photo_upserts.items()):
        ops.append(("photos", pid, doc))
    for finding_id, doc in sorted(plan.finding_upserts.items()):
        ops.append(("findings", finding_id, doc))
    for folder_id, doc in sorted(plan.folder_upserts.items()):
        ops.append(("folders", folder_id, doc))
    for sha, doc in sorted(plan.duplicate_group_upserts.items()):
        ops.append(("duplicateGroups", sha, doc))
    for sha in sorted(plan.duplicate_group_deletes):
        ops.append(("duplicateGroups", sha, None))
    for ev in plan.events:
        ops.append(("scanEvents", ev.event_id, ev.to_firestore_doc()))

    if plan.stats_library:
        assert_public_stats_safe(plan.stats_library)
        ops.append(("stats", "library", plan.stats_library))

    if plan.sync_state_update:
        ops.append(("syncState", plan.scan_run.root_id, plan.sync_state_update))

    return ops


def chunk_ops(
    ops: list[tuple[str, str, dict[str, Any] | None]],
    batch_size: int = MAX_FIRESTORE_BATCH_OPS,
) -> list[list[tuple[str, str, dict[str, Any] | None]]]:
    """Split write operations into Firestore-safe batch chunks (<= 500)."""
    if batch_size < 1 or batch_size > 500:
        raise ValueError("batch_size must be between 1 and 500")
    return [ops[i : i + batch_size] for i in range(0, len(ops), batch_size)]


class InMemoryCatalogStore:
    """Test double mirroring FirestoreCatalogStore guardrails."""

    def __init__(self) -> None:
        self.collections: dict[str, dict[str, dict[str, Any]]] = {}
        self.commit_batches: list[int] = []

    def load_state(self, root_id: str) -> CatalogState:
        files = {
            k: dict(v)
            for k, v in self.collections.get("files", {}).items()
            if v.get("scanRootId") == root_id
        }
        findings = {
            k: dict(v)
            for k, v in self.collections.get("findings", {}).items()
            if v.get("scanRootId") == root_id
        }
        return CatalogState(
            files=files,
            photos={k: dict(v) for k, v in self.collections.get("photos", {}).items()},
            findings=findings,
            folders={k: dict(v) for k, v in self.collections.get("folders", {}).items()},
            duplicate_groups={
                k: dict(v) for k, v in self.collections.get("duplicateGroups", {}).items()
            },
            tombstones={
                k: dict(v) for k, v in self.collections.get("tombstones", {}).items()
            },
            sync_state=dict(self.collections.get("syncState", {}).get(root_id) or {}),
            public_stats=dict(self.collections.get("stats", {}).get("library") or {}),
        )

    def commit_plan(
        self,
        plan: ScanPlan,
        *,
        max_writes: int = 18000,
        batch_size: int = MAX_FIRESTORE_BATCH_OPS,
    ) -> int:
        ops = build_write_ops(plan)
        if len(ops) > max_writes:
            raise QuotaExceededError(
                f"Planned {len(ops)} writes exceeds --max-writes limit ({max_writes})."
            )
        batches = chunk_ops(ops, batch_size=batch_size)
        for batch in batches:
            self.commit_batches.append(len(batch))
            for col, doc_id, data in batch:
                bucket = self.collections.setdefault(col, {})
                if data is None:
                    bucket.pop(doc_id, None)
                else:
                    bucket[doc_id] = dict(data)
        return len(ops)


class FirestoreCatalogStore:
    """Firebase Admin SDK Firestore writer with free-tier quota guardrails (Blaze plan)."""

    def __init__(self, credentials_path: str, project_id: str | None = None) -> None:
        try:
            import firebase_admin
            from firebase_admin import credentials, firestore
        except ImportError as exc:
            raise RuntimeError(
                "Missing Firebase Admin SDK. Install with: pip install -r requirements.txt"
            ) from exc

        if not firebase_admin._apps:
            cred = credentials.Certificate(credentials_path)
            options = {"projectId": project_id} if project_id else None
            firebase_admin.initialize_app(cred, options=options)

        self._db = firestore.client()

    def load_state(self, root_id: str) -> CatalogState:
        """Load current root catalog state from Firestore."""
        from google.cloud.firestore_v1.base_query import FieldFilter

        files = {
            doc.id: doc.to_dict()
            for doc in self._db.collection("files")
            .where(filter=FieldFilter("scanRootId", "==", root_id))
            .stream()
        }
        findings = {
            doc.id: doc.to_dict()
            for doc in self._db.collection("findings")
            .where(filter=FieldFilter("scanRootId", "==", root_id))
            .stream()
        }
        photos = {
            doc.id: doc.to_dict() for doc in self._db.collection("photos").stream()
        }
        folders = {
            doc.id: doc.to_dict() for doc in self._db.collection("folders").stream()
        }
        dup_groups = {
            doc.id: doc.to_dict()
            for doc in self._db.collection("duplicateGroups").stream()
        }
        tombstones = {
            doc.id: doc.to_dict()
            for doc in self._db.collection("tombstones").stream()
        }
        sync_snap = self._db.collection("syncState").document(root_id).get()
        sync_state = sync_snap.to_dict() if sync_snap.exists else {}
        public_stats = self.load_public_stats()
        return CatalogState(
            files=files,
            photos=photos,
            findings=findings,
            folders=folders,
            duplicate_groups=dup_groups,
            tombstones=tombstones,
            sync_state=sync_state or {},
            public_stats=public_stats,
        )

    def load_public_stats(self) -> dict[str, Any]:
        """Load current public `stats/library` document (1 Firestore read)."""
        snap = self._db.collection("stats").document("library").get()
        return dict(snap.to_dict() or {}) if snap.exists else {}

    def list_pending_scan_requests(self, *, limit: int = 10) -> list[tuple[str, dict[str, Any]]]:
        """Return pending scan requests ordered oldest-first."""
        from google.cloud.firestore_v1.base_query import FieldFilter

        snaps = (
            self._db.collection("scanRequests")
            .where(filter=FieldFilter("status", "==", "pending"))
            .order_by("requestedAt")
            .limit(limit)
            .stream()
        )
        return [(s.id, dict(s.to_dict() or {})) for s in snaps]

    def update_scan_request(self, request_id: str, updates: dict[str, Any]) -> None:
        self._db.collection("scanRequests").document(request_id).set(updates, merge=True)

    def commit_plan(
        self,
        plan: ScanPlan,
        *,
        max_writes: int = 18000,
        batch_size: int = MAX_FIRESTORE_BATCH_OPS,
    ) -> int:
        """Commit a ScanPlan in safe Firestore write batches."""
        ops = build_write_ops(plan)
        if len(ops) > max_writes:
            raise QuotaExceededError(
                f"Planned {len(ops)} writes exceeds --max-writes limit ({max_writes})."
            )
        for batch_ops in chunk_ops(ops, batch_size=batch_size):
            batch = self._db.batch()
            for col_path, doc_id, data in batch_ops:
                ref = self._db.document(f"{col_path}/{doc_id}")
                if data is None:
                    batch.delete(ref)
                else:
                    batch.set(ref, data)
            batch.commit()
        return len(ops)
