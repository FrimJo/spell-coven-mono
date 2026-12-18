import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np

from constants import PYTHON_CLIP_COMMIT, QUANTIZATION_SCALE
from export_for_browser import compact_metadata, export_browser_contract, quantize_embeddings
from validate_artifacts import ArtifactValidationError, validate_artifacts

PRINTING_A = "0000419b-0bba-4488-8f7a-6194544ce91e"
PRINTING_B = "7f3a9c2e-1d4b-4e8a-9b6c-5a2d8e1f0c3b"
PRINTING_TOKEN = "b1e2c3d4-5f60-4718-9a2b-3c4d5e6f7a8b"


def normalized_rows(count: int) -> np.ndarray:
    vectors = np.zeros((count, 512), dtype=np.float32)
    for index in range(count):
        vectors[index, index] = 1.0
    return vectors


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


RECORDS = [
    {
        "identity_id": "oracle-a",
        "oracle_id": "oracle-a",
        "card_name": "A",
        "name": "A",
        "face_name": "A",
        "face_index": 0,
        "face_id": PRINTING_A,
        "scryfall_id": PRINTING_A,
        "image_url": f"https://cards.scryfall.io/large/front/0/0/{PRINTING_A}.jpg?1721427487",
    },
    {
        "identity_id": "oracle-b",
        "oracle_id": "oracle-b",
        "card_name": "B",
        "name": "B front",
        "face_name": "B front",
        "face_index": 0,
        "face_id": f"{PRINTING_B}:face:0",
        "scryfall_id": PRINTING_B,
        "image_url": f"https://cards.scryfall.io/large/front/7/f/{PRINTING_B}.jpg?1700000000",
    },
    {
        "identity_id": "oracle-b",
        "oracle_id": "oracle-b",
        "card_name": "B",
        "name": "B back",
        "face_name": "B back",
        "face_index": 1,
        "face_id": f"{PRINTING_B}:face:1",
        "scryfall_id": PRINTING_B,
        "image_url": f"https://cards.scryfall.io/large/back/7/f/{PRINTING_B}.jpg?1700000000",
    },
    {
        "identity_id": PRINTING_TOKEN,
        "oracle_id": None,
        "card_name": "Odd token",
        "name": "Odd token",
        "face_name": "Odd token",
        "face_index": 0,
        "face_id": PRINTING_TOKEN,
        "scryfall_id": PRINTING_TOKEN,
        "image_url": f"https://cards.scryfall.io/large/front/b/1/{PRINTING_TOKEN}.jpg?1690000000",
    },
]


def write_build(directory: Path, records=RECORDS, **overrides) -> None:
    """Write the diagnostic build outputs that build_embeddings.py would produce."""
    vectors = normalized_rows(len(records))
    np.save(directory / "mtg_embeddings.npy", vectors)
    (directory / "mtg_meta.jsonl").write_text(
        "".join(json.dumps(record) + "\n" for record in records), encoding="utf-8"
    )
    outputs = {}
    for key, name in (("embeddings", "mtg_embeddings.npy"), ("metadata", "mtg_meta.jsonl")):
        data = (directory / name).read_bytes()
        outputs[key] = {"file": name, "bytes": len(data), "sha256": sha256_bytes(data)}
    manifest = {
        "version": "2.1",
        "timestamp": "2026-08-07T00:00:00+00:00",
        "dataset_id": "fixture-dataset",
        "scryfall_snapshot": {
            "kind": "unique_artwork",
            "sha256": "a" * 64,
            "scryfall_updated_at": "2026-08-07T00:00:00Z",
            "download_uri": "https://example.test/unique-artwork.json",
            "dataset_id": "scryfall-unique_artwork-aaaa",
        },
        "parameters": {"limit": None, "target_size": 224, "contrast": 1.5},
        "runtime": {"clip_commit": PYTHON_CLIP_COMMIT, "torch": "2.4.1"},
        "statistics": {"total_records": len(records), "coverage": 1.0, "embedded_vectors": len(records)},
        "outputs": outputs,
    }
    for path, value in overrides.items():
        target = manifest
        *parents, leaf = path.split(".")
        for parent in parents:
            target = target[parent]
        target[leaf] = value
    (directory / "build_manifest.json").write_text(json.dumps(manifest), encoding="utf-8")


def render_image_url(manifest: dict, metadata: dict, row: int) -> str:
    scryfall_id = metadata["records"]["scryfall_ids"][row]
    side = "front" if metadata["records"]["face_indexes"][row] == 0 else "back"
    return manifest["urls"]["image"].format(
        side=side,
        id0=scryfall_id[0],
        id1=scryfall_id[1],
        scryfall_id=scryfall_id,
        image_version=metadata["records"]["image_versions"][row],
    )


class BrowserContractTests(unittest.TestCase):
    def create_export(self, directory: Path, **overrides) -> dict:
        write_build(directory, **overrides)
        return export_browser_contract(directory, directory)

    def test_quantization_and_compact_identity_metadata(self):
        vectors = normalized_rows(2)
        quantized, norms = quantize_embeddings(vectors)
        self.assertEqual(int(quantized[0, 0]), QUANTIZATION_SCALE)
        self.assertTrue(np.allclose(norms, 1.0))
        metadata = compact_metadata(RECORDS[1:3])
        self.assertEqual(metadata["identities"]["ids"], ["oracle-b"])
        self.assertEqual(metadata["records"]["identity_indexes"], [0, 0])

    def test_cards_without_oracle_id_get_prefixed_printing_identity(self):
        metadata = compact_metadata(RECORDS)
        self.assertEqual(metadata["identities"]["ids"], ["oracle-a", "oracle-b", f"scryfall:{PRINTING_TOKEN}"])

    def test_image_urls_are_derivable_from_manifest_template(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            manifest = self.create_export(directory)
            metadata = json.loads((directory / "metadata.json").read_text())
            self.assertNotIn("image_urls", metadata["records"])
            self.assertEqual(
                [render_image_url(manifest, metadata, row) for row in range(len(RECORDS))],
                [record["image_url"] for record in RECORDS],
            )

    def test_export_rejects_image_urls_outside_the_template(self):
        records = [dict(RECORDS[0], image_url="https://elsewhere.test/a.png")]
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            write_build(directory, records=records)
            with self.assertRaisesRegex(ValueError, "image URL"):
                export_browser_contract(directory, directory)

    def test_export_carries_coverage_and_runtime(self):
        with tempfile.TemporaryDirectory() as directory_name:
            manifest = self.create_export(Path(directory_name))
            self.assertEqual(manifest["coverage"]["coverage"], 1.0)
            self.assertEqual(manifest["runtime"]["clip_commit"], PYTHON_CLIP_COMMIT)

    def test_export_rejects_build_outputs_that_do_not_match_build_manifest(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            write_build(directory)
            np.save(directory / "mtg_embeddings.npy", normalized_rows(len(RECORDS))[::-1].copy())
            with self.assertRaisesRegex(ValueError, "does not match build_manifest"):
                export_browser_contract(directory, directory)

    def test_export_validates_and_exact_vector_search_maps_to_identity(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            manifest = self.create_export(directory)
            validate_artifacts(directory)
            count, dimension = manifest["embeddings"]["shape"]
            vectors = np.fromfile(directory / "embeddings.i8bin", dtype=np.int8).reshape(count, dimension)
            norms = np.fromfile(directory / "embedding_norms.f32bin", dtype="<f4")
            query = normalized_rows(len(RECORDS))[2]
            scores = (vectors.astype(np.float32) @ query) / (QUANTIZATION_SCALE * norms)
            metadata = json.loads((directory / "metadata.json").read_text())
            identity_index = metadata["records"]["identity_indexes"][int(np.argmax(scores))]
            self.assertEqual(metadata["identities"]["ids"][identity_index], "oracle-b")

    def test_validator_rejects_diagnostic_and_unpinned_builds(self):
        cases = {
            "limit": ({"parameters.limit": 2}, "Limited"),
            "coverage": ({"statistics.coverage": 0.9}, "coverage"),
            "clip": ({"runtime.clip_commit": "dcba3cb2e2827b402d2701e7e1c7d9fed8a20ef1"}, "pinned CLIP"),
        }
        for case, (overrides, reason) in cases.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory_name:
                directory = Path(directory_name)
                self.create_export(directory, **overrides)
                with self.assertRaisesRegex(ArtifactValidationError, reason):
                    validate_artifacts(directory)

    def test_validator_rejects_corruption_truncation_and_wrong_schema(self):
        for case in ("corrupt", "truncate", "schema"):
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
                json.dumps({"name": "Old", "scryfall_id": "old-printing"}) + "\n", encoding="utf-8"
            )
            (directory / "build_manifest.json").write_text(json.dumps({"version": "1.0"}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "rebuild"):
                export_browser_contract(directory, directory)

    def test_deployment_dry_run_does_not_write(self):
        with tempfile.TemporaryDirectory() as directory_name:
            directory = Path(directory_name)
            manifest = self.create_export(directory)
            (directory / "benchmark_results.json").write_text(
                json.dumps(
                    {
                        "passed": True,
                        "engine": "transformers.js",
                        "dataset_id": manifest["dataset_id"],
                        "manifest_sha256": sha256_bytes((directory / "manifest.json").read_bytes()),
                    }
                ),
                encoding="utf-8",
            )
            before = {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()}
            result = subprocess.run(
                ["node", "scripts/deploy_to_blob.mjs", "--channel", "latest-dev",
                 "--input-dir", str(directory), "--dry-run"],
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
