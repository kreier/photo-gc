import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.classifier import (
    classify_drive_item,
    detect_companion_proposals,
    extract_gps,
    extract_technical_metadata,
    parse_exif_datetime,
)
from photo_gc.config import ScanRootConfig
from photo_gc.models import DriveItem


class TestClassifier(unittest.TestCase):
    def setUp(self) -> None:
        self.cfg = ScanRootConfig(root_id="primary", drive_folder_id="root_1")

    def test_classifies_s24_media_types_as_files(self) -> None:
        samples = [
            ("20250101_120000.jpg", "image/jpeg", "jpg"),
            ("20250101_120001.HEIC", "image/heif", "HEIC"),
            ("20250101_120002.dng", "image/x-adobe-dng", "dng"),
            ("20250101_120003.mp4", "video/mp4", "mp4"),
            ("Screenshot_2025.png", "image/png", "png"),
        ]
        for idx, (name, mime, ext) in enumerate(samples):
            item = DriveItem(
                id=f"f{idx}",
                name=name,
                mime_type=mime,
                file_extension=ext,
                sha256="a" * 64,
                rel_path=f"raw/S24/{name}",
                parent_id="s24_dir",
            )
            res = classify_drive_item(item, self.cfg)
            self.assertEqual(res.kind, "file", msg=name)

    def test_missing_sha256_becomes_finding(self) -> None:
        item = DriveItem(
            id="f_nohash",
            name="broken.jpg",
            mime_type="image/jpeg",
            file_extension="jpg",
            sha256=None,
            rel_path="raw/S24/broken.jpg",
        )
        res = classify_drive_item(item, self.cfg)
        self.assertEqual(res.kind, "finding")
        self.assertEqual(res.reason, "missing_checksum")

    def test_google_native_and_unsupported_become_findings(self) -> None:
        doc = DriveItem(
            id="g1",
            name="notes",
            mime_type="application/vnd.google-apps.document",
            rel_path="raw/notes",
        )
        self.assertEqual(classify_drive_item(doc, self.cfg).reason, "google_native")

        sidecar = DriveItem(
            id="x1",
            name="photo.xmp",
            mime_type="application/octet-stream",
            file_extension="xmp",
            sha256="b" * 64,
            rel_path="raw/S24/photo.xmp",
        )
        self.assertEqual(classify_drive_item(sidecar, self.cfg).reason, "unsupported_format")

    def test_excludes_system_and_internal_paths(self) -> None:
        ds = DriveItem(
            id="ds1",
            name=".DS_Store",
            mime_type="application/octet-stream",
            rel_path="raw/S24/.DS_Store",
        )
        self.assertEqual(classify_drive_item(ds, self.cfg).kind, "excluded")

        internal = DriveItem(
            id="i1",
            name="catalog.sqlite",
            mime_type="application/octet-stream",
            rel_path="_photo-gc/catalog.sqlite",
        )
        self.assertEqual(classify_drive_item(internal, self.cfg).kind, "excluded")

    def test_exif_datetime_and_exact_gps_extraction(self) -> None:
        self.assertEqual(parse_exif_datetime("2025:07:14 19:42:08"), "2025-07-14T19:42:08")
        item = DriveItem(
            id="img1",
            name="IMG_001.jpg",
            mime_type="image/jpeg",
            file_extension="jpg",
            sha256="c" * 64,
            created_time="2025-07-15T00:00:00Z",
            image_media_metadata={
                "width": 4000,
                "height": 3000,
                "rotation": 0,
                "time": "2025:07:14 19:42:08",
                "cameraMake": "samsung",
                "cameraModel": "SM-S928B",
                "location": {"latitude": 13.756331, "longitude": 100.501762, "altitude": 12.4},
            },
        )
        self.assertEqual(
            extract_gps(item),
            {"lat": 13.756331, "lng": 100.501762, "alt": 12.4},
        )
        meta = extract_technical_metadata(item, "jpg")
        self.assertEqual(meta["takenAt"], "2025-07-14T19:42:08")
        self.assertEqual(meta["takenAtSource"], "exif")
        self.assertEqual(meta["year"], 2025)
        self.assertTrue(meta["hasGps"])
        self.assertEqual(meta["gps"]["lat"], 13.756331)

    def test_detects_raw_plus_jpeg_and_motion_companions(self) -> None:
        files = {
            "d1": {"driveFileId": "d1", "parentId": "s24", "name": "DSC_0100.DNG", "ext": "dng", "state": "present"},
            "j1": {"driveFileId": "j1", "parentId": "s24", "name": "DSC_0100.JPG", "ext": "jpg", "state": "present"},
            "h1": {"driveFileId": "h1", "parentId": "s24", "name": "IMG_0200.heic", "ext": "heic", "state": "present"},
            "v1": {"driveFileId": "v1", "parentId": "s24", "name": "IMG_0200.mp4", "ext": "mp4", "state": "present"},
        }
        proposals = detect_companion_proposals(files)
        self.assertEqual(len(proposals), 2)
        kinds = {p["kind"] for p in proposals}
        self.assertEqual(kinds, {"raw_plus_jpeg", "motion_companion"})


if __name__ == "__main__":
    unittest.main()
