"""Versioned constants shared by the MTG image database pipeline."""

SCHEMA_VERSION = 2
DEFAULT_BULK_KIND = "unique_artwork"
DEFAULT_TARGET_SIZE = 224
DEFAULT_CONTRAST = 1.5
EMBEDDING_DIMENSION = 512
QUANTIZATION_SCALE = 127

PYTHON_MODEL_NAME = "ViT-B/32"
PYTHON_CLIP_COMMIT = "a1d48620a6f657fc6e0f0f4f99475b83e595c2e9"
BROWSER_MODEL_ID = "Xenova/clip-vit-base-patch32"
BROWSER_MODEL_REVISION = "d15189d7028b43f1d3e65039190477f6af591c2a"
BROWSER_MODEL_DTYPE = "fp32"

# Fraction of snapshot faces that must embed for a build to count as complete.
MIN_COVERAGE = 0.99

# Browser metadata stores only the parts of these URLs that vary per record.
IMAGE_URL_TEMPLATE = "https://cards.scryfall.io/large/{side}/{id0}/{id1}/{scryfall_id}.jpg?{image_version}"
SCRYFALL_API_CARD_TEMPLATE = "https://api.scryfall.com/cards/{scryfall_id}"
