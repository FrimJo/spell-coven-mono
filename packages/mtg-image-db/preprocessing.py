"""Canonical image preprocessing used by builders, queries, and fixtures."""

from pathlib import Path
from typing import Optional

from PIL import Image, ImageEnhance, UnidentifiedImageError

from constants import DEFAULT_CONTRAST, DEFAULT_TARGET_SIZE


def preprocess_image(
    image: Image.Image,
    target_size: int = DEFAULT_TARGET_SIZE,
    contrast: float = DEFAULT_CONTRAST,
) -> Image.Image:
    """Convert to RGB, enhance contrast, contain in black square, and resize."""
    rgb = image.convert("RGB")
    if contrast != 1.0:
        rgb = ImageEnhance.Contrast(rgb).enhance(contrast)

    width, height = rgb.size
    side = max(width, height)
    padded = Image.new("RGB", (side, side), (0, 0, 0))
    padded.paste(rgb, ((side - width) // 2, (side - height) // 2))
    if side != target_size:
        padded = padded.resize((target_size, target_size), Image.Resampling.BICUBIC)
    return padded


def load_preprocessed_image(
    path: Path,
    target_size: int = DEFAULT_TARGET_SIZE,
    contrast: float = DEFAULT_CONTRAST,
) -> Optional[Image.Image]:
    try:
        with Image.open(path) as image:
            return preprocess_image(image, target_size=target_size, contrast=contrast)
    except (UnidentifiedImageError, OSError):
        return None

