.PHONY: build download refresh embed export validate benchmark parity deploy-dev deploy-prod promote-prod test test-perfect query prune-cache preview-embed-input clean conda-cpu conda-gpu conda-mps

PYTHON ?= python
IMAGE ?=
OUT ?= .cache/processed_preview.jpg
VERSION ?=

# Two-step build: download one snapshot's images, then embed exactly that snapshot.
download:
	$(PYTHON) download_images.py --kind unique_artwork --cache image_cache --bulk-dir bulk_data

# Start a new dataset: fetch the current Scryfall snapshot and drop images it no longer uses.
refresh:
	$(PYTHON) download_images.py --kind unique_artwork --cache image_cache --bulk-dir bulk_data --refresh-bulk --prune

prune-cache:
	$(PYTHON) download_images.py --kind unique_artwork --cache image_cache --bulk-dir bulk_data --prune

embed:
	$(PYTHON) build_embeddings.py --kind unique_artwork --out index_out --cache image_cache --bulk-dir bulk_data

export:
	$(PYTHON) export_for_browser.py --input-dir index_out --output-dir index_out

validate:
	$(PYTHON) validate_artifacts.py --input-dir index_out

# Publication gate: runs the corpus through the browser pipeline (transformers.js + int8 search).
benchmark:
	node scripts/benchmark.mjs --input-dir index_out --corpus benchmarks/camera/manifest.json

parity:
	$(PYTHON) scripts/create_golden_fixture.py --image rvr-133-birds-of-paradise.png
	node scripts/verify_browser_parity.mjs rvr-133-birds-of-paradise.png .cache/browser-parity index_out "Birds of Paradise"

build: download embed export validate

deploy-dev:
	$(MAKE) validate benchmark
	node scripts/deploy_to_blob.mjs --channel latest-dev --input-dir index_out

deploy-prod:
	$(MAKE) validate benchmark
	node scripts/deploy_to_blob.mjs --channel latest-prod --input-dir index_out

# Point latest-prod at an already published version (promotion or rollback).
promote-prod:
	@if [ -z "$(VERSION)" ]; then echo "Usage: make promote-prod VERSION=v0123456789abcdef"; exit 1; fi
	node scripts/deploy_to_blob.mjs --channel latest-prod --promote $(VERSION)

test:
	$(PYTHON) -m unittest discover -s tests -t . -p 'test_*.py'
	node --test scripts/*.test.mjs

test-perfect:
	$(PYTHON) test_perfect_match.py

query:
	@if [ -z "$(IMAGE)" ]; then echo "Usage: make query IMAGE=path/to/image [K=5]"; exit 1; fi
	$(PYTHON) query_index.py "$(IMAGE)" --k $(or $(K),5)

preview-embed-input:
	@if [ -z "$(IMAGE)" ]; then echo "Usage: make preview-embed-input IMAGE=path/to/image [OUT=.cache/processed_preview.jpg]"; exit 1; fi
	$(PYTHON) preview_embed_input.py --input "$(IMAGE)" --output "$(OUT)"

clean:
	rm -rf image_cache bulk_data index_out

conda-cpu:
	conda env update -f environment-cpu.yml || conda env create -f environment-cpu.yml

conda-gpu:
	conda env update -f environment-gpu.yml || conda env create -f environment-gpu.yml

conda-mps:
	conda env update -f environment-mps.yml || conda env create -f environment-mps.yml
