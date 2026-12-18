import gzip
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from preprocessing import preprocess_image
from scryfall_data import build_records, ensure_bulk_snapshot, fetch_bulk_snapshot, load_bulk_snapshot


class FakeResponse:
    def __init__(self, *, json_data=None, content=b""):
        self._json_data = json_data
        self.content = content

    def json(self):
        return self._json_data

    def raise_for_status(self):
        return None


class FakeSession:
    """Scryfall bulk API stand-in; jsonl=True mimics the gzipped JSONL listing."""

    def __init__(self, cards, jsonl=False):
        self.cards = cards
        self.jsonl = jsonl

    def get(self, url, timeout):
        if url.endswith("bulk-data"):
            entry = {"type": "unique_artwork", "updated_at": "2026-08-07T00:00:00Z"}
            if self.jsonl:
                entry["jsonl_download_uri"] = "https://example.test/cards.jsonl.gz"
            else:
                entry["download_uri"] = "https://example.test/cards.json"
            return FakeResponse(json_data={"data": [entry]})
        if self.jsonl:
            lines = "".join(json.dumps(card) + "\n" for card in self.cards)
            return FakeResponse(content=gzip.compress(lines.encode()))
        return FakeResponse(content=json.dumps(self.cards).encode())


class PipelineTests(unittest.TestCase):
    def test_preprocess_contains_portrait_image_in_black_square(self):
        image = Image.new("RGB", (2, 4), (255, 255, 255))
        result = preprocess_image(image, target_size=8, contrast=1.0)
        self.assertEqual(result.size, (8, 8))
        self.assertEqual(result.getpixel((0, 4)), (0, 0, 0))
        self.assertGreater(result.getpixel((4, 4))[0], 240)

    def test_records_include_oracle_identity_and_double_faces(self):
        cards = [
            {
                "id": "printing-1",
                "oracle_id": "oracle-1",
                "name": "Front // Back",
                "scryfall_uri": "https://scryfall.test/card",
                "card_faces": [
                    {"name": "Front", "image_uris": {"large": "https://img/front.jpg"}},
                    {"name": "Back", "image_uris": {"large": "https://img/back.jpg"}},
                ],
            },
            {
                "id": "printing-2",
                "name": "Token without Oracle ID",
                "image_uris": {"large": "https://img/token.jpg"},
            },
        ]
        records = build_records(cards)
        self.assertEqual([record["face_index"] for record in records], [0, 1, 0])
        self.assertEqual(records[0]["identity_id"], "oracle-1")
        self.assertEqual(records[1]["face_name"], "Back")
        self.assertEqual(records[2]["identity_id"], "printing-2")

    def test_bulk_snapshot_is_persisted_and_hash_checked(self):
        cards = [{"id": "one", "name": "One"}]
        with tempfile.TemporaryDirectory() as directory:
            bulk_dir = Path(directory)
            metadata = fetch_bulk_snapshot(bulk_dir, session=FakeSession(cards))
            loaded_cards, loaded_metadata = load_bulk_snapshot(bulk_dir)
            self.assertEqual(loaded_cards, cards)
            self.assertEqual(loaded_metadata["dataset_id"], metadata["dataset_id"])
            data_path = bulk_dir / "unique_artwork.json"
            self.assertEqual(hashlib.sha256(data_path.read_bytes()).hexdigest(), metadata["sha256"])
            data_path.write_text("[]", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                load_bulk_snapshot(bulk_dir)

    def test_records_use_large_jpeg_and_skip_faces_without_it(self):
        cards = [
            {
                "id": "p",
                "oracle_id": "o",
                "name": "Card",
                "image_uris": {"png": "https://img/png/front/p.png", "large": "https://img/large/front/p.jpg"},
            },
            {"id": "q", "oracle_id": "o2", "name": "Small only", "image_uris": {"small": "https://img/q.jpg"}},
        ]
        self.assertEqual([r["image_url"] for r in build_records(cards)], ["https://img/large/front/p.jpg"])

    def test_records_exclude_art_series_placeholders_and_digital_only(self):
        def card(card_id, **extra):
            return {"id": card_id, "oracle_id": f"o-{card_id}", "name": card_id,
                    "image_uris": {"large": f"https://img/{card_id}.jpg"}, **extra}

        cards = [
            card("art", layout="art_series"),
            card("placeholder", image_status="placeholder"),
            card("missing", image_status="missing"),
            card("arena", games=["arena"]),
            card("paper", games=["paper", "mtgo"], image_status="highres_scan"),
            card("no-games"),
        ]
        self.assertEqual([r["scryfall_id"] for r in build_records(cards)], ["paper", "no-games"])

    def test_reversible_card_faces_use_face_oracle_identity(self):
        cards = [
            {
                "id": "printing-r",
                "name": "Twin // Twin",
                "layout": "reversible_card",
                "card_faces": [
                    {"name": "Twin", "oracle_id": "oracle-twin", "image_uris": {"large": "https://img/f.jpg"}},
                    {"name": "Twin", "oracle_id": "oracle-twin", "image_uris": {"large": "https://img/b.jpg"}},
                ],
            }
        ]
        records = build_records(cards)
        self.assertEqual([r["identity_id"] for r in records], ["oracle-twin", "oracle-twin"])
        self.assertEqual(records[0]["oracle_id"], "oracle-twin")

    def test_gzipped_jsonl_bulk_is_persisted_like_json(self):
        cards = [{"id": "one", "name": "One"}, {"id": "two", "name": "Two"}]
        with tempfile.TemporaryDirectory() as json_dir, tempfile.TemporaryDirectory() as jsonl_dir:
            from_json = fetch_bulk_snapshot(Path(json_dir), session=FakeSession(cards))
            from_jsonl = fetch_bulk_snapshot(Path(jsonl_dir), session=FakeSession(cards, jsonl=True))
            self.assertEqual(load_bulk_snapshot(Path(jsonl_dir))[0], cards)
            self.assertEqual(from_jsonl["sha256"], from_json["sha256"])
            self.assertEqual(from_jsonl["download_uri"], "https://example.test/cards.jsonl.gz")

    def test_existing_bulk_snapshot_is_reused_unless_refresh_requested(self):
        with tempfile.TemporaryDirectory() as directory:
            bulk_dir = Path(directory)
            first = ensure_bulk_snapshot(bulk_dir, session=FakeSession([{"id": "one", "name": "One"}]))
            reused = ensure_bulk_snapshot(bulk_dir, session=FakeSession([{"id": "two", "name": "Two"}]))
            self.assertEqual(reused["dataset_id"], first["dataset_id"])
            refreshed = ensure_bulk_snapshot(
                bulk_dir, session=FakeSession([{"id": "two", "name": "Two"}]), refresh=True
            )
            self.assertNotEqual(refreshed["dataset_id"], first["dataset_id"])


if __name__ == "__main__":
    unittest.main()

