"""Write the approved candidates as the camera corpus: crops, manifest.json and ATTRIBUTION.md.

python -I export.py <rf-data dir> <review dir> <corpus dir>

Each crop is warped from its source frame with the candidate quad, turned by the reviewer's rotation,
so every crop comes out as an upright 488x680 card.
"""
import json
import re
import sys
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I leaves the script's folder off the path
from prepare import crop_card  # noqa: E402


def main(src_root, review_dir, corpus_dir):
    src_root, review_dir, corpus_dir = Path(src_root), Path(review_dir), Path(corpus_dir)
    candidates = json.loads((review_dir / "candidates.json").read_text())
    state = json.loads((review_dir / "state.json").read_text())
    approved = [(c, state[c["id"]]) for c in candidates
                if state.get(c["id"], {}).get("status") == "approved" and state[c["id"]].get("oracle_id")]

    # Remove crops written by an earlier export so a shorter list leaves no strays.
    manifest_path = corpus_dir / "manifest.json"
    if manifest_path.exists():
        for s in json.loads(manifest_path.read_text()).get("samples", []):
            if re.fullmatch(r"crop-\d+\.jpg", s["file"]):
                (corpus_dir / s["file"]).unlink(missing_ok=True)

    samples = []
    for i, (c, s) in enumerate(approved):
        frame = cv2.imread(str(src_root / c["dataset"] / c["split"] / c["source_file"]))
        if frame is None:
            raise SystemExit(f"missing source frame for {c['id']}: {c['source_file']}")
        if s.get("rotation", 0) % 90:
            raise SystemExit(f"{c['id']}: rotation must be a multiple of 90")
        file = f"crop-{i + 1:03d}.jpg"
        crop = crop_card(frame, c["quad"], s.get("rotation", 0) // 90)
        cv2.imwrite(str(corpus_dir / file), crop, [cv2.IMWRITE_JPEG_QUALITY, 92])
        samples.append({
            "file": file,
            "identity_id": s["oracle_id"],
            "name": s["name"],
            "source": c["source"],
            "source_file": c["source_file"],
            "license": c["license"],
        })

    manifest_path.write_text(json.dumps({"schema_version": 1, "samples": samples}, indent=2, ensure_ascii=False) + "\n")
    sources = dict((s["source"], s["license"]) for s in samples)
    (corpus_dir / "ATTRIBUTION.md").write_text(
        "# Image sources\n\nCrops are perspective-corrected cut-outs of photos from these Roboflow Universe datasets. "
        "Each sample in `manifest.json` names its source image.\n\n"
        + "\n".join(f"- <{url}> ({license})" for url, license in sources.items())
        + "\n"
    )
    print(json.dumps({"samples": len(samples), "identities": len({s["identity_id"] for s in samples})}))


if __name__ == "__main__":
    main(*sys.argv[1:])
