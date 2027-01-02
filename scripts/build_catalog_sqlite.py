#!/usr/bin/env python3
"""Build `catalog.sqlite` snapshot from Firestore + optional dHash JSONL (ADR-0011).

Usage:
  PYTHONPATH=src .venv/bin/python scripts/build_catalog_sqlite.py \\
    --service-account service-account.json \\
    --out catalog.sqlite \\
    [--dhash-file dhash.jsonl] \\
    [--upload]
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.sqlite_catalog import (  # noqa: E402
    build_catalog_from_records,
    finalize_snapshot,
    find_similar_pairs,
    load_dhash_jsonl,
    open_catalog_db,
)


def stream_collection(db, name: str, fields: list[str] | None = None, page_size: int = 2000):
    from google.cloud.firestore_v1 import field_path

    col = db.collection(name)
    last_doc = None
    while True:
        q = col.order_by(field_path.FieldPath.document_id()).limit(page_size)
        if fields:
            q = q.select(fields)
        if last_doc is not None:
            q = q.start_after(last_doc)
        docs = list(q.stream())
        if not docs:
            break
        for d in docs:
            obj = d.to_dict() or {}
            obj["id"] = d.id
            yield obj
        last_doc = docs[-1]
        if len(docs) < page_size:
            break


def upload_sqlite_to_drive(local_path: Path, service_account_path: Path) -> str:
    """Overwrite existing user-owned `library/data/catalog.sqlite` on Google Drive."""
    from google.oauth2 import service_account
    from googleapiclient.discovery import build
    from googleapiclient.http import MediaFileUpload

    creds = service_account.Credentials.from_service_account_file(
        str(service_account_path),
        scopes=["https://www.googleapis.com/auth/drive"],
    )
    drive = build("drive", "v3", credentials=creds, cache_discovery=False)

    lib_res = drive.files().list(
        q="name = 'library' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        pageSize=5,
        fields="files(id,name)",
    ).execute()
    lib_files = lib_res.get("files") or []
    if not lib_files:
        raise RuntimeError("Could not find `library/` folder on Google Drive.")
    lib_id = lib_files[0]["id"]

    data_res = drive.files().list(
        q=f"'{lib_id}' in parents and name = 'data' and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
        pageSize=5,
        fields="files(id,name)",
    ).execute()
    data_files = data_res.get("files") or []
    if not data_files:
        raise RuntimeError("Could not find `library/data/` folder on Google Drive.")
    data_id = data_files[0]["id"]

    sql_res = drive.files().list(
        q=f"'{data_id}' in parents and name = 'catalog.sqlite' and trashed = false",
        pageSize=5,
        fields="files(id,name,capabilities(canEdit))",
    ).execute()
    sql_files = sql_res.get("files") or []
    if not sql_files:
        raise RuntimeError(
            "Could not find existing user-owned `library/data/catalog.sqlite`. Create an empty file first so the service account can overwrite it."
        )
    target = sql_files[0]
    media = MediaFileUpload(str(local_path), mimetype="application/octet-stream", resumable=True)
    updated = drive.files().update(
        fileId=target["id"],
        media_body=media,
        fields="id,name,size,modifiedTime",
    ).execute()
    return f"Uploaded {updated['name']} ({int(updated.get('size', 0)) / (1024*1024):.2f} MB) -> {updated['id']}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Build catalog.sqlite snapshot from Firestore (ADR-0011).")
    parser.add_argument("--service-account", default="service-account.json", help="Path to service account JSON key.")
    parser.add_argument("--out", default="catalog.sqlite", help="Output SQLite file path.")
    parser.add_argument("--dhash-file", default="", help="Optional JSONL file from functions/compute_dhash.js.")
    parser.add_argument("--upload", action="store_true", help="Overwrite library/data/catalog.sqlite on Google Drive.")
    parser.add_argument("--analyze", action="store_true", help="Run fast perceptual similarity summary after build.")
    args = parser.parse_args()

    t0 = time.time()
    import firebase_admin
    from firebase_admin import credentials, firestore

    cred = credentials.Certificate(args.service_account)
    firebase_admin.initialize_app(cred, {"projectId": "photo-gc"})
    db = firestore.client()

    out_path = Path(args.out)
    if out_path.exists():
        out_path.unlink()

    dhash_map = load_dhash_jsonl(args.dhash_file) if args.dhash_file else {}
    print(f"Loaded {len(dhash_map):,} dHash entries.")

    print("Streaming Firestore collections…")
    folders = list(stream_collection(db, "folders", ["folderId", "relPath", "rootRole"]))
    tombstones = list(stream_collection(db, "tombstones", ["sha256", "reasonCode", "reasonNote", "deletedAt"]))
    transfers = list(stream_collection(db, "transferLogs"))
    files_iter = stream_collection(
        db,
        "files",
        [
            "driveFileId", "relPath", "name", "ext", "mimeType", "sizeBytes",
            "width", "height", "takenAt", "takenAtSource", "cameraMake", "cameraModel",
            "sha256", "rootRole", "state", "hasGps", "gps", "firstSeenAt",
            "createdTime", "lastSeenAt", "modifiedTime",
        ],
    )

    conn = open_catalog_db(out_path, wal=True)
    counts = build_catalog_from_records(
        conn,
        folders=folders,
        files=files_iter,
        tombstones=tombstones,
        transfers=transfers,
        dhash_by_sha256=dhash_map,
    )
    print(f"Built SQLite catalog: {counts}")

    if args.analyze:
        ta = time.time()
        pairs = find_similar_pairs(conn, max_distance=6, max_pairs=5000)
        by_kind: dict[str, int] = {}
        for p in pairs:
            by_kind[p.kind] = by_kind.get(p.kind, 0) + 1
        print(f"Similarity analysis ({time.time() - ta:.2f}s): {len(pairs)} pairs -> {by_kind}")

    print("Finalizing snapshot (journal_mode=DELETE + VACUUM)…")
    finalize_snapshot(conn)
    conn.close()
    mb = out_path.stat().st_size / (1024 * 1024)
    print(f"Ready: {out_path} ({mb:.2f} MB) in {time.time() - t0:.1f}s")

    if args.upload:
        print(upload_sqlite_to_drive(out_path, Path(args.service_account)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
