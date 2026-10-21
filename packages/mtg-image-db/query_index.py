import json
import argparse
import faiss
from pathlib import Path
from build_embeddings import Embedder, load_image_rgb
from constants import DEFAULT_CONTRAST, DEFAULT_TARGET_SIZE

# --- Load FAISS + metadata ---
index = faiss.read_index("index_out/mtg_cards.faiss")
meta = [json.loads(line) for line in open("index_out/mtg_meta.jsonl", "r", encoding="utf-8")]

def embed_image(img_path: str, embedder: Embedder):
    image = load_image_rgb(Path(img_path), DEFAULT_TARGET_SIZE, DEFAULT_CONTRAST)
    if image is None:
        raise ValueError(f"Could not read query image: {img_path}")
    return embedder.encode_images([image])

if __name__ == "__main__":
    # --- CLI args ---
    ap = argparse.ArgumentParser(description="Query the MTG FAISS index with a local image")
    ap.add_argument("query_path", help="Path to query image")
    ap.add_argument("--k", type=int, default=1, help="Number of top results to return (default: 1)")
    ap.add_argument("--device", choices=["cpu", "cuda", "mps"], default=None)
    args = ap.parse_args()

    # --- Query ---
    query_path = args.query_path
    embedder = Embedder(device=args.device)
    print("Using device:", embedder.device)
    vec = embed_image(query_path, embedder)
    D, I = index.search(vec, k=args.k)

    print(f"\nTop {args.k} matches for:", query_path)
    for rank, (dist, idx) in enumerate(zip(D[0], I[0]), 1):
        m = meta[int(idx)]
        score = dist  # IndexFlatIP returns dot product (cosine for normalized vectors)
        print(f"{rank}. {m['name']} identity={m.get('identity_id')} score={score:.3f} url={m['image_url']}")
