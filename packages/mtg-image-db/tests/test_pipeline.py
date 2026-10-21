import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from preprocessing import preprocess_image
from scryfall_data import build_records, fetch_bulk_snapshot, load_bulk_snapshot


class FakeResponse:
    def __init__(self, *, json_data=None, content=b""):
        self._json_data = json_data
        self.content = content

    def json(self):
        return self._json_data

    def raise_for_status(self):
        return None


class FakeSession:
    def __init__(self, cards):
        self.cards = cards

    def get(self, url, timeout):
        if url.endswith("bulk-data"):
            return FakeResponse(
                json_data={
                    "data": [
                        {
                            "type": "unique_artwork",
                            "download_uri": "https://example.test/cards.json",
                            "updated_at": "2026-08-07T00:00:00Z",
                        }
                    ]
                }
            )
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
                    {"name": "Front", "image_uris": {"png": "https://img/front.png"}},
                    {"name": "Back", "image_uris": {"png": "https://img/back.png"}},
                ],
            },
            {
                "id": "printing-2",
                "name": "Token without Oracle ID",
                "image_uris": {"normal": "https://img/token.jpg"},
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


if __name__ == "__main__":
    unittest.main()

