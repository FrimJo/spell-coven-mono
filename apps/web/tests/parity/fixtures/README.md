# Card identification parity fixtures

Golden output of the Python pipeline (`packages/mtg-image-db`) for
`packages/mtg-image-db/rvr-133-birds-of-paradise.png`:

- `birds-of-paradise.python-input.png`: the preprocessed 224×224 model input
- `birds-of-paradise.python-embedding.f32bin`: the unit CLIP embedding, little-endian float32

Regenerate with the `mtg-faiss-*` Conda env when the model or preprocessing changes:

```sh
cd packages/mtg-image-db
python scripts/create_golden_fixture.py --image rvr-133-birds-of-paradise.png --device cpu
cp .cache/browser-parity/input.png ../../apps/web/tests/parity/fixtures/birds-of-paradise.python-input.png
cp .cache/browser-parity/expected.f32bin ../../apps/web/tests/parity/fixtures/birds-of-paradise.python-embedding.f32bin
```
