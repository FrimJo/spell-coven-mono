# MTG image database

This package builds a reproducible visual-retrieval index for identifying Magic: The Gathering cards by Oracle identity. It keeps NumPy/FAISS files locally for diagnostics and exports a compact, versioned contract for browser-side search.

## Supported pipeline

Use one of the pinned Conda environments (`environment-cpu.yml`, `environment-mps.yml`, or `environment-gpu.yml`), then run:

```sh
make download   # persist one Scryfall unique_artwork snapshot and cache its images
make embed      # consume that exact snapshot; create NumPy, JSONL, and FAISS diagnostics
make export     # create browser contract v2
make validate   # verify schemas, dimensions, hashes, normalization, and alignment
```

`make build` runs all four stages. The Scryfall snapshot lives in ignored `bulk_data/`; embedding never fetches a second, potentially different bulk dataset.

The canonical preprocessing contract is RGB, 1.5 contrast, black contain-padding, bicubic resize to 224×224, then the pinned CLIP ViT-B/32 processor. OpenAI CLIP is pinned to commit `a1d48620a6f657fc6e0f0f4f99475b83e595c2e9`.

## Browser contract v2

Only these files are deployable:

| File                     | Purpose                                                                    |
| ------------------------ | -------------------------------------------------------------------------- |
| `manifest.json`          | Complete model, preprocessing, source, shape, hash, and byte-size contract |
| `embeddings.i8bin`       | Row-major `[N, 512]` signed int8 embeddings, scale 127                     |
| `embedding_norms.f32bin` | Little-endian float32 post-quantization row norms                          |
| `metadata.json`          | Columnar vector-to-Oracle-identity metadata                                |

The current 53,807-row corpus is approximately 27.5 MB as int8 (`53,807 × 512` bytes), not 5 MB. Metadata size depends on Scryfall URL lengths and compresses well over HTTP. Browser consumers should retain the corpus as int8 and use the norm file rather than expanding every row to float32.

Consumers must read `manifest.json` first and reject unsupported schema versions, a dimension other than 512, unknown model/preprocessing revisions, or any artifact whose size/hash differs.

## Diagnostics and quality gates

```sh
make query IMAGE=path/to/crop.jpg K=5
make test
make test-perfect
make parity
make benchmark
```

- `make test` runs fast pipeline and contract tests.
- `make test-perfect` checks a cached source image through FAISS.
- `make parity` compares the Python encoder with the pinned full-precision Transformers.js vision encoder and requires cosine similarity ≥0.99.
- `make benchmark` requires the approved corpus described in `benchmarks/camera/README.md`; publishing is blocked below 80% top-1 or 95% top-5 identity accuracy.

Card recognition promises Oracle/card identity. Artwork, set, and printing are retrieval evidence, not an exact-printing guarantee.

## Publishing

```sh
make deploy-dev
make deploy-prod
```

Publishing validates and benchmarks first. The deployer uploads an immutable `vYYYYMMDD-<git-sha>-<dataset-digest>/` snapshot with overwrite disabled, downloads and hashes every remote artifact, then atomically updates `channels/latest-dev.json` or `channels/latest-prod.json`.

Required secret: `BLOB_READ_WRITE_TOKEN`. `node scripts/deploy_to_blob.mjs --channel latest-dev --input-dir index_out --dry-run` performs all local publication checks without remote writes or a token.
