# Configuration contract

Build and browser compatibility settings are code-owned constants and are recorded in `manifest.json`; environment variables do not control model, preprocessing, dimensions, or quantization.

The only deployment secret is `BLOB_READ_WRITE_TOKEN`. Browser clients discover datasets through `channels/latest-dev.json` or `channels/latest-prod.json` and then validate the referenced v2 manifest.
