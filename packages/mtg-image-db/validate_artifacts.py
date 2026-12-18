#!/usr/bin/env python3
"""Validate browser contract v2 artifacts before benchmarking or publishing."""

import argparse
import json
from pathlib import Path

import numpy as np

from constants import (
    BROWSER_MODEL_DTYPE,
    BROWSER_MODEL_ID,
    BROWSER_MODEL_REVISION,
    DEFAULT_BULK_KIND,
    DEFAULT_CONTRAST,
    DEFAULT_TARGET_SIZE,
    EMBEDDING_DIMENSION,
    IMAGE_URL_TEMPLATE,
    MIN_COVERAGE,
    PYTHON_CLIP_COMMIT,
    PYTHON_MODEL_NAME,
    QUANTIZATION_SCALE,
    SCHEMA_VERSION,
)
from export_for_browser import PRINTING_IDENTITY_PREFIX, sha256_file


class ArtifactValidationError(ValueError):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise ArtifactValidationError(message)


def validate_artifacts(directory: Path, validate_source: bool = True) -> dict:
    manifest_path = directory / "manifest.json"
    _require(manifest_path.exists(), "Missing manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    _require(manifest.get("schema_version") == SCHEMA_VERSION, "Unsupported manifest schema version")
    _require(isinstance(manifest.get("dataset_id"), str) and bool(manifest["dataset_id"]), "Invalid dataset ID")
    _require(isinstance(manifest.get("created_at"), str) and bool(manifest["created_at"]), "Invalid creation time")
    _require(manifest.get("identity_semantics") == "oracle_card", "Unexpected identity semantics")
    source = manifest.get("source", {})
    _require(source.get("bulk_kind") == DEFAULT_BULK_KIND, "Browser datasets must use unique_artwork")
    _require(isinstance(source.get("bulk_sha256"), str) and len(source["bulk_sha256"]) == 64, "Invalid bulk snapshot hash")
    _require(bool(source.get("bulk_download_uri")) and bool(source.get("bulk_updated_at")), "Incomplete bulk snapshot provenance")
    coverage = manifest.get("coverage", {})
    _require("limit" in coverage and coverage["limit"] is None, "Limited diagnostic builds cannot be published")
    _require(
        isinstance(coverage.get("coverage"), (int, float)) and coverage["coverage"] >= MIN_COVERAGE,
        f"Build coverage is below {MIN_COVERAGE:.0%}",
    )
    _require(
        manifest.get("runtime", {}).get("clip_commit") == PYTHON_CLIP_COMMIT,
        "Embeddings were not produced by the pinned CLIP commit; recreate the Conda environment and rebuild",
    )
    _require(manifest.get("urls", {}).get("image") == IMAGE_URL_TEMPLATE, "Unexpected image URL template")
    model = manifest.get("model", {})
    _require(model.get("python_name") == PYTHON_MODEL_NAME, "Unexpected Python model")
    _require(model.get("python_clip_commit") == PYTHON_CLIP_COMMIT, "Unexpected Python CLIP revision")
    _require(model.get("browser_model_id") == BROWSER_MODEL_ID, "Unexpected browser model")
    _require(model.get("browser_model_revision") == BROWSER_MODEL_REVISION, "Unexpected browser model revision")
    _require(model.get("browser_model_dtype") == BROWSER_MODEL_DTYPE, "Unexpected browser model dtype")
    preprocessing = manifest.get("preprocessing", {})
    _require(preprocessing.get("target_size") == DEFAULT_TARGET_SIZE, "Target size must be 224")
    _require(preprocessing.get("contrast") == DEFAULT_CONTRAST, "Contrast must be 1.5")
    _require(preprocessing.get("fit") == "contain" and preprocessing.get("pad_rgb") == [0, 0, 0], "Unexpected padding contract")

    shape = manifest.get("embeddings", {}).get("shape")
    _require(isinstance(shape, list) and len(shape) == 2, "Invalid embedding shape")
    count, dimension = shape
    _require(isinstance(count, int) and count > 0, "Embedding count must be positive")
    _require(dimension == EMBEDDING_DIMENSION, f"Embedding dimension must be {EMBEDDING_DIMENSION}")
    _require(manifest["embeddings"].get("dtype") == "int8", "Embedding dtype must be int8")
    _require(manifest["embeddings"].get("scale_factor") == QUANTIZATION_SCALE, "Invalid quantization scale")
    _require(manifest["embeddings"].get("row_major") is True, "Embeddings must be row-major")
    _require(
        manifest["embeddings"].get("normalized_before_quantization") is True,
        "Source embeddings must be normalized before quantization",
    )

    artifact_paths: dict[str, Path] = {}
    expected_files = {
        "embeddings": "embeddings.i8bin",
        "embedding_norms": "embedding_norms.f32bin",
        "metadata": "metadata.json",
    }
    for key, expected_file in expected_files.items():
        descriptor = manifest.get("artifacts", {}).get(key)
        _require(isinstance(descriptor, dict), f"Missing artifact descriptor: {key}")
        _require(descriptor.get("file") == expected_file, f"Unexpected artifact filename: {key}")
        path = directory / descriptor.get("file", "")
        _require(path.exists(), f"Missing artifact: {path.name}")
        _require(path.stat().st_size == descriptor.get("bytes"), f"Byte length mismatch: {path.name}")
        _require(sha256_file(path) == descriptor.get("sha256"), f"SHA-256 mismatch: {path.name}")
        artifact_paths[key] = path

    _require(artifact_paths["embeddings"].stat().st_size == count * dimension, "Embedding binary size mismatch")
    _require(artifact_paths["embedding_norms"].stat().st_size == count * 4, "Norm binary size mismatch")

    quantized = np.memmap(artifact_paths["embeddings"], dtype=np.int8, mode="r", shape=(count, dimension))
    _require(not np.any(quantized == -128), "Embedding binary contains out-of-contract -128 values")
    norms = np.fromfile(artifact_paths["embedding_norms"], dtype="<f4")
    _require(len(norms) == count, "Norm count mismatch")
    _require(np.isfinite(norms).all() and np.all(norms > 0), "Norms must be finite and positive")
    for start in range(0, count, 4096):
        rows = quantized[start : start + 4096].astype(np.float32) / QUANTIZATION_SCALE
        actual = np.linalg.norm(rows, axis=1)
        _require(np.allclose(actual, norms[start : start + len(actual)], atol=1e-6), "Stored quantized norms mismatch")

    metadata = json.loads(artifact_paths["metadata"].read_text(encoding="utf-8"))
    _require(metadata.get("schema_version") == SCHEMA_VERSION, "Unsupported metadata schema version")
    _require(metadata.get("count") == count, "Metadata count mismatch")
    identities = metadata.get("identities", {})
    identity_count = len(identities.get("ids", []))
    _require(identity_count > 0, "Metadata contains no identities")
    _require(len(set(identities["ids"])) == identity_count, "Identity IDs must be unique")
    _require(len(identities.get("card_names", [])) == identity_count, "Identity column length mismatch: card_names")
    records = metadata.get("records", {})
    for key in ("identity_indexes", "scryfall_ids", "face_names", "face_indexes", "image_versions"):
        _require(len(records.get(key, [])) == count, f"Record column length mismatch: {key}")
    identity_indexes = records["identity_indexes"]
    _require(all(isinstance(index, int) and 0 <= index < identity_count for index in identity_indexes), "Invalid identity index")
    _require(all(isinstance(value, str) and value for value in identities["card_names"]), "Invalid card name")
    _require(all(isinstance(value, str) and value for value in identities["ids"]), "Invalid identity ID")
    _require(
        all(not value.startswith(PRINTING_IDENTITY_PREFIX) or len(value) > len(PRINTING_IDENTITY_PREFIX)
            for value in identities["ids"]),
        "Invalid printing identity",
    )
    _require(all(isinstance(value, str) and value for value in records["scryfall_ids"]), "Invalid Scryfall ID")
    _require(all(isinstance(value, str) and value for value in records["face_names"]), "Invalid face name")
    _require(all(isinstance(value, int) and value >= 0 for value in records["face_indexes"]), "Invalid face index")
    _require(all(isinstance(value, int) and value > 0 for value in records["image_versions"]), "Invalid image version")

    source_path = directory / "mtg_embeddings.npy"
    if validate_source and source_path.exists():
        source = np.load(source_path, mmap_mode="r")
        _require(tuple(source.shape) == (count, dimension), "Source embedding shape mismatch")
        for start in range(0, count, 4096):
            rows = np.asarray(source[start : start + 4096])
            _require(np.isfinite(rows).all(), "Source embeddings contain non-finite values")
            _require(np.allclose(np.linalg.norm(rows, axis=1), 1.0, atol=1e-5), "Source embeddings are not normalized")

    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate browser artifact contract v2")
    parser.add_argument("--input-dir", default="index_out")
    parser.add_argument("--skip-source", action="store_true")
    args = parser.parse_args()
    manifest = validate_artifacts(Path(args.input_dir), validate_source=not args.skip_source)
    print(f"Validated {manifest['dataset_id']} ({manifest['embeddings']['shape'][0]:,} vectors)")


if __name__ == "__main__":
    main()
