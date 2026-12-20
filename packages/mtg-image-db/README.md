# MTG image database

This package builds a reproducible visual-retrieval index for identifying physical Magic: The Gathering cards by Oracle identity. It keeps NumPy/FAISS files locally for diagnostics and exports a compact, versioned contract for browser-side search.

## Supported pipeline

Create the pinned Conda environment (`make conda-cpu`, `make conda-mps`, or `make conda-gpu`), activate it, then run:

```sh
make refresh    # fetch a new Scryfall unique_artwork snapshot, cache its images, prune unused ones
make embed      # embed exactly that snapshot; create NumPy, JSONL, and FAISS diagnostics
make export     # create browser contract v2
make validate   # verify schemas, hashes, coverage, runtime pins, normalization, and alignment
```

`make download` reuses the persisted snapshot in `bulk_data/`, so rerunning it after failures fills in missing images without switching datasets. `make build` runs `download embed export validate`.

Downloads exit non-zero if any image failed. Embedding fails, writing nothing, if fewer than 99% of the snapshot's faces embed. `--limit` builds are for diagnostics and cannot be validated for publication.

Record selection keeps cards that exist on paper and have a real scan. Art-series cards and Scryfall placeholder images are excluded. An image shared by several identities (for example the "reverse face not yet available" placeholder) is dropped, and duplicate images of one identity are kept once.

The canonical preprocessing contract is RGB, 1.5 contrast, black contain-padding, bicubic resize to 224×224, then the pinned CLIP ViT-B/32 processor. Embeddings are computed in fp32 on every device. OpenAI CLIP is pinned to commit `d05afc436d78f1c48dc0dbf8e5980a9d471f35f6`; the build records the installed versions and validation rejects any other CLIP commit.

## Browser contract v2

Only these files are deployable:

| File                     | Purpose                                                                |
| ------------------------ | ---------------------------------------------------------------------- |
| `manifest.json`          | Model, preprocessing, source, coverage, runtime, URL templates, hashes |
| `embeddings.i8bin`       | Row-major `[N, 512]` signed int8 embeddings, scale 127                 |
| `embedding_norms.f32bin` | Little-endian float32 post-quantization row norms                      |
| `metadata.json`          | Columnar vector-to-Oracle-identity metadata                            |

At about 53,000 rows the int8 corpus is about 27 MB (`N × 512` bytes). Image URLs are not stored per row: build them from `manifest.urls.image` with the record's Scryfall ID, face index (0 is `front`, otherwise `back`), and image version. Browser consumers should keep the corpus as int8 and use the norm file rather than expanding every row to float32.

Consumers must read `manifest.json` first and reject unsupported schema versions, a dimension other than 512, unknown model/preprocessing revisions, or any artifact whose size/hash differs.

`scripts/browser_pipeline.mjs` is the reference browser implementation: preprocessing that matches Pillow pixel for pixel, the pinned transformers.js encoder, int8 scoring, and identity ranking.

## Diagnostics and quality gates

```sh
make test                          # unit tests (no torch, CLIP, or FAISS needed)
make query IMAGE=path/to/crop.jpg K=5
make test-perfect                  # a cached image must return its own row
make parity                        # Python vs browser pipeline on one card
make benchmark                     # publication gate, through the browser pipeline
```

- `make parity` requires identical preprocessing pixels (±1), embedding cosine ≥0.99, and the right int8 top-1 identity.
- `make benchmark` runs the approved corpus described in `benchmarks/camera/README.md` through `scripts/browser_pipeline.mjs`; publishing is blocked below 80% top-1 or 95% top-5 identity accuracy.

Card recognition promises Oracle/card identity. Artwork, set, and printing are retrieval evidence, not an exact-printing guarantee.

## Publishing

```sh
make deploy-dev
make deploy-prod
make promote-prod VERSION=v0123456789abcdef   # promote or roll back without re-uploading
```

See `DEPLOYMENT.md`. Required secret: `BLOB_READ_WRITE_TOKEN`.
