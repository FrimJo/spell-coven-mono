# MTG image database specification

## Version and identity

- Browser contract: v2 (breaking; v1 is unsupported).
- Dataset source: one persisted Scryfall `unique_artwork` bulk snapshot per build.
- Match semantics: Oracle card identity. Faces of reversible cards use the face's Oracle ID. Records with no Oracle ID use `scryfall:<scryfall_id>`.
- Model: OpenAI CLIP `ViT-B/32`, 512 dimensions, fp32, with the pinned Python revision and full-precision browser revision declared in `manifest.json`.

## Reproducibility

The download stage stores canonical bulk JSON and companion provenance containing the source URL, Scryfall update time, download time, byte length, SHA-256, card count, and snapshot ID. Image download and embedding consume that same verified snapshot; it is replaced only on explicit refresh. Record and embedding order is snapshot order followed by card-face order.

Records come from cards available on paper, excluding the `art_series` layout and `missing`/`placeholder` image statuses. Each face uses the Scryfall `large` JPEG; faces without one are skipped. After embedding, an image (compared by preprocessed pixels) shared by more than one identity is dropped; repeats within one identity are kept once.

All images use the shared preprocessing implementation: RGB conversion, 1.5 contrast, contain in a black square, bicubic 224×224 resize, and CLIP normalization. Diagnostic source vectors are finite float32 unit vectors.

The dataset ID hashes the bulk snapshot, build parameters (including limit and record-selection version), embedding device, measured runtime versions, and the embedded face list. The build manifest records measured runtime versions (CLIP commit, torch, torchvision, NumPy, Pillow, FAISS) and the byte length and SHA-256 of each output.

## Local diagnostic outputs

- `mtg_embeddings.npy`: normalized float32 `[N, 512]`.
- `mtg_cards.faiss`: cosine/IP HNSW index.
- `mtg_meta.jsonl`: aligned build metadata, including identity and face fields.
- `build_manifest.json`: provenance, coverage statistics, runtime, and output hashes.

All are written atomically. They are never deployed.

## Browser outputs

- `embeddings.i8bin`: exactly `N × 512` bytes. Each value is `round(clip(x × 127, -127, 127))`; `-128` is invalid.
- `embedding_norms.f32bin`: exactly `N × 4` bytes, little-endian float32 norms calculated after int8 dequantization.
- `metadata.json`: schema v2 columnar identities and aligned vector records.
- `manifest.json`: schema v2 source, coverage, model, runtime, preprocessing, identity semantics, quantization, shapes, URL templates, artifact names, byte lengths, and full SHA-256 values.

Metadata identities contain identity IDs and card names. Vector records contain identity indexes, Scryfall IDs, face names, face indexes, and image versions. Every record column has length N and every identity index is in range. A record's image URL is `manifest.urls.image` filled with `side` (`front` for face index 0, else `back`), `id0`/`id1` (the first two characters of the Scryfall ID), `scryfall_id`, and `image_version`. Export fails if any source URL does not match this template.

## Publication requirements

A dataset is publishable only when artifact validation passes: full (unlimited) build, coverage ≥99%, the pinned CLIP commit, and the declared preprocessing. `benchmark_results.json` must come from the browser pipeline (`engine: transformers.js`) and belong to the exact dataset and manifest hash; it records the corpus fingerprint. The approved camera corpus must contain at least 50 crops across 25 identities and achieve at least 80% top-1 and 95% top-5 identity accuracy.

Artifacts are uploaded to `datasets/v<first 16 hex of manifest SHA-256>/` with overwrite disabled and a one-year cache lifetime; the manifest is uploaded last. Existing files are verified rather than re-uploaded. Remote bytes are verified before the channel pointer is overwritten. Channel pointers are cached for 60 seconds and contain pointers only.
