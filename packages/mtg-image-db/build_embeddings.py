#!/usr/bin/env python3
"""
Embed the cached images of one persisted Scryfall snapshot.
Step 2 of the build: run after download_images.py.
"""
import argparse
import hashlib
import io
import json
import os
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator, List, Optional

import numpy as np
from tqdm import tqdm

sys.path.insert(0, str(Path(__file__).parent))
from constants import (
    DEFAULT_BULK_KIND,
    DEFAULT_CONTRAST,
    DEFAULT_TARGET_SIZE,
    MIN_COVERAGE,
    PYTHON_CLIP_COMMIT,
    PYTHON_MODEL_NAME,
)
from helpers import atomic_write, safe_percentage, validate_args
from preprocessing import load_preprocessed_image
from scryfall_data import build_records, load_bulk_snapshot, safe_image_filename

# Bump when record selection or deduplication changes what a snapshot produces.
RECORD_SELECTION_VERSION = 2


# ------------------------- Embeddings -------------------------

def _installed_clip_commit() -> Optional[str]:
    from importlib import metadata

    try:
        direct_url = metadata.distribution("clip").read_text("direct_url.json")
    except metadata.PackageNotFoundError:
        return None
    if not direct_url:
        return None
    return json.loads(direct_url).get("vcs_info", {}).get("commit_id")


def runtime_provenance() -> dict:
    """Measured versions of everything that shapes the vectors."""
    from importlib import metadata

    def version(name: str) -> Optional[str]:
        try:
            return metadata.version(name)
        except metadata.PackageNotFoundError:
            return None

    return {
        "python": sys.version.split()[0],
        "clip_commit": _installed_clip_commit(),
        "torch": version("torch"),
        "torchvision": version("torchvision"),
        "numpy": version("numpy"),
        "pillow": version("Pillow"),
        "faiss": version("faiss-cpu") or version("faiss-gpu") or version("faiss"),
    }


class Embedder:
    def __init__(self, device: Optional[str] = None):
        import clip
        import torch

        self._torch = torch
        if device is not None:
            if device not in {"cpu", "cuda", "mps"}:
                raise ValueError("device must be one of: cpu, cuda, mps")
            if device == "cuda" and not torch.cuda.is_available():
                raise RuntimeError("CUDA was requested but is unavailable")
            if device == "mps" and not torch.backends.mps.is_available():
                raise RuntimeError("MPS was requested but is unavailable")
            self.device = device
        elif torch.backends.mps.is_available():
            self.device = "mps"
        elif torch.cuda.is_available():
            self.device = "cuda"
        else:
            self.device = "cpu"
        model, self.preprocess = clip.load(PYTHON_MODEL_NAME, device=self.device)
        # clip.load keeps fp16 weights on GPUs; the browser model is fp32, so match it everywhere.
        self.model = model.float().eval()
        self.embedding_dim = self.model.visual.output_dim
        self.runtime = runtime_provenance()

    def encode_images(self, images: List) -> np.ndarray:
        if not images:
            return np.zeros((0, self.embedding_dim), dtype="float32")
        torch = self._torch
        with torch.no_grad():
            batch = torch.stack([self.preprocess(image) for image in images]).to(self.device)
            features = self.model.encode_image(batch).float()
            features = features / features.norm(dim=-1, keepdim=True)
            return features.cpu().numpy().astype("float32")


# ------------------------- Build -------------------------

def _load_entry(entry):
    index, path = entry
    image = load_preprocessed_image(path)
    if image is None:
        return index, None, None
    return index, image, hashlib.sha256(image.tobytes()).hexdigest()


def _iter_loaded_batches(entries, batch_size: int, workers: int) -> Iterator[list]:
    """Decode the next batch while the current one is being embedded."""
    chunks = [entries[start:start + batch_size] for start in range(0, len(entries), batch_size)]
    with ThreadPoolExecutor(max_workers=workers) as executor:
        upcoming = [executor.submit(_load_entry, entry) for entry in chunks[0]] if chunks else []
        for position in range(len(chunks)):
            current = upcoming
            following = chunks[position + 1] if position + 1 < len(chunks) else []
            upcoming = [executor.submit(_load_entry, entry) for entry in following]
            yield [future.result() for future in current]


def _select_unique_images(records: list, input_hashes: dict) -> tuple[list, int, int]:
    """Keep one row per distinct image; drop images shared by different identities.

    An image shared across identities (e.g. Scryfall's "reverse face not yet
    available" placeholder) cannot identify a card, so every row using it goes.
    """
    identities_by_hash: dict[str, set] = {}
    for index, digest in input_hashes.items():
        identities_by_hash.setdefault(digest, set()).add(records[index]["identity_id"])

    kept, seen = [], set()
    ambiguous = duplicates = 0
    for index in sorted(input_hashes):
        digest = input_hashes[index]
        if len(identities_by_hash[digest]) > 1:
            ambiguous += 1
        elif digest in seen:
            duplicates += 1
        else:
            seen.add(digest)
            kept.append(index)
    return kept, ambiguous, duplicates


def _report(title: str, rows: list, describe) -> None:
    if not rows:
        return
    print(f"⚠️  {title}: {len(rows):,}")
    for row in rows[:10]:
        print(f"     - {describe(row)}")
    if len(rows) > 10:
        print(f"     ... and {len(rows) - 10:,} more")


def _write_faiss_index(vectors: np.ndarray, path: Path, hnsw_m: int, ef_construction: int) -> None:
    import faiss

    hnsw_index = faiss.IndexHNSWFlat(vectors.shape[1], hnsw_m, faiss.METRIC_INNER_PRODUCT)
    hnsw_index.hnsw.efConstruction = ef_construction
    index = faiss.IndexIDMap(hnsw_index)
    index.add_with_ids(vectors, np.arange(vectors.shape[0]).astype("int64"))
    handle, temp_name = tempfile.mkstemp(dir=path.parent, suffix=".part")
    os.close(handle)
    try:
        faiss.write_index(index, temp_name)
        os.replace(temp_name, path)
    finally:
        if os.path.exists(temp_name):
            os.unlink(temp_name)


def _write_output(path: Path, data: bytes) -> dict:
    if not atomic_write(path, data):
        raise OSError(f"Failed to write {path}")
    return {"file": path.name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def build_embeddings_from_cache(
    kind: str,
    out_dir: Path,
    cache_dir: Path,
    bulk_dir: Path,
    limit: Optional[int] = None,
    batch_size: int = 256,
    hnsw_m: int = 32,
    hnsw_ef_construction: int = 200,
    device: Optional[str] = None,
    min_coverage: float = MIN_COVERAGE,
    embedder=None,
    write_faiss: bool = True,
) -> dict:
    """Embed one snapshot's cached images; write nothing unless coverage passes."""
    build_start_time = time.time()
    if not cache_dir.exists():
        raise SystemExit(f"Cache directory {cache_dir} does not exist. Run download_images.py first.")

    print(f"Loading persisted Scryfall bulk '{kind}'...")
    cards, bulk_snapshot = load_bulk_snapshot(bulk_dir, kind)
    records = build_records(cards)
    if limit:
        records = records[:limit]
        print(f"Limited to {limit} faces (diagnostic build; not publishable)")
    if not records:
        raise SystemExit("ERROR: No records to embed.")
    print(f"Cards in bulk file: {len(cards):,}; faces to embed: {len(records):,}")

    missing, entries = [], []
    for index, record in enumerate(records):
        path = cache_dir / safe_image_filename(record["image_url"])
        if path.exists() and path.stat().st_size > 0:
            entries.append((index, path))
        else:
            missing.append(index)

    if embedder is None:
        print("Initializing CLIP model...")
        embedder = Embedder(device=device)
    print(f"Using device: {embedder.device}")

    vectors = np.zeros((len(records), embedder.embedding_dim), dtype="float32")
    input_hashes: dict[int, str] = {}
    invalid: list[int] = []
    workers = max(1, min(8, os.cpu_count() or 1))
    with tqdm(total=len(entries), desc="Embedding images", unit="img") as progress:
        for loaded in _iter_loaded_batches(entries, batch_size, workers):
            good = [(index, image, digest) for index, image, digest in loaded if image is not None]
            invalid.extend(index for index, image, _ in loaded if image is None)
            encoded = embedder.encode_images([image for _, image, _ in good])
            for row, (index, _, digest) in enumerate(good):
                vectors[index] = encoded[row]
                input_hashes[index] = digest
            progress.update(len(loaded))

    describe = lambda i: f"{records[i].get('name')} ({records[i].get('scryfall_id')}) {records[i]['image_url']}"
    _report("Images missing from cache (rerun download_images.py)", missing, describe)
    _report("Images that failed to decode (delete them and rerun download_images.py)", invalid, describe)

    failed = len(missing) + len(invalid)
    coverage = (len(records) - failed) / len(records)
    if coverage < min_coverage:
        raise SystemExit(
            f"ERROR: Only {coverage:.2%} of faces embedded; at least {min_coverage:.2%} required. "
            "Nothing was written."
        )

    kept, ambiguous, duplicates = _select_unique_images(records, input_hashes)
    if not kept:
        raise SystemExit("ERROR: No usable images to embed.")
    X = vectors[kept]
    meta = [records[i] for i in kept]
    norms = np.linalg.norm(X, axis=1)
    if not np.isfinite(X).all() or np.any(norms == 0):
        raise SystemExit("ERROR: Embedder produced non-finite or zero vectors.")
    X = (X / norms[:, np.newaxis]).astype("float32")
    print(f"Embedded {X.shape[0]:,} unique images ({ambiguous:,} ambiguous and {duplicates:,} duplicate rows dropped)")

    parameters = {
        "kind": kind,
        "limit": limit,
        "target_size": DEFAULT_TARGET_SIZE,
        "contrast": DEFAULT_CONTRAST,
        "model_name": PYTHON_MODEL_NAME,
        "python_clip_commit": PYTHON_CLIP_COMMIT,
        "record_selection_version": RECORD_SELECTION_VERSION,
        "min_coverage": min_coverage,
    }
    fingerprint = json.dumps(
        {
            "bulk_sha256": bulk_snapshot["sha256"],
            "parameters": parameters,
            # Different devices or library versions give slightly different vectors.
            "device": embedder.device,
            "runtime": embedder.runtime,
            "faces": [m["face_id"] for m in meta],
        },
        sort_keys=True,
    ).encode("utf-8")
    dataset_id = f"scryfall-{kind}-{hashlib.sha256(fingerprint).hexdigest()[:16]}"

    out_dir.mkdir(parents=True, exist_ok=True)
    # Outputs are replaced one by one; drop the old manifest first so a failure
    # part-way leaves an unusable build rather than one that looks complete.
    (out_dir / "build_manifest.json").unlink(missing_ok=True)
    npy_buffer = io.BytesIO()
    np.save(npy_buffer, X)
    outputs = {
        "embeddings": _write_output(out_dir / "mtg_embeddings.npy", npy_buffer.getvalue()),
        "metadata": _write_output(
            out_dir / "mtg_meta.jsonl",
            "".join(json.dumps(m, ensure_ascii=False) + "\n" for m in meta).encode("utf-8"),
        ),
    }
    if write_faiss:
        faiss_path = out_dir / "mtg_cards.faiss"
        _write_faiss_index(X, faiss_path, hnsw_m, hnsw_ef_construction)
        outputs["faiss_index"] = {"file": faiss_path.name, "bytes": faiss_path.stat().st_size}

    manifest = {
        "version": "2.1",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "dataset_id": dataset_id,
        "scryfall_snapshot": bulk_snapshot,
        "build_duration_seconds": round(time.time() - build_start_time, 2),
        "parameters": {
            **parameters,
            "batch_size": batch_size,
            "hnsw_m": hnsw_m,
            "hnsw_ef_construction": hnsw_ef_construction,
            "device": embedder.device,
        },
        "runtime": embedder.runtime,
        "statistics": {
            "total_records": len(records),
            "missing_from_cache": len(missing),
            "decode_failures": len(invalid),
            "coverage": round(coverage, 6),
            "ambiguous_images_dropped": ambiguous,
            "duplicate_images_dropped": duplicates,
            "embedded_vectors": int(X.shape[0]),
        },
        "outputs": outputs,
    }
    _write_output(out_dir / "build_manifest.json", json.dumps(manifest, indent=2).encode("utf-8"))

    if embedder.runtime.get("clip_commit") != PYTHON_CLIP_COMMIT:
        print(
            f"⚠️  Installed CLIP commit {embedder.runtime.get('clip_commit')} is not the pinned "
            f"{PYTHON_CLIP_COMMIT}; validation will reject this build. Recreate the Conda env."
        )
    print("\n=== Build Summary ===")
    print(f"Faces: {len(records):,}  coverage: {safe_percentage(len(records) - failed, len(records))}")
    print(f"Vectors: {X.shape[0]:,}  dataset: {dataset_id}")
    print(f"Output directory: {out_dir}\nNext step: make export")
    return manifest


def main():
    ap = argparse.ArgumentParser(description="Embed cached images (Step 2 of 2)")
    ap.add_argument("--kind", default=DEFAULT_BULK_KIND,
                    choices=["unique_artwork", "default_cards", "all_cards"],
                    help="Which Scryfall bulk to use.")
    ap.add_argument("--out", default="index_out", help="Directory to write index + metadata.")
    ap.add_argument("--cache", default="image_cache", help="Directory with cached images.")
    ap.add_argument("--bulk-dir", default="bulk_data",
                    help="Directory containing the persisted Scryfall bulk snapshot.")
    ap.add_argument("--limit", type=int, default=None,
                    help="Limit number of faces (diagnostic only; such builds cannot be published).")
    ap.add_argument("--batch", type=int, default=256, help="Embedding batch size (default: 256).")
    ap.add_argument("--hnsw-m", type=int, default=32, help="HNSW M for the diagnostic FAISS index.")
    ap.add_argument("--hnsw-ef-construction", type=int, default=200,
                    help="HNSW efConstruction for the diagnostic FAISS index.")
    ap.add_argument("--min-coverage", type=float, default=MIN_COVERAGE,
                    help=f"Minimum fraction of faces that must embed (default: {MIN_COVERAGE}).")
    ap.add_argument("--device", choices=["cpu", "cuda", "mps"], default=None,
                    help="Embedding device. Auto-detected when omitted.")
    args = ap.parse_args()
    validate_args(args)

    build_embeddings_from_cache(
        kind=args.kind,
        out_dir=Path(args.out),
        cache_dir=Path(args.cache),
        bulk_dir=Path(args.bulk_dir),
        limit=args.limit,
        batch_size=args.batch,
        hnsw_m=args.hnsw_m,
        hnsw_ef_construction=args.hnsw_ef_construction,
        device=args.device,
        min_coverage=args.min_coverage,
    )


if __name__ == "__main__":
    main()
