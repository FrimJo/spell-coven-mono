"""Cut perspective-corrected card crops out of Roboflow COCO exports, for review.

python -I prepare.py <rf-data dir> <review dir>

Writes <review dir>/candidates.json, crops/ (what the reviewer sees) and frames/ (source frame, quad drawn).
Each candidate records the card quad in frame pixels; export.py warps the corpus crops from it.
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

SOURCES = {
    "digitalphilology_mtg_detect_2": {
        "splits": ["train", "valid", "test"],
        "card_class": "mtg-cards",
        "license": "CC BY 4.0",
        "url": "https://universe.roboflow.com/digitalphilology/mtg_detect/dataset/2",
    },
    "victor-5r61a_mtg-rqful_1": {
        # train holds rotated augmentations; valid/test are the plain originals.
        "splits": ["valid", "test"],
        "card_class": "card",
        "license": "MIT",
        "url": "https://universe.roboflow.com/victor-5r61a/mtg-rqful/dataset/1",
    },
}
CARD_W, CARD_H = 488, 680  # 63x88 mm


def order_corners(pts):
    """Four points as top-left, top-right, bottom-right, bottom-left in frame orientation."""
    pts = np.float32(pts).reshape(4, 2)
    s, d = pts.sum(1), np.diff(pts, axis=1).ravel()
    return np.float32([pts[s.argmin()], pts[d.argmin()], pts[s.argmax()], pts[d.argmax()]])


def annotation_quad(ann):
    """The card's corners from the annotation's segmentation polygon (traced on the card edge), else its bbox."""
    seg = ann.get("segmentation") or []
    if seg and len(seg[0]) >= 8:
        pts = np.float32(seg[0]).reshape(-1, 2)
        if len(pts) > 4 and np.allclose(pts[0], pts[-1]):
            pts = pts[:-1]  # Roboflow closes the ring
        if len(pts) != 4:
            pts = cv2.boxPoints(cv2.minAreaRect(pts))
    else:
        x, y, w, h = ann["bbox"]
        pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    return order_corners(pts)


def find_quad(region):
    """Largest convex 4-gon in the region, or None. Only used by legacy_turns."""
    gray = cv2.GaussianBlur(cv2.cvtColor(region, cv2.COLOR_BGR2GRAY), (5, 5), 0)
    area_min = 0.35 * region.shape[0] * region.shape[1]
    best = None
    for lo, hi in ((30, 100), (50, 150), (75, 200)):
        edges = cv2.dilate(cv2.Canny(gray, lo, hi), np.ones((3, 3), np.uint8), iterations=2)
        contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for c in contours:
            hull = cv2.convexHull(c)
            approx = cv2.approxPolyDP(hull, 0.02 * cv2.arcLength(hull, True), True)
            area = cv2.contourArea(approx)
            if len(approx) == 4 and area >= area_min and (best is None or area > best[0]):
                best = (area, approx)
    return None if best is None else best[1]


def legacy_turns(frame, bbox):
    """Quarter turns the first extractor put between the frame and the candidate crop it showed for review.

    It searched a padded bbox for the largest 4-gon and, when that quad was wider than tall in the stretched
    640x640 frame, warped it landscape and turned it clockwise. review/state.json rotations are relative to
    that crop, so candidate quads keep its orientation.
    """
    x, y, w, h = bbox
    pad = 0.08 * max(w, h)
    x0, y0 = int(max(0, x - pad)), int(max(0, y - pad))
    x1, y1 = int(min(frame.shape[1], x + w + pad)), int(min(frame.shape[0], y + h + pad))
    quad = find_quad(frame[y0:y1, x0:x1])
    if quad is None:
        return 0
    tl, tr, br, bl = order_corners(quad)
    width = (np.linalg.norm(tr - tl) + np.linalg.norm(br - bl)) / 2
    height = (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) / 2
    return 0 if height >= width else 1


def candidate_quad(frame, ann):
    """Card quad, corners clockwise from the top-left of the candidate crop the reviewer sees."""
    return np.roll(annotation_quad(ann), legacy_turns(frame, ann["bbox"]), axis=0)


def upright_quad(quad, turns):
    """The candidate quad after the reviewer's clockwise quarter turns: corners clockwise from the card's top-left."""
    # Turning the crop clockwise once makes its bottom-left corner the new top-left.
    return np.roll(np.float32(quad), turns % 4, axis=0)


def crop_card(frame, quad, turns):
    """Warp the card inside quad to an upright CARD_W x CARD_H crop.

    quad lists the corners clockwise from the top-left of the candidate crop the reviewer saw;
    turns is the reviewer's clockwise rotation of that crop in quarter turns. The warp maps the quad
    straight onto the card's 63x88 mm shape, so the 640x640 stretch of the source frame drops out.
    """
    quad = upright_quad(quad, turns)
    dst = np.float32([[0, 0], [CARD_W, 0], [CARD_W, CARD_H], [0, CARD_H]])
    return cv2.warpPerspective(frame, cv2.getPerspectiveTransform(quad, dst), (CARD_W, CARD_H), flags=cv2.INTER_AREA)


def draw_quad(frame, quad):
    """Frame copy with the quad outlined and its top edge (quad[0] -> quad[1]) in red."""
    out = frame.copy()
    pts = np.int32(np.round(quad))
    cv2.polylines(out, [pts], True, (0, 255, 255), 2)
    cv2.line(out, tuple(map(int, pts[0])), tuple(map(int, pts[1])), (0, 0, 255), 3)
    return out


def main(src_root, out_root):
    src_root, out_root = Path(src_root), Path(out_root)
    (out_root / "crops").mkdir(parents=True, exist_ok=True)
    (out_root / "frames").mkdir(parents=True, exist_ok=True)
    candidates = []
    for name, cfg in SOURCES.items():
        for split in cfg["splits"]:
            coco = json.loads((src_root / name / split / "_annotations.coco.json").read_text())
            cats = {c["id"] for c in coco["categories"] if c["name"] == cfg["card_class"]}
            by_image = {}
            for a in coco["annotations"]:
                if a["category_id"] in cats:
                    by_image.setdefault(a["image_id"], []).append(a)
            for img in coco["images"]:
                anns = by_image.get(img["id"], [])
                if len(anns) != 1:  # single-card frames only: unambiguous labels
                    continue
                frame = cv2.imread(str(src_root / name / split / img["file_name"]))
                if frame is None:
                    continue
                ann = anns[0]
                quad = candidate_quad(frame, ann)
                cid = f"{name.split('_')[0]}-{img['file_name'].split('.rf.')[0]}"
                crop = crop_card(frame, quad, 0)
                cv2.imwrite(str(out_root / "crops" / f"{cid}.jpg"), crop, [cv2.IMWRITE_JPEG_QUALITY, 95])
                cv2.imwrite(str(out_root / "frames" / f"{cid}.jpg"), draw_quad(frame, quad), [cv2.IMWRITE_JPEG_QUALITY, 85])
                candidates.append({
                    "id": cid,
                    "source": cfg["url"],
                    "license": cfg["license"],
                    "source_file": img["file_name"],
                    "corrected": bool(ann.get("segmentation")),
                    "card_px": [int(ann["bbox"][2]), int(ann["bbox"][3])],
                    "dataset": name,
                    "split": split,
                    "quad": np.round(quad, 2).tolist(),
                })
    (out_root / "candidates.json").write_text(json.dumps(candidates, indent=1))
    print(len(candidates), "candidates,", sum(c["corrected"] for c in candidates), "from segmentation polygons")


if __name__ == "__main__":
    main(*sys.argv[1:])
