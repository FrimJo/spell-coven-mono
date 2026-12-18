# Browser dataset deployment

## Prerequisites

1. Build, export, and validate browser contract v2 from a full build in the pinned Conda environment.
2. Add the approved camera benchmark corpus (`benchmarks/camera/README.md`) and run `make benchmark` successfully.
3. Set `BLOB_READ_WRITE_TOKEN` in the root `.env.development.local`.

## Commands

```sh
make deploy-dev                                # validate, benchmark, publish, point latest-dev
make deploy-prod                               # same, pointing latest-prod
make promote-prod VERSION=v0123456789abcdef    # point latest-prod at a published version
```

`make promote-prod` re-verifies the published files and only rewrites the pointer, so it also serves as rollback.

For a non-mutating publication check:

```sh
node scripts/deploy_to_blob.mjs --channel latest-dev --input-dir index_out --dry-run
```

## Layout and atomicity

Each release is stored once, under a version derived from its manifest hash:

```text
datasets/v0123456789abcdef/
  embeddings.i8bin
  embedding_norms.f32bin
  metadata.json
  manifest.json          (uploaded last)
channels/
  latest-dev.json
  latest-prod.json
```

Snapshot overwrite is disabled. Publishing the same build again, or retrying after a partial upload, verifies the files already present and uploads only missing ones. A file already present with different bytes stops the deploy. After all files are verified against the local manifest, the deployer overwrites the selected channel pointer with the dataset version, dataset ID, manifest URL, and manifest SHA-256. A failed or partial upload therefore never becomes active.

Snapshot files are served with a one-year cache lifetime; channel pointers with 60 seconds, so clients see a new release within about a minute.

## CI

`.github/workflows/mtg-embeddings.yml` runs the same steps on manual dispatch. It needs the approved benchmark corpus committed and the `BLOB_READ_WRITE_TOKEN` secret. `.github/workflows/mtg-image-db-test.yml` runs `make test` on changes to this package.
