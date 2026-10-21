.PHONY: install build download embed export validate benchmark parity deploy-dev deploy-prod test test-perfect query serve clean conda-cpu conda-gpu conda-mps install-cpu install-gpu install-mps preview-embed-input

PYTHON ?= python
PORT ?= 8000
IMAGE ?=
OUT ?= processed_preview.jpg
SIZE ?= 224
CONTRAST ?= 1.5

install:
	@echo "[DEPRECATED] Use Conda environments instead:" && \
	echo "  make conda-cpu   # create/update CPU env (mtg-faiss-cpu)" && \
	echo "  make conda-gpu   # create/update NVIDIA CUDA env (mtg-faiss-gpu)" && \
	echo "  make conda-mps   # create/update Apple MPS env (mtg-faiss-mps)" && \
	echo "See README.md for details." && \
	false

# Two-step build process (recommended)
download:
	$(PYTHON) download_images.py --kind unique_artwork --cache image_cache --bulk-dir bulk_data

embed:
	$(PYTHON) build_embeddings.py --kind unique_artwork --out index_out --cache image_cache --bulk-dir bulk_data --contrast $(CONTRAST)

preview-embed-input:
	@if [ -z "$(IMAGE)" ]; then echo "Usage: make preview-embed-input IMAGE=path/to/image [OUT=processed_preview.jpg] [SIZE=224] [CONTRAST=1.5]"; exit 1; fi
	$(PYTHON) preview_embed_input.py --input "$(IMAGE)" --output "$(OUT)" --size $(SIZE) --contrast $(CONTRAST)

export:
	$(PYTHON) export_for_browser.py --input-dir index_out --output-dir index_out

validate:
	$(PYTHON) validate_artifacts.py --input-dir index_out

benchmark:
	$(PYTHON) benchmark.py --input-dir index_out --corpus benchmarks/camera/manifest.json

parity:
	$(PYTHON) scripts/create_golden_fixture.py --image rvr-133-birds-of-paradise.png
	node scripts/verify_browser_parity.mjs .cache/browser-parity index_out "Birds of Paradise"

build: download embed export validate

deploy-dev:
	$(MAKE) validate benchmark
	node scripts/deploy_to_blob.mjs --channel latest-dev --input-dir index_out

deploy-prod:
	$(MAKE) validate benchmark
	node scripts/deploy_to_blob.mjs --channel latest-prod --input-dir index_out

test:
	$(PYTHON) -m unittest discover -s tests -p 'test_*.py'
	node --test scripts/deploy_to_blob.test.mjs

test-perfect:
	conda run -n mtg-faiss-mps $(PYTHON) test_perfect_match.py

query:
	@if [ -z "$(IMAGE)" ]; then echo "Usage: make query IMAGE=path/to/image [K=5]"; exit 1; fi
	$(PYTHON) query_index.py "$(IMAGE)" --k $(or $(K),5)

serve:
	@echo "Serving on http://localhost:$(PORT)"
	$(PYTHON) -m http.server $(PORT)

clean:
	rm -rf image_cache
	rm -rf bulk_data
	rm -rf index_out

# Conda helpers
conda-cpu:
	conda env update -f environment-cpu.yml || conda env create -f environment-cpu.yml

conda-gpu:
	conda env update -f environment-gpu.yml || conda env create -f environment-gpu.yml

conda-mps:
	conda env update -f environment-mps.yml || conda env create -f environment-mps.yml

# Aliases
install-cpu: conda-cpu
install-gpu: conda-gpu
install-mps: conda-mps
