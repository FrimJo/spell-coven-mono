#!/usr/bin/env python3
"""
Download and cache MTG card images from one persisted Scryfall snapshot.
Step 1 of the build: run before build_embeddings.py.
"""
import argparse
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Optional

from tqdm import tqdm

sys.path.insert(0, str(Path(__file__).parent))
from constants import DEFAULT_BULK_KIND
from helpers import DownloadSession, atomic_write_stream, safe_percentage, validate_args
from scryfall_data import build_records, ensure_bulk_snapshot, load_bulk_snapshot, safe_image_filename


def download_single_image(url: str, cache_dir: Path, session) -> tuple[Optional[Path], Optional[str]]:
    """Download one image unless it is already cached; returns (path, error)."""
    fp = cache_dir / safe_image_filename(url)
    if fp.exists() and fp.stat().st_size > 0:
        return fp, None
    if fp.exists():
        fp.unlink()
    try:
        response = session.get(url, stream=True)
        response.raise_for_status()
        if atomic_write_stream(fp, response.iter_content(16384)):
            return fp, None
        return None, "Failed to write file"
    except Exception as error:
        return None, str(error)


def prune_cache(cache_dir: Path, records: list) -> int:
    """Delete cached files (and stray .part files) the snapshot no longer references."""
    wanted = {safe_image_filename(record["image_url"]) for record in records}
    removed = 0
    for path in cache_dir.iterdir():
        if path.is_file() and path.name not in wanted:
            path.unlink()
            removed += 1
    return removed


def download_all_images(
    kind: str,
    cache_dir: Path,
    bulk_dir: Path,
    limit: Optional[int] = None,
    workers: int = 16,
    timeout_connect: int = 5,
    timeout_read: int = 30,
    max_retries: int = 5,
    refresh_bulk: bool = False,
    prune: bool = False,
    session=None,
):
    """Cache every image of the snapshot; exit non-zero if any download failed."""
    cache_dir.mkdir(parents=True, exist_ok=True)

    with DownloadSession(
        max_retries=max_retries, timeout_connect=timeout_connect, timeout_read=timeout_read
    ) as owned_session:
        session = session or owned_session
        action = "Fetching" if refresh_bulk else "Using persisted (or fetching missing)"
        print(f"{action} Scryfall bulk '{kind}' ...")
        ensure_bulk_snapshot(bulk_dir, kind, session=session, refresh=refresh_bulk)
        cards, snapshot = load_bulk_snapshot(bulk_dir, kind)
        records = build_records(cards)
        print(f"Dataset: {snapshot['sha256'][:16]} ({snapshot.get('scryfall_updated_at')}); "
              f"{len(cards):,} cards -> {len(records):,} faces")

        if prune:
            print(f"Pruned {prune_cache(cache_dir, records):,} unreferenced cache files")
        if limit:
            records = records[:limit]
            print(f"Limited to {limit} faces")
        if not records:
            print("No records to download.")
            return

        failures = []
        with ThreadPoolExecutor(max_workers=workers) as executor:
            futures = {
                executor.submit(download_single_image, record["image_url"], cache_dir, session): record
                for record in records
            }
            with tqdm(total=len(records), desc="Downloading images") as progress:
                for future in as_completed(futures):
                    record = futures[future]
                    path, error = future.result()
                    if path is None:
                        failures.append((record, error or "Unknown error"))
                    progress.update(1)

    print("\n=== Download Summary ===")
    print(f"Cached: {len(records) - len(failures):,} / {len(records):,} "
          f"({safe_percentage(len(records) - len(failures), len(records))})")
    if failures:
        for record, error in failures[:10]:
            print(f"  - {record.get('name')} ({record.get('scryfall_id')}): {error}")
        if len(failures) > 10:
            print(f"  ... and {len(failures) - 10:,} more")
        raise SystemExit(f"{len(failures):,} downloads failed; rerun to retry (the snapshot is reused).")
    print(f"Images cached in: {cache_dir}\nNext step: make embed")


def main():
    ap = argparse.ArgumentParser(description="Download and cache MTG card images from Scryfall (Step 1 of 2)")
    ap.add_argument("--kind", default=DEFAULT_BULK_KIND,
                    choices=["unique_artwork", "default_cards", "all_cards"], help="Which Scryfall bulk to use.")
    ap.add_argument("--cache", default="image_cache", help="Directory to cache downloaded images.")
    ap.add_argument("--bulk-dir", default="bulk_data", help="Directory for the persisted Scryfall bulk snapshot.")
    ap.add_argument("--refresh-bulk", action="store_true",
                    help="Fetch a new Scryfall snapshot instead of reusing the persisted one.")
    ap.add_argument("--prune", action="store_true",
                    help="Delete cached images the current snapshot does not reference.")
    ap.add_argument("--limit", type=int, default=None, help="Limit number of faces (for testing).")
    ap.add_argument("--workers", type=int, default=16, help="Parallel download workers (default: 16).")
    ap.add_argument("--timeout-connect", type=int, default=5, help="Connection timeout in seconds (default: 5).")
    ap.add_argument("--timeout-read", type=int, default=30, help="Read timeout in seconds (default: 30).")
    ap.add_argument("--max-retries", type=int, default=5, help="Retry attempts per download (default: 5).")
    args = ap.parse_args()
    validate_args(args)

    download_all_images(
        kind=args.kind,
        cache_dir=Path(args.cache),
        bulk_dir=Path(args.bulk_dir),
        limit=args.limit,
        workers=args.workers,
        timeout_connect=args.timeout_connect,
        timeout_read=args.timeout_read,
        max_retries=args.max_retries,
        refresh_bulk=args.refresh_bulk,
        prune=args.prune,
    )


if __name__ == "__main__":
    main()
