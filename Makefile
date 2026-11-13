.PHONY: help package install verify-release

help:
	@printf 'make package         Build and verify the complete macOS app and release ZIP in dist/\n'
	@printf 'make install         Package, then replace /Applications/Nexo.app with the result\n'
	@printf 'make verify-release  Exercise the release ZIP with isolated state and a fake Pi\n'

package:
	./scripts/package-macos.sh

install:
	./scripts/install-macos.sh

verify-release:
	python3 scripts/test-release-macos.py
