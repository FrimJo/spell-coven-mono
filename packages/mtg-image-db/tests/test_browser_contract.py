import json
import hashlib
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np

from constants import QUANTIZATION_SCALE
from export_for_browser import compact_metadata, export_browser_contract, quantize_embeddings
from validate_artifacts import ArtifactValidationError, validate_artifacts


def normalized_rows(count: int) -> np.ndarray:
    vectors = np.zeros((count, 512), dtype=np.float32)
    for index in range(count):
        vectors[index, index] = 1.0
    return vectors


class BrowserContractTests(unittest.TestCase):
    def create_export(self, directory: Path) -> dict:
        vectors = normalized_rows(3)
        np.save(directory / "mtg_embeddings.npy", vectors)
        records = [
            {
                "identity_id": "oracle-a",
                "oracle_id": "oracle-a",
                "card_name": "A",
                "name": "A",
                "face_name": "A",
                "face_index": 0,
                "scryfall_id": "printing-a",
                "image_url": "https://img/a.png",
                "scryfall_uri": "https://scryfall/a",
            },
            {
                "identity_id": "oracle-b",
                "oracle_id": "oracle-b",
                "card_name": "B",
                "name": "B front",
                "face_name": "B front",
                "face_index": 0,
                "scryfall_id": "printing-b",
                "image_url": "https://img/b.png",
                "scryfall_uri": "https://scryfall/b",
            },
            {
                "identity_id": "oracle-b",
                "oracle_id": "oracle-b",
                "card_name": "B",
                "name": "B back",
                "face_name": "B back",
                "face_index": 1,
                "scryfall_id": "printing-b",
                "image_url": "https://img/b-back.png",
                "scryfall_uri": "https://scryfall/b",
            },
        ]
        with (directory / "mtg_meta.jsonl").open("w", encoding="utf-8") as handle:
            for record in records:
                handle.write(json.dumps(record) + "\n")
        (directory / "build_manifest.json").write_text(
            json.dumps(
                {
                    "version": "2.0",
                    "timestamp": "2026-08-07T00:00:00+00:00",
                    "dataset_id": "fixture-dataset",
                    "scryfall_snapshot": {
                        "kind": "unique_artwork",
                        "sha256": "a" * 64,
                        "scryfall_updated_at": "2026-08-07T00:00:00Z",
                        "download_uri": "https://example.test/unique-artwork.json",
                        "dataset_id": "fixture-dataset",
                    },
                    "parameters": {"target_size": 224, "enhance_contrast": 1.5},
                }
            ),
            encoding="utf-8",
        )
        return export_browser_contract(directory, directory)

    def test_quantization_and_compact_identity_metadata(self):
        vectors = normalized_rows(2)
        quantized, norms = quantize_embeddings(vectors)
        self.assertEqual(int(quantized[0, 0]), QUANTIZATION_SCALE)
        self.assertTrue(np.allclose(norms, 1.0))
        metadata = compact_metadata(
            [
                {"identity_id": "same", "name": "front", "scryfall_id": "one"},
                {"identity_id": "same", "name": "back", "scryfall_id": "one", "face_index": 1},
            ]
        )
        self.assertEqual(metadata["identities"]["ids"], ["same"])
        self.assertEqual(metadata["records"]["identity_indexes"], [0, 0])

    def test_export_validates_and_exact_vector_search_maps_to_identity(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            manifest = self.create_export(directory)
            validate_artifacts(directory)
            count, dimension = manifest["embeddings"]["shape"]
            vectors = np.fromfile(directory / "embeddings.i8bin", dtype=np.int8).reshape(count, dimension)
            norms = np.fromfile(directory / "embedding_norms.f32bin", dtype="<f4")
            query = normalized_rows(3)[2]
            scores = (vectors.astype(np.float32) @ query) / (QUANTIZATION_SCALE * norms)
            metadata = json.loads((directory / "metadata.json").read_text())
            result_index = int(np.argmax(scores))
            identity_index = metadata["records"]["identity_indexes"][result_index]
            self.assertEqual(metadata["identities"]["ids"][identity_index], "oracle-b")
            reordered = list(reversed(metadata["records"]["identity_indexes"]))
            wrong_identity = metadata["identities"]["ids"][reordered[result_index]]
            self.assertNotEqual(wrong_identity, "oracle-b")

    def test_validator_rejects_corruption_truncation_and_wrong_schema(self):
        cases = ("corrupt", "truncate", "schema")
        for case in cases:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory_name:
                directory = Path(directory_name)
                self.create_export(directory)
                if case == "corrupt":
                    path = directory / "metadata.json"
                    path.write_bytes(path.read_bytes() + b" ")
                elif case == "truncate":
                    path = directory / "embeddings.i8bin"
                    path.write_bytes(path.read_bytes()[:-1])
                else:
                    path = directory / "manifest.json"
                    manifest = json.loads(path.read_text())
                    manifest["schema_version"] = 99
                    path.write_text(json.dumps(manifest))
                with self.assertRaises(ArtifactValidationError):
                    validate_artifacts(directory)

    def test_validator_rejects_non_normalized_source(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            self.create_export(directory)
            source = np.load(directory / "mtg_embeddings.npy")
            source[0] *= 0.5
            np.save(directory / "mtg_embeddings.npy", source)
            with self.assertRaisesRegex(ArtifactValidationError, "not normalized"):
                validate_artifacts(directory)

    def test_export_rejects_v1_diagnostic_build(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            np.save(directory / "mtg_embeddings.npy", normalized_rows(1))
            (directory / "mtg_meta.jsonl").write_text(
                json.dumps({"name": "Old", "scryfall_id": "old-printing"}) + "\n",
                encoding="utf-8",
            )
            (directory / "build_manifest.json").write_text(
                json.dumps({"version": "1.0"}), encoding="utf-8"
            )
            with self.assertRaisesRegex(ValueError, "requires a v2 diagnostic build"):
                export_browser_contract(directory, directory)

    def test_deployment_dry_run_does_not_write(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            manifest = self.create_export(directory)
            manifest_hash = hashlib.sha256((directory / "manifest.json").read_bytes()).hexdigest()
            (directory / "benchmark_results.json").write_text(
                json.dumps(
                    {
                        "passed": True,
                        "dataset_id": manifest["dataset_id"],
                        "manifest_sha256": manifest_hash,
                    }
                ),
                encoding="utf-8",
            )
            before = {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()}
            result = subprocess.run(
                [
                    "node",
                    "scripts/deploy_to_blob.mjs",
                    "--channel",
                    "latest-dev",
                    "--input-dir",
                    str(directory),
                    "--dry-run",
                ],
                cwd=Path(__file__).parent.parent,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("no remote writes performed", result.stdout)
            after = {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()}
            self.assertEqual(after, before)


if __name__ == "__main__":
    unittest.main()
