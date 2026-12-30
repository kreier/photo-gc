"""Command-line interface for the photo-gc Google Drive indexer."""

from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from .config import VALID_ROOT_ROLES, ScanRootConfig
from .curation import evaluate_export_subset
from .drive_client import GoogleDriveClient
from .firestore_store import (
    FirestoreCatalogStore,
    apply_plan_to_state,
    load_local_state,
    save_local_state,
)
from .planner import CatalogState, ScanPlan, plan_counts_scan, plan_full_scan, plan_incremental_scan


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _format_bytes(num_bytes: int) -> str:
    if num_bytes <= 0:
        return "0 B"
    units = ("B", "KB", "MB", "GB", "TB")
    value = float(num_bytes)
    idx = 0
    while value >= 1024 and idx < len(units) - 1:
        value /= 1024
        idx += 1
    return f"{value:.2f} {units[idx]}" if idx >= 2 else f"{value:.0f} {units[idx]}"


def _print_summary(plan: ScanPlan, *, dry_run: bool) -> None:
    stats = plan.stats_library
    summary = plan.scan_run.summary
    mode_label = "DRY RUN (no Firestore writes)" if dry_run else "COMMITTED"
    print(f"=== photo-gc scan [{plan.scan_run.mode}] — {mode_label} ===")
    print(f"Run ID       : {plan.scan_run.run_id}")
    print(f"Status       : {plan.scan_run.status}")
    print(f"Config Hash  : {plan.scan_run.config_hash[:16]}...")
    if plan.scan_run.mode == "counts":
        print(
            "Counts       : "
            f"files={summary.get('totalFiles', 0):,} "
            f"folders={summary.get('totalFolders', 0):,} "
            f"bytes={_format_bytes(summary.get('totalBytes', 0))} "
            f"excluded={summary.get('excluded', 0)} "
            f"errors={summary.get('errors', 0)}"
        )
    else:
        print(
            "Counts       : "
            f"discovered={summary.get('discovered', 0)} "
            f"unchanged={summary.get('unchanged', 0)} "
            f"moved={summary.get('moved', 0)} "
            f"modified={summary.get('modified', 0)} "
            f"missing={summary.get('missing', 0)} "
            f"findings={summary.get('findings', 0)} "
            f"excluded={summary.get('excluded', 0)} "
            f"errors={summary.get('errors', 0)}"
        )
    if stats:
        print(f"Total Photos : {stats['totalPhotos']:,}")
        print(f"Total Files  : {stats['totalFiles']:,}")
        print(f"Total Size   : {_format_bytes(stats['totalBytes'])}")
        print(f"Folders      : {stats['totalFolders']:,}")
        print(
            f"Duplicates   : {stats['duplicateGroupCount']:,} groups "
            f"({_format_bytes(stats['duplicateExtraBytes'])} extra)"
        )
        print(f"With GPS     : {stats['hasGpsCount']:,}")
        print(f"By Extension : {stats['byExtension']}")
        print(f"By Year      : {stats['byYear']}")
        print(f"By Camera    : {stats['byCamera']}")
    print(f"Est. Writes  : {plan.estimated_writes:,} docs (free-tier allowance: 20,000/day)")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="photo-gc",
        description="Deterministic Google Drive photo indexer for photo-gc",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    scan = sub.add_parser("scan", help="Scan the shared Google Drive folder tree")
    scan.add_argument(
        "--root-id",
        default=os.environ.get("PHOTO_GC_ROOT_ID", "primary"),
        help="Stable logical root ID (default: primary)",
    )
    scan.add_argument(
        "--root-folder-id",
        default=os.environ.get("GOOGLE_DRIVE_ROOT_FOLDER_ID", ""),
        help="Google Drive root folder ID (or set GOOGLE_DRIVE_ROOT_FOLDER_ID)",
    )
    scan.add_argument(
        "--role",
        choices=VALID_ROOT_ROLES,
        default=os.environ.get("PHOTO_GC_ROOT_ROLE", "staging"),
        help="ScanRoot preservation role: 'canonical' (Curated/DS216+II), 'staging' (RAW), or 'quarantine'",
    )
    scan.add_argument(
        "--label",
        default="Google Drive Photo Library",
        help="Human-readable label for this scan root",
    )
    scan.add_argument(
        "--credentials",
        default=os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "./service-account.json"),
        help="Path to Service Account JSON key",
    )
    scan.add_argument(
        "--project-id",
        default=os.environ.get("FIREBASE_PROJECT_ID", "photo-gc"),
        help="Firebase project ID (default: photo-gc)",
    )
    scan.add_argument(
        "--mode",
        choices=("counts", "full", "incremental"),
        default="full",
        help="Scan mode: 'counts' (fast files/folders/bytes only), 'full' (EXIF/years/hashes), or 'incremental'",
    )
    scan.add_argument(
        "--incremental",
        action="store_true",
        help="Shortcut for --mode incremental (uses Drive changes.list watermark)",
    )
    scan.add_argument(
        "--write-firestore",
        action="store_true",
        help="Commit the planned delta to Firestore (default is dry-run)",
    )
    scan.add_argument(
        "--max-writes",
        type=int,
        default=18000,
        help="Safety cap on Firestore writes per run (default: 18000)",
    )
    scan.add_argument(
        "--local-state",
        type=Path,
        default=None,
        help="Optional local JSON state cache (gitignored under .photo-gc-state/)",
    )
    scan.add_argument(
        "--no-initial-discovery-events",
        action="store_true",
        help="Skip emitting per-file `file_discovered` events during bulk initial imports (cuts writes ~50%%)",
    )

    auth_cmd = sub.add_parser(
        "auth-oauth",
        help="One-time OAuth2 login for kreier.sync@gmail.com (writes gitignored token.json)",
    )
    auth_cmd.add_argument(
        "--client-secrets",
        type=Path,
        default=Path("credentials.json"),
        help="Path to Desktop OAuth client secrets JSON (default: credentials.json)",
    )
    auth_cmd.add_argument(
        "--token",
        type=Path,
        default=Path("token.json"),
        help="Output path for OAuth2 refresh token (default: token.json)",
    )

    ops_cmd = sub.add_parser(
        "apply-ops",
        help="Process approved operations/ queue safely via kreier.sync@gmail.com OAuth2 (dry-run by default)",
    )
    ops_cmd.add_argument(
        "--root-folder-id",
        default=os.environ.get("GOOGLE_DRIVE_ROOT_FOLDER_ID", ""),
        help="Google Drive root folder ID (or set GOOGLE_DRIVE_ROOT_FOLDER_ID)",
    )
    ops_cmd.add_argument(
        "--credentials",
        default=os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "./service-account.json"),
        help="Path to Service Account JSON key for Firestore access",
    )
    ops_cmd.add_argument(
        "--token",
        type=Path,
        default=Path("token.json"),
        help="Path to OAuth2 token JSON for kreier.sync@gmail.com (default: token.json)",
    )
    ops_cmd.add_argument(
        "--project-id",
        default=os.environ.get("FIREBASE_PROJECT_ID", "photo-gc"),
        help="Firebase project ID (default: photo-gc)",
    )
    ops_cmd.add_argument(
        "--limit",
        type=int,
        default=50,
        help="Maximum approved operations to process per run (default: 50)",
    )
    ops_cmd.add_argument(
        "--execute",
        action="store_true",
        help="Actually perform Drive mutations (default is --dry-run)",
    )

    proc_cmd = sub.add_parser(
        "process-scans",
        help="Process pending scanRequests/ queued from photo-gc.web.app (counts or full metadata scan)",
    )
    proc_cmd.add_argument(
        "--root-id",
        default=os.environ.get("PHOTO_GC_ROOT_ID", "primary"),
        help="Default logical root ID (default: primary)",
    )
    proc_cmd.add_argument(
        "--root-folder-id",
        default=os.environ.get("GOOGLE_DRIVE_ROOT_FOLDER_ID", ""),
        help="Google Drive root folder ID (or set GOOGLE_DRIVE_ROOT_FOLDER_ID)",
    )
    proc_cmd.add_argument(
        "--credentials",
        default=os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "./service-account.json"),
        help="Path to Service Account JSON key",
    )
    proc_cmd.add_argument(
        "--project-id",
        default=os.environ.get("FIREBASE_PROJECT_ID", "photo-gc"),
        help="Firebase project ID (default: photo-gc)",
    )
    proc_cmd.add_argument(
        "--max-writes",
        type=int,
        default=18000,
        help="Safety cap on Firestore writes per scan request (default: 18000)",
    )
    proc_cmd.add_argument(
        "--limit",
        type=int,
        default=5,
        help="Maximum pending scan requests to process per run (default: 5)",
    )
    proc_cmd.add_argument(
        "--no-initial-discovery-events",
        action="store_true",
        help="Skip per-file discovery events on full scans to conserve Firestore writes",
    )

    exp_cmd = sub.add_parser(
        "export-manifest",
        help="Evaluate ADR-0009 curated export subset (collapsing burst stacks to picks) and write JSON manifest",
    )
    exp_cmd.add_argument(
        "--profile",
        default="icloud",
        help="Export profile ID / target (e.g. icloud or google-photos; default: icloud)",
    )
    exp_cmd.add_argument(
        "--min-rating",
        type=int,
        default=3,
        help="Minimum star rating (0..5) qualifying for export (default: 3)",
    )
    exp_cmd.add_argument(
        "--include-staging",
        action="store_true",
        help="Evaluate staging files too (useful before Curated promotion completes)",
    )
    exp_cmd.add_argument(
        "--local-state",
        type=Path,
        default=None,
        help="Evaluate against a local JSON catalog state instead of live Firestore",
    )
    exp_cmd.add_argument(
        "--credentials",
        default=os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "./service-account.json"),
        help="Path to Service Account JSON key for Firestore access",
    )
    exp_cmd.add_argument(
        "--project-id",
        default=os.environ.get("FIREBASE_PROJECT_ID", "photo-gc"),
        help="Firebase project ID (default: photo-gc)",
    )
    exp_cmd.add_argument(
        "--output",
        type=Path,
        required=True,
        help="Output JSON path for the generated export manifest",
    )
    return parser


def _cmd_auth_oauth(args: argparse.Namespace) -> int:
    from .oauth_drive import run_oauth_bootstrap

    run_oauth_bootstrap(args.client_secrets, args.token)
    print(f"Saved OAuth2 token to {args.token} (gitignored — never commit this file).")
    return 0


def _cmd_apply_ops(args: argparse.Namespace) -> int:
    import firebase_admin
    from firebase_admin import credentials, firestore
    from google.cloud.firestore_v1.base_query import FieldFilter

    from .oauth_drive import OAuthDriveClient
    from .ops_worker import execute_operation

    if not args.root_folder_id:
        print("Error: --root-folder-id (or GOOGLE_DRIVE_ROOT_FOLDER_ID) is required.", file=sys.stderr)
        return 1
    if not Path(args.credentials).exists():
        print(f"Error: credentials file not found: {args.credentials}", file=sys.stderr)
        return 1

    if not firebase_admin._apps:
        cred = credentials.Certificate(args.credentials)
        firebase_admin.initialize_app(cred, options={"projectId": args.project_id})
    db = firestore.client()

    drive = OAuthDriveClient(args.token)
    snaps = list(
        db.collection("operations")
        .where(filter=FieldFilter("status", "==", "approved"))
        .order_by("createdAt")
        .limit(args.limit)
        .stream()
    )
    if not snaps:
        print("No approved operations pending.")
        return 0

    dry_run = not args.execute
    mode = "DRY RUN" if dry_run else "EXECUTE"
    print(f"=== photo-gc apply-ops [{mode}] — {len(snaps)} approved op(s) ===")

    failed = 0
    for snap in snaps:
        op = snap.to_dict() or {}
        file_id = str(op.get("driveFileId") or "").strip()
        catalog_file = None
        existing_tombstone = None
        if file_id:
            f_snap = db.collection("files").document(file_id).get()
            if f_snap.exists:
                catalog_file = f_snap.to_dict() or {}
        sha_hint = str(
            op.get("expectedSha256") or (catalog_file or {}).get("sha256") or ""
        ).strip().lower()
        if sha_hint:
            t_snap = db.collection("tombstones").document(sha_hint).get()
            if t_snap.exists:
                existing_tombstone = t_snap.to_dict() or {}

        res = execute_operation(
            snap.id,
            op,
            drive=drive,
            root_folder_id=args.root_folder_id,
            dry_run=dry_run,
            catalog_file=catalog_file,
            existing_tombstone=existing_tombstone,
        )
        print(f"[{res.status.upper()}] {res.op_id} ({res.op_type}): {res.message}")
        if res.status == "failed":
            failed += 1

        if not dry_run:
            # ADR-0008 invariant: commit deletion tombstone FIRST before finalizing purge state.
            if res.tombstone_doc:
                t_sha, t_doc = res.tombstone_doc
                db.collection("tombstones").document(t_sha).set(t_doc, merge=True)
            if res.quarantine_doc:
                q_id, q_doc = res.quarantine_doc
                db.collection("quarantineItems").document(q_id).set(q_doc, merge=True)
            if res.op_update:
                db.collection("operations").document(snap.id).set(res.op_update, merge=True)
            if res.file_update and file_id:
                db.collection("files").document(file_id).set(res.file_update, merge=True)
            if res.folder_update and file_id:
                db.collection("folders").document(file_id).set(res.folder_update, merge=True)
            if res.event_doc:
                db.collection("scanEvents").document(res.event_doc["eventId"]).set(res.event_doc)

    return 1 if failed else 0


def _execute_scan(
    *,
    mode: str,
    config: ScanRootConfig,
    drive: GoogleDriveClient,
    fs_store: FirestoreCatalogStore | None,
    existing_state: CatalogState,
    emit_discovery_events: bool,
) -> ScanPlan:
    if mode == "counts":
        items, errors = drive.list_counts_tree(config)
        status = "completed" if not errors else ("failed" if not items else "partial")
        existing_stats = (
            fs_store.load_public_stats()
            if fs_store is not None
            else existing_state.public_stats
        )
        return plan_counts_scan(
            config=config,
            observed_items=items,
            existing_stats=existing_stats,
            scan_status=status,
            errors=errors,
        )

    if mode == "incremental" and existing_state.sync_state.get("startPageToken"):
        token = str(existing_state.sync_state["startPageToken"])
        changed_items, removed_ids, new_token = drive.list_changes(token)
        return plan_incremental_scan(
            config=config,
            changed_items=changed_items,
            removed_ids=removed_ids,
            existing_state=existing_state,
            new_page_token=new_token,
        )

    start_token = drive.get_start_page_token()
    items, errors = drive.list_tree(config)
    status = "completed" if not errors else ("failed" if not items else "partial")
    return plan_full_scan(
        config=config,
        observed_items=items,
        existing_state=existing_state,
        scan_status=status,
        errors=errors,
        new_page_token=start_token,
        emit_discovery_events=emit_discovery_events,
    )


def _cmd_process_scans(args: argparse.Namespace) -> int:
    if not args.root_folder_id:
        print("Error: --root-folder-id (or GOOGLE_DRIVE_ROOT_FOLDER_ID) is required.", file=sys.stderr)
        return 1
    if not Path(args.credentials).exists():
        print(f"Error: credentials file not found: {args.credentials}", file=sys.stderr)
        return 1

    fs_store = FirestoreCatalogStore(args.credentials, project_id=args.project_id)
    pending = fs_store.list_pending_scan_requests(limit=args.limit)
    if not pending:
        print("No pending scan requests.")
        return 0

    drive = GoogleDriveClient(args.credentials)
    print(f"=== photo-gc process-scans — {len(pending)} pending request(s) ===")

    failed = 0
    for req_id, req in pending:
        mode = str(req.get("mode", "counts")).lower()
        if mode not in {"counts", "full", "incremental"}:
            err = f"Unsupported scan mode: {mode}"
            fs_store.update_scan_request(req_id, {"status": "failed", "error": err, "updatedAt": _utc_now()})
            print(f"[FAILED] {req_id}: {err}")
            failed += 1
            continue

        root_id = str(req.get("rootId") or args.root_id)
        config = ScanRootConfig(root_id=root_id, drive_folder_id=args.root_folder_id)
        fs_store.update_scan_request(req_id, {"status": "running", "startedAt": _utc_now(), "updatedAt": _utc_now()})

        try:
            # For counts mode, skip loading all files/ to conserve Firestore read quota.
            existing_state = CatalogState() if mode == "counts" else fs_store.load_state(config.root_id)
            plan = _execute_scan(
                mode=mode,
                config=config,
                drive=drive,
                fs_store=fs_store,
                existing_state=existing_state,
                emit_discovery_events=not args.no_initial_discovery_events,
            )
            written = fs_store.commit_plan(plan, max_writes=args.max_writes)
            _print_summary(plan, dry_run=False)
            ts = _utc_now()
            stats = plan.stats_library or {}
            fs_store.update_scan_request(
                req_id,
                {
                    "status": "completed" if plan.scan_run.status == "completed" else "partial",
                    "runId": plan.scan_run.run_id,
                    "writes": written,
                    "resultSummary": {
                        "totalFiles": stats.get("totalFiles", 0),
                        "totalFolders": stats.get("totalFolders", 0),
                        "totalBytes": stats.get("totalBytes", 0),
                        "years": len(stats.get("byYear") or {}),
                    },
                    "error": None,
                    "completedAt": ts,
                    "updatedAt": ts,
                },
            )
            print(f"[DONE] {req_id} ({mode}): {written:,} Firestore writes")
        except Exception as exc:
            err = str(exc)
            fs_store.update_scan_request(
                req_id,
                {"status": "failed", "error": err, "updatedAt": _utc_now()},
            )
            print(f"[FAILED] {req_id} ({mode}): {err}", file=sys.stderr)
            failed += 1

    return 1 if failed else 0


def _cmd_export_manifest(args: argparse.Namespace) -> int:
    import json

    files: dict[str, dict] = {}
    stacks: dict[str, dict] = {}
    if args.local_state is not None:
        st = load_local_state(args.local_state)
        files = st.files
    else:
        import firebase_admin
        from firebase_admin import credentials, firestore

        if not Path(args.credentials).exists():
            print(f"Error: credentials file not found: {args.credentials}", file=sys.stderr)
            return 1
        if not firebase_admin._apps:
            cred = credentials.Certificate(args.credentials)
            firebase_admin.initialize_app(cred, options={"projectId": args.project_id})
        db = firestore.client()
        files = {d.id: (d.to_dict() or {}) for d in db.collection("files").stream()}
        stacks = {d.id: (d.to_dict() or {}) for d in db.collection("stacks").stream()}

    manifest = evaluate_export_subset(
        files,
        stacks,
        profile_id=args.profile,
        target=args.profile,
        require_canonical=not args.include_staging,
        min_rating=args.min_rating,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
    s = manifest["summary"]
    print(
        f"Wrote export manifest '{args.profile}' to {args.output}: "
        f"{s['exportedPhotos']:,} exported of {s['candidatePhotos']:,} candidate photos "
        f"({s['suppressedBurstFrames']:,} burst frames suppressed, {_format_bytes(s['exportedBytes'])})."
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "auth-oauth":
        return _cmd_auth_oauth(args)
    if args.command == "apply-ops":
        return _cmd_apply_ops(args)
    if args.command == "process-scans":
        return _cmd_process_scans(args)
    if args.command == "export-manifest":
        return _cmd_export_manifest(args)
    if args.command != "scan":
        parser.error(f"Unknown command: {args.command}")
        return 2

    if not args.root_folder_id:
        print(
            "Error: --root-folder-id (or GOOGLE_DRIVE_ROOT_FOLDER_ID) is required.",
            file=sys.stderr,
        )
        return 1

    if not Path(args.credentials).exists():
        print(
            f"Error: credentials file not found: {args.credentials}",
            file=sys.stderr,
        )
        return 1

    mode = "incremental" if args.incremental else args.mode
    config = ScanRootConfig(
        root_id=args.root_id,
        drive_folder_id=args.root_folder_id,
        label=args.label,
        role=args.role,
    )
    drive = GoogleDriveClient(args.credentials)

    fs_store: FirestoreCatalogStore | None = None
    existing_state = CatalogState()
    if args.write_firestore:
        fs_store = FirestoreCatalogStore(args.credentials, project_id=args.project_id)
        if mode != "counts":
            existing_state = fs_store.load_state(config.root_id)
    elif args.local_state is not None:
        existing_state = load_local_state(args.local_state)

    plan = _execute_scan(
        mode=mode,
        config=config,
        drive=drive,
        fs_store=fs_store,
        existing_state=existing_state,
        emit_discovery_events=not args.no_initial_discovery_events,
    )

    if args.write_firestore and fs_store is not None:
        written = fs_store.commit_plan(plan, max_writes=args.max_writes)
        _print_summary(plan, dry_run=False)
        print(f"Committed    : {written:,} Firestore writes")
    else:
        _print_summary(plan, dry_run=True)

    if args.local_state is not None:
        save_local_state(args.local_state, apply_plan_to_state(existing_state, plan))
        print(f"Local State  : saved to {args.local_state}")

    return 0 if plan.scan_run.status == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
