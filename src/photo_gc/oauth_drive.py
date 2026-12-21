"""OAuth2 Google Drive client for write/move operations (Phase 4, kreier.sync@gmail.com).

Service accounts cannot own/create files in personal My Drive folders (ADR-0002).
This module authenticates via OAuth2 user credentials stored outside Git
(`credentials.json` + `token.json`).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol

DRIVE_WRITE_SCOPES = ["https://www.googleapis.com/auth/drive"]
VERIFY_FIELDS = "id,name,parents,mimeType,sha256Checksum,size,trashed"


class DriveMutator(Protocol):
    """Minimal write protocol used by `ops_worker` (easy to mock in unit tests)."""

    def get_file_meta(self, file_id: str) -> dict[str, Any]:
        ...

    def move_file(self, file_id: str, new_parent_id: str, remove_parent_ids: list[str]) -> dict[str, Any]:
        ...

    def rename_file(self, file_id: str, new_name: str) -> dict[str, Any]:
        ...

    def ensure_folder(self, parent_id: str, name: str) -> str:
        ...


def run_oauth_bootstrap(client_secrets_path: Path, token_path: Path) -> None:
    """Interactive one-time OAuth2 consent flow for `kreier.sync@gmail.com`."""
    try:
        from google_auth_oauthlib.flow import InstalledAppFlow
    except ImportError as exc:
        raise RuntimeError(
            "Missing google-auth-oauthlib. Install with: pip install google-auth-oauthlib"
        ) from exc

    if not client_secrets_path.exists():
        raise FileNotFoundError(
            f"OAuth client secrets not found: {client_secrets_path}. "
            "Download a Desktop App OAuth client JSON from Google Cloud Console."
        )

    flow = InstalledAppFlow.from_client_secrets_file(
        str(client_secrets_path),
        scopes=DRIVE_WRITE_SCOPES,
    )
    creds = flow.run_local_server(port=0)
    token_path.write_text(creds.to_json(), encoding="utf-8")


class OAuthDriveClient:
    """Google Drive API v3 write-capable client authenticated as `kreier.sync@gmail.com`."""

    def __init__(self, token_path: str | Path) -> None:
        try:
            from google.auth.transport.requests import Request
            from google.oauth2.credentials import Credentials
            from googleapiclient.discovery import build
        except ImportError as exc:
            raise RuntimeError(
                "Missing Google Drive dependencies. Install with: pip install -r requirements.txt"
            ) from exc

        path = Path(token_path)
        if not path.exists():
            raise FileNotFoundError(
                f"OAuth token not found: {path}. Run `photo-gc auth-oauth` first."
            )

        creds = Credentials.from_authorized_user_file(str(path), scopes=DRIVE_WRITE_SCOPES)
        if creds.expired and creds.refresh_token:
            creds.refresh(Request())
            path.write_text(creds.to_json(), encoding="utf-8")

        self._service = build("drive", "v3", credentials=creds, cache_discovery=False)

    def get_file_meta(self, file_id: str) -> dict[str, Any]:
        return (
            self._service.files()
            .get(fileId=file_id, fields=VERIFY_FIELDS, supportsAllDrives=True)
            .execute()
        )

    def move_file(
        self, file_id: str, new_parent_id: str, remove_parent_ids: list[str]
    ) -> dict[str, Any]:
        return (
            self._service.files()
            .update(
                fileId=file_id,
                addParents=new_parent_id,
                removeParents=",".join(remove_parent_ids),
                fields=VERIFY_FIELDS,
                supportsAllDrives=True,
            )
            .execute()
        )

    def rename_file(self, file_id: str, new_name: str) -> dict[str, Any]:
        return (
            self._service.files()
            .update(
                fileId=file_id,
                body={"name": new_name},
                fields=VERIFY_FIELDS,
                supportsAllDrives=True,
            )
            .execute()
        )

    def ensure_folder(self, parent_id: str, name: str) -> str:
        safe_name = name.replace("'", "\\'")
        query = (
            f"'{parent_id}' in parents and name = '{safe_name}' "
            "and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
        )
        resp = (
            self._service.files()
            .list(
                q=query,
                pageSize=5,
                fields="files(id,name)",
                supportsAllDrives=True,
                includeItemsFromAllDrives=True,
            )
            .execute()
        )
        files = resp.get("files") or []
        if files:
            return str(files[0]["id"])

        created = (
            self._service.files()
            .create(
                body={
                    "name": name,
                    "mimeType": "application/vnd.google-apps.folder",
                    "parents": [parent_id],
                },
                fields="id",
                supportsAllDrives=True,
            )
            .execute()
        )
        return str(created["id"])
