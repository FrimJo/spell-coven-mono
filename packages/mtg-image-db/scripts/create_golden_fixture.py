#!/usr/bin/env python3
"""Create canonical input and Python embedding for the cross-runtime parity check."""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from build_embeddings import Embedder, load_image_rgb
from constants import DEFAULT_CONTRAST, DEFAULT_TARGET_SIZE


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", required=True)
    parser.add_argument("--output-dir", default=".cache/browser-parity")
    parser.add_argument("--device", choices=["cpu", "cuda", "mps"], default=None)
    args = parser.parse_args()
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    image = load_image_rgb(Path(args.image), DEFAULT_TARGET_SIZE, DEFAULT_CONTRAST)
    if image is None:
        raise SystemExit(f"Unable to read {args.image}")
    image.save(output_dir / "input.png")
    embedding = Embedder(device=args.device).encode_images([image])[0]
    embedding.astype("<f4").tofile(output_dir / "expected.f32bin")
    print(f"Wrote parity fixture to {output_dir}")


if __name__ == "__main__":
    main()
