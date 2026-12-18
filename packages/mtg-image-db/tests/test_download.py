import tempfile
import unittest
from pathlib import Path

import requests

from download_images import download_all_images
from scryfall_data import fetch_bulk_snapshot, safe_image_filename
from tests.test_pipeline import FakeSession


class ImageResponse:
    def __init__(self, status):
        self.status = status

    def raise_for_status(self):
        if self.status != 200:
            raise requests.HTTPError(f"{self.status}")

    def iter_content(self, _chunk_size):
        yield b"image-bytes"


class ImageSession:
    def __init__(self, failing=()):
        self.failing = set(failing)
        self.requested = []

    def get(self, url, **_kwargs):
        self.requested.append(url)
        return ImageResponse(404 if url in self.failing else 200)


def cards(*ids):
    return [{"id": i, "oracle_id": f"o-{i}", "name": i, "image_uris": {"large": f"https://img/{i}.jpg"}} for i in ids]


class DownloadTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self.bulk_dir, self.cache_dir = root / "bulk", root / "cache"

    def tearDown(self):
        self._tmp.cleanup()

    def download(self, session, **options):
        download_all_images(
            kind="unique_artwork", cache_dir=self.cache_dir, bulk_dir=self.bulk_dir, session=session, **options
        )

    def test_failed_downloads_exit_nonzero_after_caching_the_rest(self):
        fetch_bulk_snapshot(self.bulk_dir, session=FakeSession(cards("a", "b")))
        with self.assertRaises(SystemExit) as raised:
            self.download(ImageSession(failing={"https://img/b.jpg"}))
        self.assertNotEqual(raised.exception.code, 0)
        self.assertTrue((self.cache_dir / safe_image_filename("https://img/a.jpg")).exists())

    def test_cached_images_are_skipped_and_orphans_pruned_on_request(self):
        fetch_bulk_snapshot(self.bulk_dir, session=FakeSession(cards("a")))
        self.cache_dir.mkdir()
        cached = self.cache_dir / safe_image_filename("https://img/a.jpg")
        cached.write_bytes(b"already")
        orphan = self.cache_dir / ("f" * 40 + ".jpg")
        orphan.write_bytes(b"old")
        session = ImageSession()

        self.download(session)
        self.assertEqual(session.requested, [])
        self.assertTrue(orphan.exists())

        self.download(session, prune=True)
        self.assertFalse(orphan.exists())
        self.assertEqual(cached.read_bytes(), b"already")


if __name__ == "__main__":
    unittest.main()
