SHELL := /bin/bash
CONFIG ?= release
SWIFT_FLAGS ?=
PYTHON ?= python3
CODEX_ARCHIVE ?= build/SunPig-Codex.zip
APP := build/SunPig Markdown.app
CONTENTS := $(APP)/Contents
export ASTRO_TELEMETRY_DISABLED := 1

.PHONY: all deps web native bundle release preview run check codex-plugin
all: bundle

deps: Web/node_modules/.sunpig-install

Web/node_modules/.sunpig-install: Web/package.json Web/package-lock.json
	cd Web && npm ci --ignore-scripts --no-audit --no-fund
	touch "$@"

web: deps
	cd Web && npm run build

native:
	swift build $(SWIFT_FLAGS) -c $(CONFIG)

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
	mkdir -p "$(CONTENTS)/MacOS" "$(CONTENTS)/Resources/Web"
	$(PYTHON) Scripts/package_codex.py --output "$(CONTENTS)/Resources/SunPigCodex"
	@$(PYTHON) Scripts/release_code.py --bundle "$(CONTENTS)/Info.plist" $(if $(filter release,$@),--next)
ifeq ($(PREVIEW),1)
	plutil -replace CFBundleIdentifier -string app.sunpig.markdown.preview "$(CONTENTS)/Info.plist"
	plutil -replace CFBundleName -string "SunPig Markdown Preview" "$(CONTENTS)/Info.plist"
	plutil -replace CFBundleDisplayName -string "SunPig Markdown Preview" "$(CONTENTS)/Info.plist"
endif
	cp ".build/$(CONFIG)/SunPigMarkdown" "$(CONTENTS)/MacOS/"
	rsync -a --delete Web/dist/ "$(CONTENTS)/Resources/Web/"
	cp LICENSE "$(CONTENTS)/Resources/"
	if [[ -f Resources/AppIcon.icns ]]; then cp Resources/AppIcon.icns "$(CONTENTS)/Resources/"; fi
	node Scripts/notices.mjs > "$(CONTENTS)/Resources/ThirdPartyNotices.txt"
	# Sign outside synced folders, where Finder metadata can reappear during signing.
	@set -e; stage=$$(mktemp -d); trap 'rm -r "$$stage"' EXIT; \
		ditto --norsrc --noextattr "$(APP)" "$$stage/SunPig Markdown.app"; \
		codesign --force --sign - "$$stage/SunPig Markdown.app"; \
		codesign --verify --strict "$$stage/SunPig Markdown.app"; \
		ditto --norsrc --noextattr "$$stage/SunPig Markdown.app" "$(APP)"
	@if [[ "$@" = release ]]; then $(PYTHON) Scripts/release_code.py --record "$(CONTENTS)/Info.plist"; fi
	@echo "已生成 $(APP)"

# Keep a local trial alongside the regular app, with separate preferences.
preview:
	$(MAKE) bundle PREVIEW=1 APP="build/SunPig Markdown Preview.app"

run: bundle
	open "$(APP)"
