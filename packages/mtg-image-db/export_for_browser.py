#!/usr/bin/env python3
"""Export the local diagnostic index as the browser artifact contract v2."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

from constants import (
    BROWSER_MODEL_ID,
    BROWSER_MODEL_REVISION,
    BROWSER_MODEL_DTYPE,
    DEFAULT_CONTRAST,
    DEFAULT_TARGET_SIZE,
    EMBEDDING_DIMENSION,
    PYTHON_CLIP_COMMIT,
    PYTHON_MODEL_NAME,
    QUANTIZATION_SCALE,
    SCHEMA_VERSION,
)
from helpers.atomic_io import atomic_write


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_jsonl(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def quantize_embeddings(vectors: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    if vectors.ndim != 2 or vectors.shape[1] != EMBEDDING_DIMENSION:
        raise ValueError(f"Expected embeddings with shape [N, {EMBEDDING_DIMENSION}]")
    if not np.isfinite(vectors).all():
        raise ValueError("Source embeddings contain non-finite values")
    norms = np.linalg.norm(vectors, axis=1)
    if not np.allclose(norms, 1.0, atol=1e-5):
        raise ValueError("Source embeddings must be L2-normalized before export")

    quantized = np.clip(np.rint(vectors * QUANTIZATION_SCALE), -127, 127).astype(np.int8)
    quantized_norms = np.linalg.norm(
        quantized.astype(np.float32) / QUANTIZATION_SCALE,
        axis=1,
    ).astype("<f4")
    if not np.isfinite(quantized_norms).all() or np.any(quantized_norms <= 0):
        raise ValueError("Quantized embeddings produced invalid row norms")
    return quantized, quantized_norms


def compact_metadata(records: list[dict]) -> dict:
    identity_lookup: dict[str, int] = {}
    identity_ids: list[str] = []
    oracle_ids: list[str | None] = []
    card_names: list[str] = []

    identity_indexes: list[int] = []
    scryfall_ids: list[str | None] = []
    face_names: list[str] = []
    face_indexes: list[int] = []
    image_urls: list[str | None] = []
    scryfall_uris: list[str | None] = []

    for record in records:
        scryfall_id = record.get("scryfall_id")
        identity_id = record.get("identity_id") or record.get("oracle_id") or scryfall_id
        if not identity_id:
            raise ValueError("Every metadata record requires an Oracle ID or Scryfall ID")
        if identity_id not in identity_lookup:
            identity_lookup[identity_id] = len(identity_ids)
            identity_ids.append(identity_id)
            oracle_ids.append(record.get("oracle_id"))
            card_names.append(record.get("card_name") or record.get("name") or "Unknown")

        identity_indexes.append(identity_lookup[identity_id])
        scryfall_ids.append(scryfall_id)
        face_names.append(record.get("face_name") or record.get("name") or "Unknown")
        face_indexes.append(int(record.get("face_index", 0)))
        image_urls.append(record.get("image_url"))
        scryfall_uris.append(record.get("scryfall_uri"))

    return {
        "schema_version": SCHEMA_VERSION,
        "count": len(records),
        "identities": {
            "ids": identity_ids,
            "oracle_ids": oracle_ids,
            "card_names": card_names,
        },
        "records": {
            "identity_indexes": identity_indexes,
            "scryfall_ids": scryfall_ids,
            "face_names": face_names,
            "face_indexes": face_indexes,
            "image_urls": image_urls,
            "scryfall_uris": scryfall_uris,
        },
    }


def artifact_descriptor(path: Path) -> dict:
    return {
        "file": path.name,
        "bytes": path.stat().st_size,
        "sha256": sha256_file(path),
    }


def export_browser_contract(input_dir: Path, output_dir: Path) -> dict:
    embeddings_path = input_dir / "mtg_embeddings.npy"
    metadata_path = input_dir / "mtg_meta.jsonl"
    build_manifest_path = input_dir / "build_manifest.json"
    if not embeddings_path.exists() or not metadata_path.exists():
        raise FileNotFoundError("Run build_embeddings.py before exporting browser artifacts")

    vectors = np.load(embeddings_path, mmap_mode="r")
    records = load_jsonl(metadata_path)
    if len(records) != vectors.shape[0]:
        raise ValueError("Metadata count does not match embedding row count")
    if not build_manifest_path.exists():
        raise FileNotFoundError("Missing build_manifest.json from the reproducible v2 build")
    build_manifest = json.loads(build_manifest_path.read_text(encoding="utf-8"))
    snapshot = build_manifest.get("scryfall_snapshot", {})
    if (
        build_manifest.get("version") != "2.0"
        or not build_manifest.get("dataset_id")
        or not build_manifest.get("timestamp")
    ):
        raise ValueError("Browser contract v2 requires a v2 diagnostic build; rebuild from a persisted bulk snapshot")
    for key in ("kind", "download_uri", "scryfall_updated_at", "sha256", "dataset_id"):
        if not snapshot.get(key):
            raise ValueError(f"Build manifest is missing Scryfall snapshot field: {key}")

    quantized, quantized_norms = quantize_embeddings(vectors)
    metadata = compact_metadata(records)
    output_dir.mkdir(parents=True, exist_ok=True)

    output_embeddings = output_dir / "embeddings.i8bin"
    output_norms = output_dir / "embedding_norms.f32bin"
    output_metadata = output_dir / "metadata.json"
    if not atomic_write(output_embeddings, quantized.tobytes(order="C")):
        raise OSError(f"Failed to write {output_embeddings}")
    if not atomic_write(output_norms, quantized_norms.tobytes(order="C")):
        raise OSError(f"Failed to write {output_norms}")
    metadata_bytes = json.dumps(metadata, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if not atomic_write(output_metadata, metadata_bytes):
        raise OSError(f"Failed to write {output_metadata}")

    dataset_id = build_manifest["dataset_id"]
    parameters = build_manifest.get("parameters", {})
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "dataset_id": dataset_id,
        "created_at": build_manifest["timestamp"],
        "source": {
            "provider": "scryfall",
            "bulk_kind": snapshot["kind"],
            "bulk_updated_at": snapshot["scryfall_updated_at"],
            "bulk_sha256": snapshot["sha256"],
            "bulk_download_uri": snapshot["download_uri"],
        },
        "model": {
            "python_name": PYTHON_MODEL_NAME,
            "python_clip_commit": PYTHON_CLIP_COMMIT,
            "browser_model_id": BROWSER_MODEL_ID,
            "browser_model_revision": BROWSER_MODEL_REVISION,
            "browser_model_dtype": BROWSER_MODEL_DTYPE,
            "embedding_dimension": EMBEDDING_DIMENSION,
        },
        "preprocessing": {
            "color_mode": "RGB",
            "contrast": parameters.get("enhance_contrast", DEFAULT_CONTRAST),
            "fit": "contain",
            "pad_rgb": [0, 0, 0],
            "target_size": parameters.get("target_size", DEFAULT_TARGET_SIZE),
            "resample": "bicubic",
        },
        "embeddings": {
            "shape": [int(vectors.shape[0]), int(vectors.shape[1])],
            "dtype": "int8",
            "scale_factor": QUANTIZATION_SCALE,
            "row_major": True,
            "normalized_before_quantization": True,
        },
        "identity_semantics": "oracle_card",
        "artifacts": {
            "embeddings": artifact_descriptor(output_embeddings),
            "embedding_norms": artifact_descriptor(output_norms),
            "metadata": artifact_descriptor(output_metadata),
        },
    }
    manifest_path = output_dir / "manifest.json"
    manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8")
    if not atomic_write(manifest_path, manifest_bytes):
        raise OSError(f"Failed to write {manifest_path}")
    print(f"Exported browser contract v{SCHEMA_VERSION} for {vectors.shape[0]:,} vectors")
    for descriptor in manifest["artifacts"].values():
        print(f"  {descriptor['file']}: {descriptor['bytes'] / 1e6:.1f} MB")
    print(f"  manifest.json: {manifest_path.stat().st_size / 1e3:.1f} KB")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Export browser artifact contract v2")
    parser.add_argument("--input-dir", default="index_out")
    parser.add_argument("--output-dir", default="index_out")
    args = parser.parse_args()
    export_browser_contract(Path(args.input_dir), Path(args.output_dir))


if __name__ == "__main__":
    main()
