import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

from build_embeddings import build_embeddings_from_cache
from constants import PYTHON_CLIP_COMMIT
from scryfall_data import build_records, fetch_bulk_snapshot, safe_image_filename
from tests.test_pipeline import FakeSession

PLACEHOLDER = (90, 80, 100)


class FakeEmbedder:
    """Deterministic stand-in: identical pixels give identical unit vectors."""

    device = "cpu"
    embedding_dim = 512
    runtime = {"clip_commit": PYTHON_CLIP_COMMIT, "torch": "test"}

    def encode_images(self, images):
        rows = []
        for image in images:
            seed = int.from_bytes(hashlib.sha256(image.tobytes()).digest()[:8], "little")
            vector = np.random.default_rng(seed).standard_normal(512).astype(np.float32)
            rows.append(vector / np.linalg.norm(vector))
        return np.stack(rows)


def card(card_id, oracle_id, color):
    return {
        "id": card_id,
        "oracle_id": oracle_id,
        "name": card_id,
        "image_uris": {"large": f"https://img/large/front/{card_id}.jpg"},
        "_color": color,
    }


class BuildTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self.bulk_dir, self.cache_dir, self.out_dir = root / "bulk", root / "cache", root / "out"

    def tearDown(self):
        self._tmp.cleanup()

    def prepare(self, cards, skip_images=()):
        colors = {c["id"]: c.pop("_color") for c in cards}
        fetch_bulk_snapshot(self.bulk_dir, session=FakeSession(cards))
        self.cache_dir.mkdir()
        for record in build_records(cards):
            if record["scryfall_id"] in skip_images:
                continue
            path = self.cache_dir / safe_image_filename(record["image_url"])
            Image.new("RGB", (40, 56), colors[record["scryfall_id"]]).save(path, format="PNG")

    def build(self, **overrides):
        options = dict(
            kind="unique_artwork",
            out_dir=self.out_dir,
            cache_dir=self.cache_dir,
            bulk_dir=self.bulk_dir,
            embedder=FakeEmbedder(),
            write_faiss=False,
        )
        options.update(overrides)
        build_embeddings_from_cache(**options)
        meta = [json.loads(line) for line in (self.out_dir / "mtg_meta.jsonl").read_text().splitlines()]
        manifest = json.loads((self.out_dir / "build_manifest.json").read_text())
        return meta, manifest

    def test_shared_image_across_identities_is_dropped_and_same_identity_is_deduplicated(self):
        self.prepare(
            [
                card("real", "oracle-real", (200, 10, 10)),
                card("back-a", "oracle-a", PLACEHOLDER),
                card("back-b", "oracle-b", PLACEHOLDER),
                card("reprint-1", "oracle-r", (10, 200, 10)),
                card("reprint-2", "oracle-r", (10, 200, 10)),
            ]
        )
        meta, manifest = self.build()
        self.assertEqual([m["scryfall_id"] for m in meta], ["real", "reprint-1"])
        self.assertEqual(manifest["statistics"]["ambiguous_images_dropped"], 2)
        self.assertEqual(manifest["statistics"]["duplicate_images_dropped"], 1)
        self.assertEqual(np.load(self.out_dir / "mtg_embeddings.npy").shape, (2, 512))

    def test_coverage_below_threshold_fails_without_writing_outputs(self):
        cards = [card(f"c{i}", f"o{i}", (i * 40, 0, 0)) for i in range(4)]
        self.prepare(cards, skip_images={"c0"})
        with self.assertRaises(SystemExit):
            self.build()
        self.assertFalse((self.out_dir / "build_manifest.json").exists())

        _, manifest = self.build(min_coverage=0.5)
        self.assertEqual(manifest["statistics"]["missing_from_cache"], 1)
        self.assertEqual(manifest["statistics"]["coverage"], 0.75)

    def test_manifest_hash_links_outputs_and_dataset_id_reflects_build_inputs(self):
        self.prepare([card(f"c{i}", f"o{i}", (i * 40, 0, 0)) for i in range(3)])
        _, full = self.build()
        for name in ("embeddings", "metadata"):
            descriptor = full["outputs"][name]
            data = (self.out_dir / descriptor["file"]).read_bytes()
            self.assertEqual(descriptor["sha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(full["runtime"]["clip_commit"], PYTHON_CLIP_COMMIT)
        self.assertIsNone(full["parameters"]["limit"])

        _, again = self.build()
        self.assertEqual(again["dataset_id"], full["dataset_id"])
        _, limited = self.build(limit=2)
        self.assertNotEqual(limited["dataset_id"], full["dataset_id"])


if __name__ == "__main__":
    unittest.main()
