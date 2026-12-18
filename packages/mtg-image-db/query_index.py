#!/usr/bin/env python3
"""Query the local diagnostic FAISS index with an image file."""
import argparse
import json
from pathlib import Path

from build_embeddings import Embedder
from preprocessing import load_preprocessed_image


def main() -> None:
    ap = argparse.ArgumentParser(description="Query the MTG FAISS index with a local image")
    ap.add_argument("query_path", help="Path to query image")
    ap.add_argument("--k", type=int, default=1, help="Number of top results to return (default: 1)")
    ap.add_argument("--index-dir", default="index_out", help="Directory with mtg_cards.faiss and mtg_meta.jsonl")
    ap.add_argument("--device", choices=["cpu", "cuda", "mps"], default=None)
    args = ap.parse_args()

    import faiss

    index_dir = Path(args.index_dir)
    index = faiss.read_index(str(index_dir / "mtg_cards.faiss"))
    with (index_dir / "mtg_meta.jsonl").open(encoding="utf-8") as handle:
        meta = [json.loads(line) for line in handle if line.strip()]

    image = load_preprocessed_image(Path(args.query_path))
    if image is None:
        raise SystemExit(f"Could not read query image: {args.query_path}")
    embedder = Embedder(device=args.device)
    print("Using device:", embedder.device)
    scores, rows = index.search(embedder.encode_images([image]), k=args.k)

    print(f"\nTop {args.k} matches for: {args.query_path}")
    for rank, (score, row) in enumerate(zip(scores[0], rows[0]), 1):
        if row < 0:  # FAISS pads with -1 when the index has fewer than k vectors
            break
        record = meta[int(row)]
        # Inner product of unit vectors, i.e. cosine similarity.
        print(f"{rank}. {record['name']} identity={record.get('identity_id')} score={score:.3f} url={record['image_url']}")


if __name__ == "__main__":
    main()
