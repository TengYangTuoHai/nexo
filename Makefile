.PHONY: help test lint package package-ios package-android install install-android install-2060 verify-release release preview

ANDROID_ABI ?= arm64-v8a
ANDROID_KEYSTORE ?= $(wildcard keys/android-release.keystore)
ANDROID_KEY_ALIAS ?= nexo
ANDROID_KEYSTORE_PASSWORD_FILE ?= $(wildcard keys/android-release.password)

help:
	@printf 'make test            Run the tests against a temporary state directory of their own\n'
	@printf 'make lint            Check the repository structure and the agent docs against the code\n'
	@printf 'make package         Build and verify the complete macOS app and release ZIP in dist/\n'
	@printf 'make package-ios     Build and verify the signed iOS .ipa in dist/\n'
	@printf 'make package-android Build and verify the Android APK in dist/ (debug key unless ANDROID_KEYSTORE)\n'
	@printf 'make install         Package, then install for this machine (macOS: /Applications, Linux: ~/.local/opt/nexo)\n'
	@printf 'make install-android Build and install the APK on the connected Android device\n'
	@printf '  DEVICE=<serial>    Pick the device from adb devices (default: the first one)\n'
	@printf 'make install-2060    Build and install on 2060, then install that release here\n'
	@printf 'make verify-release  Exercise the release ZIP with isolated state and a fake Pi\n'
	@printf 'make release SSH_TARGET=host  Build macOS/Linux packages locally (Windows from artifact), verify SSH and publish\n'
	@printf 'make preview SSH_TARGET=host  Publish this commit as the preview channel\n'
	@printf 'make preview-push   Bump the daemon version if needed and push main to publish a preview\n'
	@printf '  UPDATE_KEY=path             Sign the manifest with this key instead of keys/update.secret\n'

test:
	./scripts/test.sh

lint:
	./scripts/lint-architecture.py
	./scripts/lint-docs.py

package:
	./scripts/package-macos.sh

package-ios:
	./scripts/package-ios.sh

package-android:
	@if [ -n "$(ANDROID_KEYSTORE)" ]; then \
	  NSH_KEYSTORE_PASSWORD="$${NSH_KEYSTORE_PASSWORD:-$$(cat "$(ANDROID_KEYSTORE_PASSWORD_FILE)" 2>/dev/null)}" \
	  ./scripts/package-android.sh -o dist --abi $(ANDROID_ABI) --keystore "$(ANDROID_KEYSTORE)" --key-alias "$(ANDROID_KEY_ALIAS)"; \
	else \
	  ./scripts/package-android.sh -o dist --abi $(ANDROID_ABI) --debug; \
	fi

install-android:
	nsh package --target android --abi $(ANDROID_ABI) --run $(if $(DEVICE),--device "$(DEVICE)")

install:
	@case "$$(uname -s)" in \
	  Darwin) ./scripts/install-macos.sh ;; \
	  Linux) ./scripts/install-linux.sh ;; \
	  *) echo 'make install supports macOS and Linux' >&2; exit 1 ;; \
	esac

install-2060:
	./scripts/install-from-2060.sh

verify-release:
	python3 scripts/test-release-macos.py

release:
	python3 scripts/release.py --ssh-target "$(SSH_TARGET)" $(if $(UPDATE_KEY),--update-key "$(UPDATE_KEY)")

preview:
	python3 scripts/release.py --preview --ssh-target "$(SSH_TARGET)" $(if $(UPDATE_KEY),--update-key "$(UPDATE_KEY)")

preview-push:
	./scripts/publish-preview.py
