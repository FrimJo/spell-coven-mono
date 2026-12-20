"""Contact sheet for re-approving a regenerated corpus: old crop | new crop | source frame with the quad.

python -I contact.py <old corpus dir> <new corpus dir> <rf-data dir> <review dir> <out dir>

Writes contact-NN.jpg pages. In the frame the quad is yellow and the card's top edge (after the
reviewer's rotation) red.
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I leaves the script's folder off the path
from prepare import CARD_H, CARD_W, draw_quad, upright_quad  # noqa: E402

TILE_H, PER_ROW, ROWS = 300, 3, 4


def fit(img, h):
    return cv2.resize(img, (round(img.shape[1] * h / img.shape[0]), h), interpolation=cv2.INTER_AREA)


def cell(label, old, new, frame):
    parts = [fit(old, TILE_H), fit(new, TILE_H), fit(frame, TILE_H)]
    gap = np.full((TILE_H, 6, 3), 255, np.uint8)
    body = np.hstack([parts[0], gap, parts[1], gap, parts[2]])
    head = np.full((28, body.shape[1], 3), 255, np.uint8)
    cv2.putText(head, label, (4, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 0), 1, cv2.LINE_AA)
    return np.vstack([head, body])


def main(old_dir, new_dir, src_root, review_dir, out_dir):
    old_dir, new_dir, src_root, review_dir, out_dir = map(Path, (old_dir, new_dir, src_root, review_dir, out_dir))
    out_dir.mkdir(parents=True, exist_ok=True)
    by_file = {c["source_file"]: c for c in json.loads((review_dir / "candidates.json").read_text())}
    state = json.loads((review_dir / "state.json").read_text())
    cells = []
    for s in json.loads((new_dir / "manifest.json").read_text())["samples"]:
        c = by_file[s["source_file"]]
        quad = upright_quad(c["quad"], state[c["id"]].get("rotation", 0) // 90)
        frame = draw_quad(cv2.imread(str(src_root / c["dataset"] / c["split"] / c["source_file"])), quad)
        old = cv2.imread(str(old_dir / s["file"]))
        old = old if old is not None else np.zeros((CARD_H, CARD_W, 3), np.uint8)
        cells.append(cell(f"{s['file']}  {s['name']}", old, cv2.imread(str(new_dir / s["file"])), frame))
    width = max(c.shape[1] for c in cells)
    cells = [np.hstack([c, np.full((c.shape[0], width - c.shape[1] + 12, 3), 255, np.uint8)]) for c in cells]
    per_page = PER_ROW * ROWS
    for p in range(0, len(cells), per_page):
        page = cells[p:p + per_page]
        page += [np.full_like(cells[0], 255)] * (per_page - len(page))
        rows = [np.hstack(page[r * PER_ROW:(r + 1) * PER_ROW]) for r in range(ROWS)]
        cv2.imwrite(str(out_dir / f"contact-{p // per_page + 1:02d}.jpg"), np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])
    print(f"{len(cells)} samples on {-(-len(cells) // per_page)} pages in {out_dir}")


if __name__ == "__main__":
    main(*sys.argv[1:])
