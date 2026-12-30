SHELL := /bin/bash
CONFIG ?= release
SWIFT_FLAGS ?=
PYTHON ?= python3
CODEX_ARCHIVE ?= build/SunPig-Codex.zip
APP := build/SunPig Markdown.app
UPDATES ?= 0
UPDATE_KEY ?= Resources/SparklePublicKey.txt
UPDATE_BUILD ?= .build/updates
DIST_DIR ?= build/distribution
CHANNEL_DIR ?= build/updates
VERIFY_ARCH ?= $(shell uname -m)
DMG_ENV ?= .build/dmg-venv
NATIVE_BUILD := .build
ifeq ($(UPDATES),1)
NATIVE_BUILD := $(UPDATE_BUILD)
UPDATE_ARGS := --artifacts "$(UPDATE_BUILD)/artifacts" --key "$(UPDATE_KEY)"
endif
export ASTRO_TELEMETRY_DISABLED := 1
export PYTHONDONTWRITEBYTECODE := 1

.PHONY: all deps web native bundle release preview run check codex-plugin update-key distribution verify-distribution
all: bundle

deps: Web/node_modules/.sunpig-install

Web/node_modules/.sunpig-install: Web/package.json Web/package-lock.json
	cd Web && npm ci --ignore-scripts --no-audit --no-fund
	touch "$@"

web: deps
	cd Web && npm run build

native:
	SUNPIG_SPARKLE=$(UPDATES) swift build --scratch-path "$(NATIVE_BUILD)" $(SWIFT_FLAGS) -c $(CONFIG)

# Validate the release history and the two bundled skills.
check: deps
	$(PYTHON) Scripts/release_code.py
	$(PYTHON) Scripts/package_codex.py
	cd Web && npm run check
	swift build $(SWIFT_FLAGS) -c debug

# Build a standalone local marketplace without compiling Swift or the web editor.
codex-plugin:
	$(PYTHON) Scripts/package_codex.py --archive "$(CODEX_ARCHIVE)"

# Only an explicit local release build advances the code. No upload or Git operations.
bundle release: web native
	@if [[ "$@" = release && ("$(CONFIG)" != release || "$(PREVIEW)" = 1) ]]; then \
		echo "调试包和预览包请使用 make CONFIG=debug 或 make preview。"; exit 1; fi
	$(PYTHON) Scripts/macos_bundle.py --app "$(APP)" --binary "$(NATIVE_BUILD)/$(CONFIG)/SunPigMarkdown" \
		$(UPDATE_ARGS) $(if $(filter 1,$(PREVIEW)),--preview) $(if $(filter release,$@),--next)

# One-time maintainer action. Only the public key belongs in this repository.
update-key:
	SUNPIG_SPARKLE=1 swift package --scratch-path "$(UPDATE_BUILD)" resolve
	$(PYTHON) Scripts/distribution.py init --artifacts "$(UPDATE_BUILD)/artifacts" --key "$(UPDATE_KEY)"

$(DMG_ENV)/.installed: Scripts/dmg-requirements.txt
	@$(PYTHON) -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else "制作 DMG 需要 Python 3.11 或更高版本，请用 PYTHON 指定解释器。")'
	$(PYTHON) -m venv "$(DMG_ENV)"
	"$(DMG_ENV)/bin/python" -m pip --disable-pip-version-check install --only-binary :all: --require-hashes -r "$<"
	touch "$@"

# Rebuild the recorded version. No tag, upload, new version or installation.
distribution:
	@test -f "$(UPDATE_KEY)" || { echo '缺少更新公钥。请先按贡献指南完成首次密钥配置。'; exit 1; }
	$(MAKE) bundle UPDATES=1 CONFIG=release PREVIEW=0 APP="$(UPDATE_BUILD)/SunPig Markdown.app"
	$(MAKE) "$(DMG_ENV)/.installed"
	"$(DMG_ENV)/bin/python" Scripts/distribution.py package --artifacts "$(UPDATE_BUILD)/artifacts" \
		--key "$(UPDATE_KEY)" --app "$(UPDATE_BUILD)/SunPig Markdown.app" --output "$(DIST_DIR)" --channels "$(CHANNEL_DIR)"

# A second maintainer can independently check the assets, without a signing key.
verify-distribution:
	$(PYTHON) Scripts/distribution.py verify --key "$(UPDATE_KEY)" --output "$(DIST_DIR)" --cpu "$(VERIFY_ARCH)"

# Keep a local trial alongside the regular app, with separate preferences.
preview:
	$(MAKE) bundle PREVIEW=1 UPDATES=0 APP="build/SunPig Markdown Preview.app"

run: bundle
	open "$(APP)"
