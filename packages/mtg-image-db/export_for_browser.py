#!/usr/bin/env python3
"""Export the local diagnostic build as the browser artifact contract v2."""

import argparse
import hashlib
import json
import re
from pathlib import Path

import numpy as np

from constants import (
    BROWSER_MODEL_DTYPE,
    BROWSER_MODEL_ID,
    BROWSER_MODEL_REVISION,
    DEFAULT_CONTRAST,
    DEFAULT_TARGET_SIZE,
    EMBEDDING_DIMENSION,
    IMAGE_URL_TEMPLATE,
    PYTHON_CLIP_COMMIT,
    PYTHON_MODEL_NAME,
    QUANTIZATION_SCALE,
    SCHEMA_VERSION,
    SCRYFALL_API_CARD_TEMPLATE,
)
from helpers.atomic_io import atomic_write

BUILD_MANIFEST_VERSION = "2.1"
PRINTING_IDENTITY_PREFIX = "scryfall:"
_IMAGE_URL = re.compile(
    r"^https://cards\.scryfall\.io/large/(?P<side>front|back)/(?P<id0>[0-9a-f])/(?P<id1>[0-9a-f])/"
    r"(?P<scryfall_id>[0-9a-f-]{36})\.jpg\?(?P<image_version>\d+)$"
)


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
    quantized_norms = np.linalg.norm(quantized.astype(np.float32) / QUANTIZATION_SCALE, axis=1).astype("<f4")
    if not np.isfinite(quantized_norms).all() or np.any(quantized_norms <= 0):
        raise ValueError("Quantized embeddings produced invalid row norms")
    return quantized, quantized_norms


def identity_for(record: dict) -> str:
    """Oracle ID when Scryfall has one; otherwise the printing, marked as such."""
    if record.get("oracle_id"):
        return record["oracle_id"]
    if not record.get("scryfall_id"):
        raise ValueError("Every metadata record requires an Oracle ID or Scryfall ID")
    return f"{PRINTING_IDENTITY_PREFIX}{record['scryfall_id']}"


def image_version_for(record: dict) -> int:
    """Check the image URL is the manifest template, and return its cache-busting version."""
    match = _IMAGE_URL.match(record.get("image_url") or "")
    face_index = int(record.get("face_index", 0))
    expected_side = "front" if face_index == 0 else "back"
    if (
        match is None
        or match["scryfall_id"] != record.get("scryfall_id")
        or match["side"] != expected_side
        or match["id0"] != record["scryfall_id"][0]
        or match["id1"] != record["scryfall_id"][1]
    ):
        raise ValueError(
            f"image URL {record.get('image_url')!r} for {record.get('scryfall_id')} does not match "
            f"the manifest template {IMAGE_URL_TEMPLATE}"
        )
    return int(match["image_version"])


def compact_metadata(records: list[dict]) -> dict:
    identity_lookup: dict[str, int] = {}
    identity_ids: list[str] = []
    card_names: list[str] = []
    identity_indexes: list[int] = []
    scryfall_ids: list[str] = []
    face_names: list[str] = []
    face_indexes: list[int] = []

    for record in records:
        identity_id = identity_for(record)
        if identity_id not in identity_lookup:
            identity_lookup[identity_id] = len(identity_ids)
            identity_ids.append(identity_id)
            card_names.append(record.get("card_name") or record.get("name") or "Unknown")
        identity_indexes.append(identity_lookup[identity_id])
        scryfall_ids.append(record.get("scryfall_id"))
        face_names.append(record.get("face_name") or record.get("name") or "Unknown")
        face_indexes.append(int(record.get("face_index", 0)))

    return {
        "schema_version": SCHEMA_VERSION,
        "count": len(records),
        "identities": {"ids": identity_ids, "card_names": card_names},
        "records": {
            "identity_indexes": identity_indexes,
            "scryfall_ids": scryfall_ids,
            "face_names": face_names,
            "face_indexes": face_indexes,
        },
    }


def artifact_descriptor(path: Path) -> dict:
    return {"file": path.name, "bytes": path.stat().st_size, "sha256": sha256_file(path)}


def _load_build_manifest(input_dir: Path) -> dict:
    path = input_dir / "build_manifest.json"
    if not path.exists():
        raise FileNotFoundError("Missing build_manifest.json; run build_embeddings.py")
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("version") != BUILD_MANIFEST_VERSION or not manifest.get("dataset_id"):
        raise ValueError(
            f"Browser contract v{SCHEMA_VERSION} requires a v{BUILD_MANIFEST_VERSION} build; "
            "rebuild with build_embeddings.py from a persisted bulk snapshot"
        )
    snapshot = manifest.get("scryfall_snapshot", {})
    for key in ("kind", "download_uri", "scryfall_updated_at", "sha256"):
        if not snapshot.get(key):
            raise ValueError(f"Build manifest is missing Scryfall snapshot field: {key}")
    for key in ("embeddings", "metadata"):
        descriptor = manifest.get("outputs", {}).get(key, {})
        output_path = input_dir / descriptor.get("file", "")
        if not output_path.is_file() or sha256_file(output_path) != descriptor.get("sha256"):
            raise ValueError(f"{descriptor.get('file', key)} does not match build_manifest.json; rebuild")
    return manifest


def export_browser_contract(input_dir: Path, output_dir: Path) -> dict:
    build_manifest = _load_build_manifest(input_dir)
    vectors = np.load(input_dir / build_manifest["outputs"]["embeddings"]["file"], mmap_mode="r")
    records = load_jsonl(input_dir / build_manifest["outputs"]["metadata"]["file"])
    if len(records) != vectors.shape[0]:
        raise ValueError("Metadata count does not match embedding row count")

    quantized, quantized_norms = quantize_embeddings(vectors)
    metadata = compact_metadata(records)
    metadata["records"]["image_versions"] = [image_version_for(record) for record in records]
    output_dir.mkdir(parents=True, exist_ok=True)

    output_embeddings = output_dir / "embeddings.i8bin"
    output_norms = output_dir / "embedding_norms.f32bin"
    output_metadata = output_dir / "metadata.json"
    metadata_bytes = json.dumps(metadata, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    for path, data in (
        (output_embeddings, quantized.tobytes(order="C")),
        (output_norms, quantized_norms.tobytes(order="C")),
        (output_metadata, metadata_bytes),
    ):
        if not atomic_write(path, data):
            raise OSError(f"Failed to write {path}")

    snapshot = build_manifest["scryfall_snapshot"]
    parameters = build_manifest.get("parameters", {})
    statistics = build_manifest.get("statistics", {})
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "dataset_id": build_manifest["dataset_id"],
        "created_at": build_manifest["timestamp"],
        "source": {
            "provider": "scryfall",
            "bulk_kind": snapshot["kind"],
            "bulk_updated_at": snapshot["scryfall_updated_at"],
            "bulk_sha256": snapshot["sha256"],
            "bulk_download_uri": snapshot["download_uri"],
        },
        "coverage": {
            "limit": parameters.get("limit"),
            "total_records": statistics.get("total_records"),
            "coverage": statistics.get("coverage"),
            "ambiguous_images_dropped": statistics.get("ambiguous_images_dropped"),
            "duplicate_images_dropped": statistics.get("duplicate_images_dropped"),
        },
        "model": {
            "python_name": PYTHON_MODEL_NAME,
            "python_clip_commit": PYTHON_CLIP_COMMIT,
            "browser_model_id": BROWSER_MODEL_ID,
            "browser_model_revision": BROWSER_MODEL_REVISION,
            "browser_model_dtype": BROWSER_MODEL_DTYPE,
            "embedding_dimension": EMBEDDING_DIMENSION,
        },
        "runtime": build_manifest.get("runtime", {}),
        "preprocessing": {
            "color_mode": "RGB",
            "contrast": parameters.get("contrast", DEFAULT_CONTRAST),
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
        "urls": {"image": IMAGE_URL_TEMPLATE, "scryfall_api_card": SCRYFALL_API_CARD_TEMPLATE},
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
    parser = argparse.ArgumentParser(description=f"Export browser artifact contract v{SCHEMA_VERSION}")
    parser.add_argument("--input-dir", default="index_out")
    parser.add_argument("--output-dir", default="index_out")
    args = parser.parse_args()
    export_browser_contract(Path(args.input_dir), Path(args.output_dir))


if __name__ == "__main__":
    main()
