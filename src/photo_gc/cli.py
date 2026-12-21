"""Command-line interface for the photo-gc Google Drive indexer."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from .config import ScanRootConfig
from .drive_client import GoogleDriveClient
from .firestore_store import (
    FirestoreCatalogStore,
    apply_plan_to_state,
    load_local_state,
    save_local_state,
)
from .planner import CatalogState, ScanPlan, plan_full_scan, plan_incremental_scan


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
    print(f"Est. Writes  : {plan.estimated_writes:,} docs (Spark limit: 20,000/day)")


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
        "--incremental",
        action="store_true",
        help="Use Google Drive changes.list watermark instead of a full tree walk",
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
        res = execute_operation(
            snap.id,
            op,
            drive=drive,
            root_folder_id=args.root_folder_id,
            dry_run=dry_run,
        )
        print(f"[{res.status.upper()}] {res.op_id} ({res.op_type}): {res.message}")
        if res.status == "failed":
            failed += 1

        if not dry_run:
            if res.op_update:
                db.collection("operations").document(snap.id).set(res.op_update, merge=True)
            if res.file_update and op.get("driveFileId"):
                db.collection("files").document(str(op["driveFileId"])).set(res.file_update, merge=True)
            if res.event_doc:
                db.collection("scanEvents").document(res.event_doc["eventId"]).set(res.event_doc)

    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "auth-oauth":
        return _cmd_auth_oauth(args)
    if args.command == "apply-ops":
        return _cmd_apply_ops(args)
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

    config = ScanRootConfig(
        root_id=args.root_id,
        drive_folder_id=args.root_folder_id,
    )
    drive = GoogleDriveClient(args.credentials)

    fs_store: FirestoreCatalogStore | None = None
    existing_state = CatalogState()
    if args.write_firestore:
        fs_store = FirestoreCatalogStore(args.credentials, project_id=args.project_id)
        existing_state = fs_store.load_state(config.root_id)
    elif args.local_state is not None:
        existing_state = load_local_state(args.local_state)

    if args.incremental and existing_state.sync_state.get("startPageToken"):
        token = str(existing_state.sync_state["startPageToken"])
        changed_items, removed_ids, new_token = drive.list_changes(token)
        plan = plan_incremental_scan(
            config=config,
            changed_items=changed_items,
            removed_ids=removed_ids,
            existing_state=existing_state,
            new_page_token=new_token,
        )
    else:
        start_token = drive.get_start_page_token()
        items, errors = drive.list_tree(config)
        status = "completed" if not errors else ("failed" if not items else "partial")
        plan = plan_full_scan(
            config=config,
            observed_items=items,
            existing_state=existing_state,
            scan_status=status,
            errors=errors,
            new_page_token=start_token,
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
