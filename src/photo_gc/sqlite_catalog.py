"""SQLite catalog snapshot builder, similarity clustering & change-log replay (ADR-0011).

Uses only Python standard-library ``sqlite3`` for core DB operations so it runs
identically in CI, Docker/NAS, and local workstations without native binary deps.
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = "1.0"

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL DEFAULT 'library',
    gdrive_id TEXT
);

-- 1. Logical unique image (collapses identical bytes or pixels)
CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY,
    content_key BLOB UNIQUE NOT NULL,
    pixel_sha256 BLOB,
    dhash INTEGER,
    dhash_b0 INTEGER,
    dhash_b1 INTEGER,
    dhash_b2 INTEGER,
    dhash_b3 INTEGER,
    aspect_ratio INTEGER,
    canonical_file_id INTEGER,
    status TEXT NOT NULL DEFAULT 'active'
);

-- 2. Physical file occurrences + tombstoned history
CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY,
    image_id INTEGER NOT NULL,
    folder_id INTEGER NOT NULL,
    filename TEXT NOT NULL,
    ext TEXT,
    mime_type TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    taken_at TEXT,
    taken_at_source TEXT,
    camera TEXT,
    mtime INTEGER,
    file_sha256 BLOB,
    gdrive_id TEXT,
    has_gps INTEGER NOT NULL DEFAULT 0,
    lat REAL,
    lng REAL,
    exif_count INTEGER NOT NULL DEFAULT 0,
    exif_hash BLOB,
    role TEXT NOT NULL DEFAULT 'library',
    status TEXT NOT NULL DEFAULT 'active',
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    FOREIGN KEY (image_id) REFERENCES images(id),
    FOREIGN KEY (folder_id) REFERENCES folders(id),
    UNIQUE(folder_id, filename)
);

-- 3. Permanent audit trail (survives file purging)
CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY,
    image_id INTEGER NOT NULL,
    file_id INTEGER,
    action TEXT NOT NULL,
    reason TEXT,
    decided_at TEXT NOT NULL,
    note TEXT,
    FOREIGN KEY (image_id) REFERENCES images(id),
    FOREIGN KEY (file_id) REFERENCES files(id)
);

-- 4. Transfer & import audit logs mirrored from Firestore transferLogs/
CREATE TABLE IF NOT EXISTS transfers (
    transfer_id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    event_rel_path TEXT,
    event_folder_id TEXT,
    source TEXT,
    date_key TEXT,
    used_template TEXT,
    requested_count INTEGER NOT NULL DEFAULT 0,
    moved_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    started_at TEXT,
    updated_at TEXT,
    payload_json TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_folders_gdrive_id
    ON folders(gdrive_id) WHERE gdrive_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_files_gdrive_id
    ON files(gdrive_id) WHERE gdrive_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_files_image_id ON files(image_id);
CREATE INDEX IF NOT EXISTS idx_files_file_sha ON files(file_sha256);
CREATE INDEX IF NOT EXISTS idx_files_taken_at ON files(taken_at);
CREATE INDEX IF NOT EXISTS idx_files_role_status ON files(role, status);
CREATE INDEX IF NOT EXISTS idx_decisions_image_id ON decisions(image_id);
CREATE INDEX IF NOT EXISTS idx_images_dhash_b0 ON images(dhash_b0) WHERE dhash_b0 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_images_dhash_b1 ON images(dhash_b1) WHERE dhash_b1 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_images_dhash_b2 ON images(dhash_b2) WHERE dhash_b2 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_images_dhash_b3 ON images(dhash_b3) WHERE dhash_b3 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transfers_status ON transfers(status);
"""


def sha256_hex_to_blob(hex_str: str | None) -> bytes | None:
    if not hex_str or not isinstance(hex_str, str):
        return None
    cleaned = hex_str.strip().lower()
    if len(cleaned) != 64:
        return None
    try:
        return bytes.fromhex(cleaned)
    except ValueError:
        return None


def dhash_hex_to_signed_and_bands(dhash_hex: str | None) -> tuple[int, int, int, int, int] | None:
    """Convert a 16-hex-char (64-bit) dHash into signed int64 + four 16-bit bands."""
    if not dhash_hex or not isinstance(dhash_hex, str):
        return None
    cleaned = dhash_hex.strip().lower()
    if len(cleaned) != 16:
        return None
    try:
        u = int(cleaned, 16)
    except ValueError:
        return None
    signed = u - (1 << 64) if u >= (1 << 63) else u
    b0 = (u >> 48) & 0xFFFF
    b1 = (u >> 32) & 0xFFFF
    b2 = (u >> 16) & 0xFFFF
    b3 = u & 0xFFFF
    return signed, b0, b1, b2, b3


def signed_to_unsigned64(val: int) -> int:
    return val & 0xFFFFFFFFFFFFFFFF


def dhash_hamming_distance(a: int, b: int) -> int:
    return (signed_to_unsigned64(a) ^ signed_to_unsigned64(b)).bit_count()


def normalize_role(rel_path: str, root_role: str | None = None) -> str:
    low = (rel_path or "").strip().lstrip("/").lower()
    if low == "library" or low.startswith("library/"):
        return "library"
    if low == "raw" or low.startswith("raw/"):
        return "raw"
    if low == "_quarantine" or low.startswith("_quarantine/"):
        return "quarantine"
    rr = (root_role or "").strip().lower()
    if rr == "canonical":
        return "library"
    if rr == "quarantine":
        return "quarantine"
    return "raw"


def normalize_status(state: str | None) -> str:
    st = (state or "present").strip().lower()
    if st in ("purged", "deleted", "trashed"):
        return "purged"
    if st == "quarantined":
        return "quarantined"
    return "active"


def canonical_copy_score(row: dict[str, Any]) -> tuple[int, int, int, int, int, int]:
    """ADR-0011 canonical copy ranking (higher tuple wins).

    1. active status over quarantined/purged
    2. has_gps = 1 beats 0
    3. Higher exif_count
    4. Larger pixel resolution (width * height)
    5. Larger size_bytes
    6. role = 'library' beats 'raw' only as tie-breaker
    """
    status_rank = 1 if row.get("status", "active") == "active" else 0
    gps_rank = 1 if row.get("has_gps") else 0
    exif_count = int(row.get("exif_count") or 0)
    pixels = int(row.get("width") or 0) * int(row.get("height") or 0)
    size_bytes = int(row.get("size_bytes") or 0)
    role_rank = 1 if row.get("role") == "library" else 0
    return (status_rank, gps_rank, exif_count, pixels, size_bytes, role_rank)


def open_catalog_db(path: str | Path, *, wal: bool = True) -> sqlite3.Connection:
    db_path = Path(path)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    if wal:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
    conn.executescript(SCHEMA_SQL)
    return conn


def finalize_snapshot(conn: sqlite3.Connection) -> None:
    """Convert WAL to single-file DELETE journal and VACUUM for safe Drive/NAS sync."""
    conn.commit()
    conn.execute("PRAGMA optimize;")
    conn.execute("PRAGMA journal_mode = DELETE;")
    conn.execute("VACUUM;")
    conn.commit()


def _estimate_exif_count(doc: dict[str, Any]) -> int:
    count = 0
    if doc.get("takenAtSource") == "exif" and doc.get("takenAt"):
        count += 1
    if doc.get("hasGps") or (doc.get("gps") and doc["gps"].get("lat") is not None):
        count += 1
    if doc.get("cameraMake"):
        count += 1
    if doc.get("cameraModel"):
        count += 1
    if doc.get("width") and doc.get("height"):
        count += 1
    if doc.get("iso") or doc.get("aperture") or doc.get("focalLength"):
        count += 1
    return count


def build_catalog_from_records(
    conn: sqlite3.Connection,
    *,
    folders: Iterable[dict[str, Any]] = (),
    files: Iterable[dict[str, Any]] = (),
    tombstones: Iterable[dict[str, Any]] = (),
    transfers: Iterable[dict[str, Any]] = (),
    dhash_by_sha256: dict[str, str] | None = None,
    built_at: str | None = None,
) -> dict[str, int]:
    """Populate a fresh SQLite catalog snapshot from normalized catalog records."""
    now = built_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    dhash_map = {k.lower(): v for k, v in (dhash_by_sha256 or {}).items()}

    folder_id_by_path: dict[str, int] = {}
    folder_count = 0
    for f in folders:
        rel_path = str(f.get("relPath") or f.get("path") or "").strip().strip("/")
        if not rel_path:
            continue
        role = normalize_role(rel_path, f.get("rootRole"))
        gid = f.get("folderId") or f.get("id") or f.get("gdrive_id")
        cur = conn.execute(
            "INSERT OR IGNORE INTO folders (path, role, gdrive_id) VALUES (?, ?, ?)",
            (rel_path, role, str(gid) if gid else None),
        )
        if cur.rowcount:
            folder_count += 1
            folder_id_by_path[rel_path] = int(cur.lastrowid)
        else:
            row = conn.execute("SELECT id FROM folders WHERE path = ?", (rel_path,)).fetchone()
            if row:
                folder_id_by_path[rel_path] = int(row[0])

    def ensure_folder(rel_dir: str, role: str) -> int:
        if rel_dir in folder_id_by_path:
            return folder_id_by_path[rel_dir]
        cur = conn.execute(
            "INSERT OR IGNORE INTO folders (path, role, gdrive_id) VALUES (?, ?, NULL)",
            (rel_dir, role),
        )
        if cur.rowcount:
            fid = int(cur.lastrowid)
        else:
            fid = int(conn.execute("SELECT id FROM folders WHERE path = ?", (rel_dir,)).fetchone()[0])
        folder_id_by_path[rel_dir] = fid
        return fid

    image_id_by_key: dict[bytes, int] = {}
    candidates_by_image: dict[int, list[dict[str, Any]]] = defaultdict(list)
    file_count = 0
    dhash_attached = 0

    for doc in files:
        rel_path = str(doc.get("relPath") or doc.get("name") or "").strip().lstrip("/")
        if not rel_path:
            continue
        if "/" in rel_path:
            rel_dir, filename = rel_path.rsplit("/", 1)
        else:
            rel_dir, filename = "", rel_path

        role = normalize_role(rel_path, doc.get("rootRole"))
        status = normalize_status(doc.get("state"))
        folder_id = ensure_folder(rel_dir or "(root)", role)

        sha_hex = str(doc.get("sha256") or "").strip().lower()
        sha_blob = sha256_hex_to_blob(sha_hex)
        gid = str(doc.get("driveFileId") or doc.get("id") or "") or None
        content_key = sha_blob if sha_blob else f"id:{gid or rel_path}".encode("utf-8")

        width = int(doc["width"]) if doc.get("width") else None
        height = int(doc["height"]) if doc.get("height") else None
        aspect_ratio = round((width / height) * 1000) if (width and height and height > 0) else None

        img_id = image_id_by_key.get(content_key)
        if img_id is None:
            dh_parsed = dhash_hex_to_signed_and_bands(dhash_map.get(sha_hex)) if sha_hex else None
            if dh_parsed:
                d_val, b0, b1, b2, b3 = dh_parsed
                dhash_attached += 1
            else:
                d_val = b0 = b1 = b2 = b3 = None
            cur = conn.execute(
                """
                INSERT INTO images (content_key, pixel_sha256, dhash, dhash_b0, dhash_b1, dhash_b2, dhash_b3, aspect_ratio, status)
                VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'active')
                """,
                (content_key, d_val, b0, b1, b2, b3, aspect_ratio),
            )
            img_id = int(cur.lastrowid)
            image_id_by_key[content_key] = img_id

        gps = doc.get("gps") if isinstance(doc.get("gps"), dict) else {}
        lat = float(gps["lat"]) if gps.get("lat") is not None else None
        lng = float(gps["lng"]) if gps.get("lng") is not None else None
        has_gps = 1 if (doc.get("hasGps") or (lat is not None and lng is not None)) else 0
        exif_count = int(doc.get("exifCount") if doc.get("exifCount") is not None else _estimate_exif_count(doc))
        camera = " ".join(x for x in [str(doc.get("cameraMake") or "").strip(), str(doc.get("cameraModel") or "").strip()] if x) or None
        size_bytes = max(0, int(doc.get("sizeBytes") or 0))
        first_seen = str(doc.get("firstSeenAt") or doc.get("createdTime") or now)
        last_seen = str(doc.get("lastSeenAt") or doc.get("modifiedTime") or first_seen)

        cur = conn.execute(
            """
            INSERT OR REPLACE INTO files (
                image_id, folder_id, filename, ext, mime_type, size_bytes,
                width, height, taken_at, taken_at_source, camera, mtime,
                file_sha256, gdrive_id, has_gps, lat, lng, exif_count,
                exif_hash, role, status, first_seen, last_seen
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
            """,
            (
                img_id,
                folder_id,
                filename,
                str(doc.get("ext") or "").lower() or None,
                str(doc.get("mimeType") or "") or None,
                size_bytes,
                width,
                height,
                str(doc.get("takenAt") or "") or None,
                str(doc.get("takenAtSource") or "") or None,
                camera,
                int(doc["mtime"]) if doc.get("mtime") is not None else None,
                sha_blob,
                gid,
                has_gps,
                lat,
                lng,
                exif_count,
                role,
                status,
                first_seen,
                last_seen,
            ),
        )
        file_row_id = int(cur.lastrowid)
        file_count += 1
        candidates_by_image[img_id].append(
            {
                "id": file_row_id,
                "status": status,
                "has_gps": has_gps,
                "exif_count": exif_count,
                "width": width or 0,
                "height": height or 0,
                "size_bytes": size_bytes,
                "role": role,
            }
        )

    # Pick canonical winning file per logical image
    for img_id, cands in candidates_by_image.items():
        winner = max(cands, key=canonical_copy_score)
        conn.execute(
            "UPDATE images SET canonical_file_id = ? WHERE id = ?",
            (winner["id"], img_id),
        )

    # Import tombstones into permanent decisions audit trail
    decision_count = 0
    for tb in tombstones:
        sha_hex = str(tb.get("sha256") or tb.get("id") or "").strip().lower()
        sha_blob = sha256_hex_to_blob(sha_hex)
        if not sha_blob:
            continue
        img_id = image_id_by_key.get(sha_blob)
        if img_id is None:
            cur = conn.execute(
                "INSERT INTO images (content_key, status) VALUES (?, 'rejected')",
                (sha_blob,),
            )
            img_id = int(cur.lastrowid)
            image_id_by_key[sha_blob] = img_id
        else:
            conn.execute("UPDATE images SET status = 'rejected' WHERE id = ?", (img_id,))
        conn.execute(
            """
            INSERT INTO decisions (image_id, file_id, action, reason, decided_at, note)
            VALUES (?, NULL, 'purge', ?, ?, ?)
            """,
            (
                img_id,
                str(tb.get("reasonCode") or "deleted"),
                str(tb.get("deletedAt") or now),
                str(tb.get("reasonNote") or "") or None,
            ),
        )
        decision_count += 1

    # Import transfer logs
    transfer_count = 0
    for tr in transfers:
        tid = str(tr.get("transferId") or tr.get("id") or "").strip()
        if not tid:
            continue
        conn.execute(
            """
            INSERT OR REPLACE INTO transfers (
                transfer_id, type, status, event_rel_path, event_folder_id,
                source, date_key, used_template, requested_count,
                moved_count, failed_count, started_at, updated_at, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tid,
                str(tr.get("type") or "template_import"),
                str(tr.get("status") or "unknown"),
                str(tr.get("eventRelPath") or "") or None,
                str(tr.get("eventFolderId") or "") or None,
                str(tr.get("source") or "") or None,
                str(tr.get("dateKey") or "") or None,
                str(tr.get("usedTemplateName") or "") or None,
                int(tr.get("requestedCount") or 0),
                int(tr.get("movedCount") or 0),
                int(tr.get("failedCount") or 0),
                str(tr.get("startedAt") or "") or None,
                str(tr.get("updatedAt") or now),
                json.dumps(tr, ensure_ascii=False),
            ),
        )
        transfer_count += 1

    meta_items = {
        "schema_version": SCHEMA_VERSION,
        "built_at": now,
        "folder_count": str(len(folder_id_by_path)),
        "image_count": str(len(image_id_by_key)),
        "file_count": str(file_count),
        "dhash_count": str(dhash_attached),
        "decision_count": str(decision_count),
        "transfer_count": str(transfer_count),
    }
    conn.executemany(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
        meta_items.items(),
    )
    conn.commit()
    return {
        "folders": len(folder_id_by_path),
        "images": len(image_id_by_key),
        "files": file_count,
        "dhash": dhash_attached,
        "decisions": decision_count,
        "transfers": transfer_count,
    }


def apply_change_events(conn: sqlite3.Connection, events: Iterable[dict[str, Any]]) -> int:
    """Replay append-only ``changes.jsonl`` events onto a catalog snapshot."""
    applied = 0
    for ev in events:
        action = str(ev.get("action") or "").strip().lower()
        gid = ev.get("gdrive_id")
        now = str(ev.get("decided_at") or ev.get("occurred_at") or datetime.now(timezone.utc).isoformat())
        if action in ("quarantine", "purge", "keep", "reject_image"):
            row = None
            if gid:
                row = conn.execute(
                    "SELECT id, image_id FROM files WHERE gdrive_id = ?",
                    (str(gid),),
                ).fetchone()
            if not row:
                continue
            file_id, image_id = int(row["id"]), int(row["image_id"])
            if action == "quarantine":
                conn.execute("UPDATE files SET status = 'quarantined', role = 'quarantine', last_seen = ? WHERE id = ?", (now, file_id))
            elif action == "purge":
                conn.execute("UPDATE files SET status = 'purged', last_seen = ? WHERE id = ?", (now, file_id))
            elif action == "reject_image":
                conn.execute("UPDATE images SET status = 'rejected' WHERE id = ?", (image_id,))
            conn.execute(
                "INSERT INTO decisions (image_id, file_id, action, reason, decided_at, note) VALUES (?, ?, ?, ?, ?, ?)",
                (image_id, file_id, action, ev.get("reason"), now, ev.get("note")),
            )
            applied += 1
        elif action == "promote" and gid:
            target_dir = str(ev.get("target_dir") or "").strip().strip("/")
            if not target_dir:
                continue
            cur = conn.execute(
                "INSERT OR IGNORE INTO folders (path, role) VALUES (?, 'library')",
                (target_dir,),
            )
            folder_id = int(cur.lastrowid) if cur.rowcount else int(
                conn.execute("SELECT id FROM folders WHERE path = ?", (target_dir,)).fetchone()[0]
            )
            conn.execute(
                "UPDATE files SET folder_id = ?, role = 'library', status = 'active', last_seen = ? WHERE gdrive_id = ?",
                (folder_id, now, str(gid)),
            )
            applied += 1
    conn.commit()
    return applied


@dataclass
class SimilarityPair:
    image_a: int
    image_b: int
    distance: int
    kind: str  # 'social_media_downscaled' | 'reencoded_same_res' | 'near_duplicate'
    keep_file_id: int | None
    other_file_id: int | None


def find_similar_pairs(
    conn: sqlite3.Connection,
    *,
    max_distance: int = 6,
    max_pairs: int = 2000,
) -> list[SimilarityPair]:
    """Sub-quadratic perceptual similarity search using 4x16-bit dHash band buckets."""
    rows = conn.execute(
        """
        SELECT i.id, i.dhash, i.dhash_b0, i.dhash_b1, i.dhash_b2, i.dhash_b3, i.aspect_ratio,
               i.canonical_file_id,
               f.width, f.height, f.size_bytes, f.has_gps, f.exif_count, f.role, f.status
        FROM images i
        LEFT JOIN files f ON f.id = i.canonical_file_id
        WHERE i.dhash IS NOT NULL
        """
    ).fetchall()

    buckets: list[dict[int, list[int]]] = [defaultdict(list) for _ in range(4)]
    for idx, r in enumerate(rows):
        for bi, col in enumerate(("dhash_b0", "dhash_b1", "dhash_b2", "dhash_b3")):
            val = r[col]
            if val is not None:
                buckets[bi][int(val)].append(idx)

    seen_pairs: set[tuple[int, int]] = set()
    found: list[SimilarityPair] = []

    for bi in range(4):
        for members in buckets[bi].values():
            if len(members) < 2 or len(members) > 500:
                continue
            for x in range(len(members)):
                i_idx = members[x]
                ra = rows[i_idx]
                for y in range(x + 1, len(members)):
                    j_idx = members[y]
                    pair_key = (i_idx, j_idx) if i_idx < j_idx else (j_idx, i_idx)
                    if pair_key in seen_pairs:
                        continue
                    rb = rows[j_idx]
                    # Quick aspect-ratio gate (±8%) rejects wildly different crops
                    aa, ab = ra["aspect_ratio"], rb["aspect_ratio"]
                    if aa and ab and abs(aa - ab) > 80:
                        continue
                    dist = dhash_hamming_distance(int(ra["dhash"]), int(rb["dhash"]))
                    if dist > max_distance:
                        continue
                    seen_pairs.add(pair_key)

                    score_a = canonical_copy_score(dict(ra))
                    score_b = canonical_copy_score(dict(rb))
                    winner, loser = (ra, rb) if score_a >= score_b else (rb, ra)
                    px_w = int(winner["width"] or 0) * int(winner["height"] or 0)
                    px_l = int(loser["width"] or 0) * int(loser["height"] or 0)
                    sz_w = int(winner["size_bytes"] or 0)
                    sz_l = int(loser["size_bytes"] or 0)

                    if (px_w > 0 and px_l > 0 and px_l <= px_w * 0.65) or (
                        sz_w > 0 and sz_l > 0 and sz_l <= sz_w * 0.45 and not loser["has_gps"]
                    ):
                        kind = "social_media_downscaled"
                    elif px_w > 0 and px_l > 0 and abs(px_w - px_l) <= px_w * 0.05:
                        kind = "reencoded_same_res"
                    else:
                        kind = "near_duplicate"

                    found.append(
                        SimilarityPair(
                            image_a=int(ra["id"]),
                            image_b=int(rb["id"]),
                            distance=dist,
                            kind=kind,
                            keep_file_id=int(winner["canonical_file_id"]) if winner["canonical_file_id"] else None,
                            other_file_id=int(loser["canonical_file_id"]) if loser["canonical_file_id"] else None,
                        )
                    )
                    if len(found) >= max_pairs:
                        return found

    return found


def load_dhash_jsonl(path: str | Path) -> dict[str, str]:
    out: dict[str, str] = {}
    p = Path(path)
    if not p.exists():
        return out
    with p.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            sha = str(obj.get("sha256") or "").strip().lower()
            dh = str(obj.get("dhashHex") or obj.get("dhash") or "").strip().lower()
            if len(sha) == 64 and len(dh) == 16:
                out[sha] = dh
    return out
