# Camera corpus tooling

Tools that produce the camera benchmark corpus one level up. They work against a scratch directory, not this repo:

```
<scratch>/
  rf-data/<dataset>/<split>/        Roboflow COCO exports (not committed, ~440 MB)
  bulk/oracle.jsonl                 Scryfall oracle bulk data (not committed, review server only)
  review/                           candidates.json, state.json, prefill.json, ocr.tsv (committed here), crops/, frames/
  label/                            ids.json, names.txt (committed here)
```

Python needs `opencv-python-headless`, `numpy` and `pillow`, e.g. `uv venv && uv pip install opencv-python-headless numpy pillow`.

## Regenerate the corpus from a Roboflow download

The corpus only uses `victor-5r61a/mtg-rqful` v1 (MIT). Download its COCO export (the `valid` and `test` splits; `train` holds rotated augmentations) to `<scratch>/rf-data/victor-5r61a_mtg-rqful_1/`, keeping the folder names Roboflow gives. Downloading needs a Roboflow API key. `prepare.py` also lists `digitalphilology/mtg_detect` v2; download it to `rf-data/digitalphilology_mtg_detect_2/` too so candidate ids match `review/candidates.json` (none of its candidates are approved).

```sh
mkdir -p <scratch>/review && cp review/state.json <scratch>/review/
python -I prepare.py <scratch>/rf-data <scratch>/review      # candidates.json, crops/, frames/
python -I export.py <scratch>/rf-data <scratch>/review ..     # crop-NNN.jpg, manifest.json, ATTRIBUTION.md
python -I contact.py <old corpus dir> .. <scratch>/rf-data <scratch>/review <scratch>/contact   # sheets for re-approval
```

`review/state.json` is the record of the manual review: per candidate id its status, Oracle identity and clockwise `rotation` of the candidate crop. `review/candidates.json` stores each quad already in that orientation, and `export.py` only reads it. Rerunning `prepare.py` recomputes `legacy_turns` with OpenCV's Canny, so check the contact sheet for sideways crops afterwards (with OpenCV 5.1 it reproduced all 152 reviewed orientations). Export keeps its order, so file names and the manifest stay stable as long as `candidates.json` lists the same ids in the same order.

Run `python -m unittest test_prepare` here for the geometry tests, then `make benchmark` in `packages/mtg-image-db`.

## How a crop is cut

- **Quad.** The annotation's 4-point segmentation polygon, which the dataset traces on the card edge (sleeve and table outside it). A polygon with more points (card running off the frame) falls back to its minimum-area rectangle, a missing one to the bbox.
- **Orientation.** The frames are stretched to 640x640, so the card's aspect can't be read from pixel lengths. The quad is warped straight onto the 488x680 (63x88 mm) card shape, which removes the stretch; only which corner is the card's top-left needs deciding. Candidate quads keep the orientation of the crops the review was done on (`legacy_turns`: the first extractor's portrait-or-landscape choice), and export turns them by the reviewer's rotation. The result is always an upright 488x680 crop.
- **No edge snapping.** Snapping the polygon to image edges (strongest gradient, or the inner edge of the black border) was tried and cut into name bars on dark cards; on the benchmark both scored below the plain polygon.

## Review

1. `swiftc ocr.swift -o ocr && ./ocr <scratch>/review/crops > <scratch>/review/ocr.tsv`, then `node prefill.mjs <scratch>/review` guesses card names via Scryfall.
2. `node apply_labels.mjs <scratch>` merges hand-read labels (`label/`) into `prefill.json` and `state.json`.
3. `node server.mjs <scratch>/review <corpus dir> <python> <scratch>/rf-data` serves `review.html` for manual approval. Export runs `export.py`.

`sheet.py` makes a random 12-tile preview of a dataset folder, for picking sources.
