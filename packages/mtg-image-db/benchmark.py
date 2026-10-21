#!/usr/bin/env python3
"""Run the publication-gating benchmark over approved webcam card crops."""

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from build_embeddings import Embedder, load_image_rgb
from constants import QUANTIZATION_SCALE
from export_for_browser import sha256_file
from helpers.atomic_io import atomic_write
from validate_artifacts import validate_artifacts


def _top_identity_indexes(
    scores: np.ndarray,
    vector_identity_indexes: np.ndarray,
    identity_count: int,
    k: int,
) -> list[int]:
    best_by_identity = np.full(identity_count, -np.inf, dtype=np.float32)
    np.maximum.at(best_by_identity, vector_identity_indexes, scores)
    top_count = min(k, identity_count)
    candidates = np.argpartition(best_by_identity, -top_count)[-top_count:]
    return [int(index) for index in candidates[np.argsort(best_by_identity[candidates])[::-1]]]


def run_benchmark(
    input_dir: Path,
    corpus_manifest: Path,
    minimum_samples: int = 50,
    minimum_identities: int = 25,
    top1_gate: float = 0.80,
    top5_gate: float = 0.95,
    device: str | None = None,
) -> dict:
    artifact_manifest = validate_artifacts(input_dir)
    if not corpus_manifest.exists():
        raise FileNotFoundError(
            f"Approved camera corpus manifest is missing: {corpus_manifest}. "
            "See benchmarks/camera/README.md."
        )
    corpus = json.loads(corpus_manifest.read_text(encoding="utf-8"))
    if corpus.get("schema_version") != 1:
        raise ValueError("Unsupported camera corpus schema version")
    samples = corpus.get("samples", [])
    if not all(
        isinstance(sample, dict)
        and isinstance(sample.get("file"), str)
        and isinstance(sample.get("identity_id"), str)
        for sample in samples
    ):
        raise ValueError("Every camera sample requires string file and identity_id fields")
    expected_identities = {sample["identity_id"] for sample in samples}
    if len(samples) < minimum_samples or len(expected_identities) < minimum_identities:
        raise ValueError(
            f"Camera corpus requires at least {minimum_samples} samples across {minimum_identities} identities"
        )

    count, dimension = artifact_manifest["embeddings"]["shape"]
    metadata_path = input_dir / artifact_manifest["artifacts"]["metadata"]["file"]
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    identity_ids = metadata["identities"]["ids"]
    identity_lookup = {identity_id: index for index, identity_id in enumerate(identity_ids)}
    vector_identity_indexes = np.asarray(metadata["records"]["identity_indexes"], dtype=np.int32)
    embeddings = np.memmap(
        input_dir / artifact_manifest["artifacts"]["embeddings"]["file"],
        dtype=np.int8,
        mode="r",
        shape=(count, dimension),
    )
    row_norms = np.fromfile(
        input_dir / artifact_manifest["artifacts"]["embedding_norms"]["file"], dtype="<f4"
    )
    embedder = Embedder(device=device)
    top1_hits = 0
    top5_hits = 0
    failures = []
    base_dir = corpus_manifest.parent
    preprocessing = artifact_manifest["preprocessing"]

    for sample in samples:
        image_path = (base_dir / sample["file"]).resolve()
        if not image_path.is_relative_to(base_dir.resolve()):
            raise ValueError(
                f"Benchmark image escapes the corpus directory: {sample['file']}"
            )
        image = load_image_rgb(
            image_path,
            target_size=preprocessing["target_size"],
            enhance_contrast=preprocessing["contrast"],
        )
        if image is None:
            raise ValueError(f"Invalid benchmark image: {image_path}")
        query = embedder.encode_images([image])[0]
        scores = np.empty(count, dtype=np.float32)
        for start in range(0, count, 4096):
            stop = min(start + 4096, count)
            block = embeddings[start:stop].astype(np.float32)
            scores[start:stop] = (block @ query) / (QUANTIZATION_SCALE * row_norms[start:stop])
        top = _top_identity_indexes(scores, vector_identity_indexes, len(identity_ids), 5)
        expected_index = identity_lookup.get(sample["identity_id"])
        if expected_index is None:
            raise ValueError(f"Benchmark identity is absent from dataset: {sample['identity_id']}")
        if top and top[0] == expected_index:
            top1_hits += 1
        if expected_index in top:
            top5_hits += 1
        else:
            failures.append({"file": sample["file"], "expected": sample["identity_id"]})

    top1 = top1_hits / len(samples)
    top5 = top5_hits / len(samples)
    passed = top1 >= top1_gate and top5 >= top5_gate
    result = {
        "schema_version": 1,
        "dataset_id": artifact_manifest["dataset_id"],
        "manifest_sha256": sha256_file(input_dir / "manifest.json"),
        "corpus": str(corpus_manifest),
        "run_at": datetime.now(timezone.utc).isoformat(),
        "sample_count": len(samples),
        "identity_count": len(expected_identities),
        "top1": top1,
        "top5": top5,
        "gates": {"top1": top1_gate, "top5": top5_gate},
        "passed": passed,
        "failures": failures,
    }
    encoded = json.dumps(result, indent=2, sort_keys=True).encode("utf-8")
    if not atomic_write(input_dir / "benchmark_results.json", encoded):
        raise OSError("Failed to write benchmark_results.json")
    print(f"Camera benchmark: top-1 {top1:.1%}, top-5 {top5:.1%}")
    if not passed:
        raise SystemExit("Benchmark gates failed; dataset cannot be published")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark browser retrieval against approved camera crops")
    parser.add_argument("--input-dir", default="index_out")
    parser.add_argument("--corpus", default="benchmarks/camera/manifest.json")
    parser.add_argument("--device", choices=["cpu", "cuda", "mps"], default=None)
    args = parser.parse_args()
    run_benchmark(Path(args.input_dir), Path(args.corpus), device=args.device)


if __name__ == "__main__":
    main()
