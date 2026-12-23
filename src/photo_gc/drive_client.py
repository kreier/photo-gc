"""Google Drive API v3 client (read-only service account adapter).

Uses Drive server-computed `sha256Checksum`, `imageMediaMetadata`, and
`videoMediaMetadata` directly from `files.list` without downloading file bytes.
"""

from __future__ import annotations

from collections import deque
from typing import Any, Protocol

from .config import GOOGLE_FOLDER_MIME, ScanRootConfig
from .models import DriveItem

DRIVE_READONLY_SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]

COUNTS_FILE_FIELDS = "id,name,parents,mimeType,size,trashed"

FILE_FIELDS = (
    "id,name,parents,mimeType,fileExtension,size,sha256Checksum,md5Checksum,"
    "headRevisionId,createdTime,modifiedTime,trashed,"
    "imageMediaMetadata(width,height,rotation,time,cameraMake,cameraModel,"
    "location(latitude,longitude,altitude)),"
    "videoMediaMetadata(width,height,durationMillis)"
)


class DriveClient(Protocol):
    """Minimal protocol for Drive listing and incremental change polling."""

    def list_tree(self, config: ScanRootConfig) -> tuple[list[DriveItem], list[dict[str, Any]]]:
        ...

    def get_start_page_token(self) -> str:
        ...

    def list_changes(
        self, start_page_token: str
    ) -> tuple[list[DriveItem], list[str], str]:
        ...


class GoogleDriveClient:
    """Google Drive API v3 implementation using a Service Account JSON key."""

    def __init__(self, credentials_path: str) -> None:
        try:
            from google.oauth2 import service_account
            from googleapiclient.discovery import build
        except ImportError as exc:
            raise RuntimeError(
                "Missing Google Drive dependencies. Install with: pip install -r requirements.txt"
            ) from exc

        creds = service_account.Credentials.from_service_account_file(
            credentials_path,
            scopes=DRIVE_READONLY_SCOPES,
        )
        self._service = build("drive", "v3", credentials=creds, cache_discovery=False)

    def _list_children(self, folder_id: str, *, fields: str = FILE_FIELDS) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        page_token: str | None = None
        query = f"'{folder_id}' in parents and trashed = false"

        while True:
            resp = (
                self._service.files()
                .list(
                    q=query,
                    pageSize=1000,
                    fields=f"nextPageToken,files({fields})",
                    supportsAllDrives=True,
                    includeItemsFromAllDrives=True,
                    pageToken=page_token,
                )
                .execute()
            )
            results.extend(resp.get("files") or [])
            page_token = resp.get("nextPageToken")
            if not page_token:
                break
        return results

    def list_tree(
        self, config: ScanRootConfig, *, fields: str = FILE_FIELDS
    ) -> tuple[list[DriveItem], list[dict[str, Any]]]:
        """Recursively list the configured root folder in deterministic order."""
        items: list[DriveItem] = []
        errors: list[dict[str, Any]] = []
        queue: deque[tuple[str, str]] = deque([(config.drive_folder_id, "")])
        visited_folders: set[str] = {config.drive_folder_id}

        while queue:
            folder_id, prefix = queue.popleft()
            try:
                children = self._list_children(folder_id, fields=fields)
            except Exception as exc:  # pragma: no cover - requires live Drive API
                errors.append({"folderId": folder_id, "relPath": prefix, "error": str(exc)})
                continue

            # Sort deterministically before enqueuing subfolders.
            children.sort(key=lambda raw: (str(raw.get("name", "")).lower(), str(raw.get("id", ""))))
            for raw in children:
                name = str(raw.get("name", ""))
                rel_path = f"{prefix}/{name}" if prefix else name
                item = DriveItem.from_api(raw, rel_path=rel_path, parent_id=folder_id)
                items.append(item)

                if item.mime_type == GOOGLE_FOLDER_MIME and config.recursive:
                    if item.id not in visited_folders:
                        visited_folders.add(item.id)
                        queue.append((item.id, rel_path))

        return items, errors

    def list_counts_tree(
        self, config: ScanRootConfig
    ) -> tuple[list[DriveItem], list[dict[str, Any]]]:
        """Fast recursive listing fetching only minimal fields for file/folder counts."""
        return self.list_tree(config, fields=COUNTS_FILE_FIELDS)

    def get_start_page_token(self) -> str:
        resp = (
            self._service.changes()
            .getStartPageToken(supportsAllDrives=True)
            .execute()
        )
        return str(resp["startPageToken"])

    def list_changes(
        self, start_page_token: str
    ) -> tuple[list[DriveItem], list[str], str]:
        """Return (changed_items, removed_ids, new_start_page_token)."""
        changed: list[DriveItem] = []
        removed_ids: list[str] = []
        token = start_page_token

        while True:
            resp = (
                self._service.changes()
                .list(
                    pageToken=token,
                    pageSize=1000,
                    fields=f"nextPageToken,newStartPageToken,changes(fileId,removed,file({FILE_FIELDS}))",
                    supportsAllDrives=True,
                    includeItemsFromAllDrives=True,
                )
                .execute()
            )
            for change in resp.get("changes") or []:
                fid = str(change.get("fileId", ""))
                if change.get("removed"):
                    if fid:
                        removed_ids.append(fid)
                    continue
                raw_file = change.get("file")
                if raw_file:
                    changed.append(DriveItem.from_api(raw_file))

            if resp.get("nextPageToken"):
                token = str(resp["nextPageToken"])
            else:
                new_token = str(resp.get("newStartPageToken", token))
                return changed, removed_ids, new_token
