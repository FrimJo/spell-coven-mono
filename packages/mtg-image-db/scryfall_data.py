"""Persisted Scryfall bulk snapshots and stable card-face metadata extraction."""

import gzip
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Iterable, Iterator, List

from constants import DEFAULT_BULK_KIND
from helpers.atomic_io import atomic_write
from helpers.session import DownloadSession

SCRYFALL_BULK_API = "https://api.scryfall.com/bulk-data"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def safe_image_filename(url: str) -> str:
    """Return a filesystem-safe cache name for the versioned image URL."""
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()
    extension = ".png" if ".png" in url.lower() else ".jpg"
    return f"{digest}{extension}"


def snapshot_paths(bulk_dir: Path, kind: str = DEFAULT_BULK_KIND) -> tuple[Path, Path]:
    return bulk_dir / f"{kind}.json", bulk_dir / f"{kind}.snapshot.json"


def fetch_bulk_snapshot(
    bulk_dir: Path,
    kind: str = DEFAULT_BULK_KIND,
    session=None,
) -> dict:
    """Download one bulk payload and atomically persist it with provenance."""
    if session is None:
        with DownloadSession(timeout_read=300) as owned_session:
            return fetch_bulk_snapshot(bulk_dir, kind, session=owned_session)
    listing_response = session.get(SCRYFALL_BULK_API, timeout=30)
    listing_response.raise_for_status()
    entries = listing_response.json()["data"]
    entry = next((item for item in entries if item["type"] == kind), None)
    if entry is None:
        available = [item.get("type") for item in entries]
        raise ValueError(f"Bulk type {kind!r} not found; available: {available}")

    # Scryfall now publishes gzipped JSONL; older listings had a JSON array.
    download_uri = entry.get("jsonl_download_uri") or entry.get("download_uri")
    if not download_uri:
        raise ValueError(f"Bulk entry {kind!r} has no download URI: {sorted(entry)}")
    payload_response = session.get(download_uri, timeout=300)
    payload_response.raise_for_status()
    payload = payload_response.content
    if payload[:2] == b"\x1f\x8b":
        payload = gzip.decompress(payload)

    if ".jsonl" in download_uri:
        cards = [json.loads(line) for line in payload.splitlines() if line.strip()]
    else:
        cards = json.loads(payload)
    canonical_payload = json.dumps(cards, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    payload_hash = sha256_bytes(canonical_payload)
    data_path, metadata_path = snapshot_paths(bulk_dir, kind)
    bulk_dir.mkdir(parents=True, exist_ok=True)
    if not atomic_write(data_path, canonical_payload):
        raise OSError(f"Failed to write Scryfall snapshot {data_path}")

    metadata = {
        "schema_version": 1,
        "kind": kind,
        "download_uri": download_uri,
        "scryfall_updated_at": entry.get("updated_at"),
        "downloaded_at": datetime.now(timezone.utc).isoformat(),
        "sha256": payload_hash,
        "bytes": len(canonical_payload),
        "card_count": len(cards),
        "dataset_id": f"scryfall-{kind}-{payload_hash[:16]}",
        "file": data_path.name,
    }
    encoded_metadata = json.dumps(metadata, indent=2, sort_keys=True).encode("utf-8")
    if not atomic_write(metadata_path, encoded_metadata):
        raise OSError(f"Failed to write Scryfall snapshot metadata {metadata_path}")
    return metadata


def ensure_bulk_snapshot(
    bulk_dir: Path,
    kind: str = DEFAULT_BULK_KIND,
    session=None,
    refresh: bool = False,
) -> dict:
    """Reuse the persisted snapshot so reruns stay on one dataset; fetch only when absent or asked."""
    data_path, metadata_path = snapshot_paths(bulk_dir, kind)
    if not refresh and data_path.exists() and metadata_path.exists():
        return load_bulk_snapshot(bulk_dir, kind)[1]
    return fetch_bulk_snapshot(bulk_dir, kind, session=session)


def load_bulk_snapshot(bulk_dir: Path, kind: str = DEFAULT_BULK_KIND) -> tuple[List[dict], dict]:
    data_path, metadata_path = snapshot_paths(bulk_dir, kind)
    if not data_path.exists() or not metadata_path.exists():
        raise FileNotFoundError(
            f"Missing persisted Scryfall bulk snapshot in {bulk_dir}. Run download_images.py first."
        )
    payload = data_path.read_bytes()
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    actual_hash = sha256_bytes(payload)
    if metadata.get("kind") != kind:
        raise ValueError(f"Snapshot kind mismatch: expected {kind}, got {metadata.get('kind')}")
    if metadata.get("sha256") != actual_hash:
        raise ValueError(f"Scryfall snapshot hash mismatch for {data_path}")
    cards = json.loads(payload)
    if len(cards) != metadata.get("card_count"):
        raise ValueError("Scryfall snapshot card count does not match metadata")
    return cards, metadata


# The embedder resizes to 224px, so the 672x936 JPEG carries all the signal at
# about a tenth of the PNG's size and decode cost. Only this size is used so
# every URL fits the browser manifest's image template; faces without it are skipped.
IMAGE_SIZE = "large"
# Art-series cards repeat a real card's name and art under their own Oracle ID,
# and their backs are often Scryfall's "Reverse face not yet available" image.
EXCLUDED_LAYOUTS = frozenset({"art_series"})
EXCLUDED_IMAGE_STATUSES = frozenset({"missing", "placeholder"})


def _pick_image_url(image_uris: dict) -> str | None:
    return image_uris.get(IMAGE_SIZE) or None


def is_recognizable_card(card: dict) -> bool:
    """Camera recognition targets physical cards with real scans."""
    if card.get("layout") in EXCLUDED_LAYOUTS:
        return False
    if card.get("image_status") in EXCLUDED_IMAGE_STATUSES:
        return False
    games = card.get("games")
    return games is None or "paper" in games


def iter_card_records(cards: Iterable[dict]) -> Iterator[Dict]:
    """Yield stable vector metadata in Scryfall snapshot order."""
    for card in cards:
        if not is_recognizable_card(card):
            continue
        scryfall_id = card.get("id")
        card_name = card.get("name") or "Unknown"
        base = {
            "identity_id": card.get("oracle_id") or scryfall_id,
            "oracle_id": card.get("oracle_id"),
            "card_name": card_name,
            "scryfall_id": scryfall_id,
        }

        own_url = _pick_image_url(card.get("image_uris", {}))
        if own_url:
            yield {
                **base,
                "name": card_name,
                "face_name": card_name,
                "face_index": 0,
                "face_id": scryfall_id,
                "image_url": own_url,
            }

        for face_index, face in enumerate(card.get("card_faces", [])):
            face_url = _pick_image_url(face.get("image_uris", {}))
            if not face_url:
                continue
            face_name = face.get("name") or card_name
            # Reversible cards carry the Oracle ID on each face, not the card.
            oracle_id = card.get("oracle_id") or face.get("oracle_id")
            yield {
                **base,
                "identity_id": oracle_id or scryfall_id,
                "oracle_id": oracle_id,
                "name": face_name,
                "face_name": face_name,
                "face_index": face_index,
                "face_id": f"{scryfall_id}:face:{face_index}",
                "image_url": face_url,
            }


def build_records(cards: Iterable[dict]) -> List[Dict]:
    return list(iter_card_records(cards))
