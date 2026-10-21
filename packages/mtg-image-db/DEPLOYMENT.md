# Browser dataset deployment

## Prerequisites

1. Build, export, and validate browser contract v2.
2. Add the approved camera benchmark corpus and run `make benchmark` successfully.
3. Set `BLOB_READ_WRITE_TOKEN` in the root `.env.development.local`.

## Commands

```sh
make deploy-dev
make deploy-prod
```

For a non-mutating publication check:

```sh
node scripts/deploy_to_blob.mjs --channel latest-dev --input-dir index_out --dry-run
```

## Layout and atomicity

Each release is stored once:

```text
v20260807-abc1234-0123456789ab/
  manifest.json
  embeddings.i8bin
  embedding_norms.f32bin
  metadata.json
channels/
  latest-dev.json
  latest-prod.json
```

Snapshot overwrite is disabled. After upload, the deployer downloads and verifies every artifact against the local manifest. Only after all verification succeeds does it overwrite the selected channel pointer with the dataset version, manifest URL, and manifest SHA-256. A failed or partial upload therefore never becomes active.
