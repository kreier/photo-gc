import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from photo_gc.config import ScanRootConfig


class TestScanRootConfig(unittest.TestCase):
    def test_presentation_fields_do_not_change_config_hash(self) -> None:
        a = ScanRootConfig(
            root_id="primary",
            drive_folder_id="folder_root_1",
            label="My Photos",
            enabled=True,
        )
        b = ScanRootConfig(
            root_id="primary",
            drive_folder_id="folder_root_1",
            label="Renamed Label",
            enabled=False,
        )
        self.assertEqual(a.config_hash, b.config_hash)
        self.assertEqual(a.canonical_json(), b.canonical_json())

    def test_extension_normalization_is_order_and_case_independent(self) -> None:
        a = ScanRootConfig(
            root_id="primary",
            drive_folder_id="folder_root_1",
            supported_extensions=("JPG", ".heic", "dng"),
        )
        b = ScanRootConfig(
            root_id="primary",
            drive_folder_id="folder_root_1",
            supported_extensions=("dng", "jpg", "HEIC"),
        )
        self.assertEqual(a.supported_extensions, ("dng", "heic", "jpg"))
        self.assertEqual(a.config_hash, b.config_hash)

    def test_reproducibility_change_updates_config_hash(self) -> None:
        a = ScanRootConfig(
            root_id="primary",
            drive_folder_id="folder_root_1",
            supported_extensions=("jpg", "heic"),
        )
        b = ScanRootConfig(
            root_id="primary",
            drive_folder_id="folder_root_1",
            supported_extensions=("jpg", "heic", "dng"),
        )
        self.assertNotEqual(a.config_hash, b.config_hash)

    def test_rejects_empty_ids(self) -> None:
        with self.assertRaises(ValueError):
            ScanRootConfig(root_id=" ", drive_folder_id="folder_1")
        with self.assertRaises(ValueError):
            ScanRootConfig(root_id="primary", drive_folder_id="")


if __name__ == "__main__":
    unittest.main()
