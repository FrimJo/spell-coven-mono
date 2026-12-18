# Approved camera benchmark corpus

Publishing requires at least 50 manually approved, perspective-corrected webcam crops spanning at least 25 Oracle card identities. Do not add room recordings or user-identifying imagery.

Create `manifest.json` beside the images:

```json
{
  "schema_version": 1,
  "samples": [{ "file": "crop-001.jpg", "identity_id": "scryfall-oracle-uuid" }]
}
```

`make benchmark` runs every crop through the browser pipeline (`scripts/browser_pipeline.mjs`) and blocks publication below 80% top-1 or 95% top-5 identity accuracy. Results record a fingerprint of this manifest and every image, plus the rank and top-5 candidates of each miss.
