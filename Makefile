SHELL := /bin/bash
CONFIG ?= release
SWIFT_FLAGS ?=
PYTHON ?= python3
CODEX_ARCHIVE ?= build/SunPig-Codex.zip
APP := build/SunPig Markdown.app
CONTENTS := $(APP)/Contents
export ASTRO_TELEMETRY_DISABLED := 1

.PHONY: all deps web native bundle preview run check codex-plugin
all: bundle

deps: Web/node_modules/.sunpig-install

Web/node_modules/.sunpig-install: Web/package.json Web/package-lock.json
	cd Web && npm ci --ignore-scripts --no-audit --no-fund
	touch "$@"

web: deps
	cd Web && npm run build

native:
	swift build $(SWIFT_FLAGS) -c $(CONFIG)

# Validate the same two skills used by both distribution paths.
check: deps
	$(PYTHON) Scripts/package_codex.py
	cd Web && npm run check
	swift build $(SWIFT_FLAGS) -c debug

# Build a standalone local marketplace without compiling Swift or the web editor.
codex-plugin:
	$(PYTHON) Scripts/package_codex.py --archive "$(CODEX_ARCHIVE)"

bundle: web native
	mkdir -p "$(CONTENTS)/MacOS" "$(CONTENTS)/Resources/Web"
	$(PYTHON) Scripts/package_codex.py --output "$(CONTENTS)/Resources/SunPigCodex"
	cp Resources/Info.plist "$(CONTENTS)/Info.plist"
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
	@echo "已生成 $(APP)"

# Keep a local trial alongside the regular app, with separate preferences.
preview:
	$(MAKE) bundle PREVIEW=1 APP="build/SunPig Markdown Preview.app"

run: bundle
	open "$(APP)"
