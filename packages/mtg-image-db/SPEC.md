# MTG image database specification

## Version and identity

- Browser contract: v2 (breaking; v1 is unsupported).
- Dataset source: one persisted Scryfall `unique_artwork` bulk snapshot per build.
- Match semantics: Oracle card identity; `scryfall_id` is the fallback for records without `oracle_id`.
- Model: OpenAI CLIP `ViT-B/32`, 512 dimensions, with the pinned Python revision and full-precision browser revision declared in `manifest.json`.

## Reproducibility

The download stage stores canonical bulk JSON and companion provenance containing the source URL, Scryfall update time, download time, byte length, SHA-256, card count, and dataset ID. Image download and embedding generation must consume that same verified snapshot. Record and embedding order is snapshot order followed by card-face order.

All images use the shared preprocessing implementation: RGB conversion, 1.5 contrast, contain in a black square, bicubic 224×224 resize, and CLIP normalization. Diagnostic source vectors are finite float32 unit vectors.

## Local diagnostic outputs

- `mtg_embeddings.npy`: normalized float32 `[N, 512]`.
- `mtg_cards.faiss`: cosine/IP HNSW index.
- `mtg_meta.jsonl`: aligned build metadata, including identity and face fields.
- `build_manifest.json`: local build provenance and statistics.

These files are never deployed.

## Browser outputs

- `embeddings.i8bin`: exactly `N × 512` bytes. Each value is `round(clip(x × 127, -127, 127))`; `-128` is invalid.
- `embedding_norms.f32bin`: exactly `N × 4` bytes, little-endian float32 norms calculated after int8 dequantization.
- `metadata.json`: schema v2 columnar identities and aligned vector records.
- `manifest.json`: schema v2 source, model, preprocessing, identity semantics, quantization, shapes, artifact names, byte lengths, and full SHA-256 values.

Metadata identities contain identity IDs, nullable Oracle IDs, and card names. Vector records contain identity indexes, Scryfall IDs, face names/indexes, image URLs, and Scryfall URIs. Every record column has length N and every identity index is in range.

## Publication requirements

A dataset is publishable only when artifact validation passes and `benchmark_results.json` belongs to the exact dataset and manifest hash. The approved camera corpus must contain at least 50 crops across 25 identities and achieve at least 80% top-1 and 95% top-5 identity accuracy.

Artifacts are uploaded to immutable digest-bearing snapshot paths with overwrite disabled. Remote bytes are verified before the channel pointer is overwritten. Mutable channels contain pointers only and never duplicate artifact files.
