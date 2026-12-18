#!/usr/bin/env python3
"""
Preview how a single card image is processed before embedding.
Uses the canonical preprocessing (contrast, pad-to-square, resize).
"""
import argparse
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from constants import DEFAULT_CONTRAST, DEFAULT_TARGET_SIZE
from preprocessing import preprocess_image


def process_image(path: Path, target_size: int, enhance_contrast: float) -> Image.Image:
    with Image.open(path) as image:
        return preprocess_image(image, target_size=target_size, contrast=enhance_contrast)


def main() -> None:
    ap = argparse.ArgumentParser(
        description="Process a single card image the same way as embedding."
    )
    ap.add_argument("--input", required=True, help="Path to input image.")
    ap.add_argument("--output", required=True, help="Path to write processed image.")
    ap.add_argument(
        "--size",
        type=int,
        default=DEFAULT_TARGET_SIZE,
        help=f"Square resize size (default: {DEFAULT_TARGET_SIZE}).",
    )
    ap.add_argument(
        "--contrast",
        type=float,
        default=DEFAULT_CONTRAST,
        help="Contrast enhancement factor (default: 1.5).",
    )
    args = ap.parse_args()

    in_path = Path(args.input)
    out_path = Path(args.output)

    if not in_path.exists():
        raise SystemExit(f"Input image not found: {in_path}")

    out_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        processed = process_image(in_path, args.size, args.contrast)
    except (UnidentifiedImageError, OSError) as exc:
        raise SystemExit(f"Failed to read image: {exc}") from exc

    processed.save(out_path)
    print(f"Saved processed image to {out_path}")


if __name__ == "__main__":
    main()
