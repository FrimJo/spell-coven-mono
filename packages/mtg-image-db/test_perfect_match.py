#!/usr/bin/env python3
"""
Diagnostic: an indexed card's own cached image must come back as its top-1 row.

Checks that embedding is deterministic and that rows, metadata, and the FAISS
index line up.

Usage:
    python test_perfect_match.py [--row N] [--index-dir index_out] [--cache image_cache]
"""
import argparse
import json
import random
import sys
from pathlib import Path

from build_embeddings import Embedder
from preprocessing import load_preprocessed_image
from scryfall_data import safe_image_filename

THRESHOLD = 0.99


def check_row(row: int, records: list, index, embedder: Embedder, cache_dir: Path) -> bool:
    record = records[row]
    image_path = cache_dir / safe_image_filename(record["image_url"])
    image = load_preprocessed_image(image_path)
    if image is None:
        print(f"❌ Could not load cached image for row {row}: {image_path}")
        return False
    scores, rows = index.search(embedder.encode_images([image]), k=5)
    top_row, top_score = int(rows[0][0]), float(scores[0][0])
    print(f"Query row {row}: {record['name']} ({record['scryfall_id']})")
    for rank, (score, match) in enumerate(zip(scores[0], rows[0]), 1):
        if match < 0:  # FAISS pads with -1 when the index has fewer than 5 vectors
            break
        print(f"  {rank}. row {int(match)} {records[int(match)]['name']} score={score:.6f}")
    if top_row != row or top_score < THRESHOLD:
        print(f"❌ FAIL: expected row {row} with score >= {THRESHOLD}")
        return False
    print("✅ PASS")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--row", type=int, default=None, help="Metadata row to query (default: random)")
    parser.add_argument("--index-dir", type=Path, default=Path("index_out"))
    parser.add_argument("--cache", type=Path, default=Path("image_cache"))
    parser.add_argument("--device", choices=["cpu", "cuda", "mps"], default=None)
    args = parser.parse_args()

    import faiss

    index_path = args.index_dir / "mtg_cards.faiss"
    meta_path = args.index_dir / "mtg_meta.jsonl"
    if not index_path.exists() or not meta_path.exists():
        print(f"❌ Missing {index_path} or {meta_path}; run make embed first")
        return 1
    with meta_path.open(encoding="utf-8") as handle:
        records = [json.loads(line) for line in handle if line.strip()]
    index = faiss.read_index(str(index_path))
    if index.ntotal != len(records):
        print(f"❌ Index has {index.ntotal} vectors but metadata has {len(records)} rows")
        return 1
    row = args.row if args.row is not None else random.randrange(len(records))
    return 0 if check_row(row, records, index, Embedder(device=args.device), args.cache) else 1


if __name__ == "__main__":
    sys.exit(main())
