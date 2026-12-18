# Configuration contract

Build and browser compatibility settings (model, preprocessing, dimensions, quantization, record selection, coverage threshold) are code-owned constants in `constants.py` and are recorded in `manifest.json`; environment variables and CLI flags do not change them. `--min-coverage` exists for diagnostics, but validation still enforces the constant.

The only deployment secret is `BLOB_READ_WRITE_TOKEN`. Browser clients discover datasets through `channels/latest-dev.json` or `channels/latest-prod.json` and then validate the referenced v2 manifest.
