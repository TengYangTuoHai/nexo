.PHONY: help test package package-ios install verify-release

help:
	@printf 'make test            Run the tests against a temporary state directory of their own\n'
	@printf 'make package         Build and verify the complete macOS app and release ZIP in dist/\n'
	@printf 'make package-ios     Build and verify the signed iOS .ipa in dist/\n'
	@printf 'make install         Package, then replace /Applications/Nexo.app with the result\n'
	@printf 'make verify-release  Exercise the release ZIP with isolated state and a fake Pi\n'

test:
	./scripts/test.sh

package:
	./scripts/package-macos.sh

package-ios:
	./scripts/package-ios.sh

install:
	./scripts/install-macos.sh

verify-release:
	python3 scripts/test-release-macos.py
