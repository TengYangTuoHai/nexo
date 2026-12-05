.PHONY: help test lint package package-ios install install-2060 verify-release release

help:
	@printf 'make test            Run the tests against a temporary state directory of their own\n'
	@printf 'make lint            Check the repository structure and the agent docs against the code\n'
	@printf 'make package         Build and verify the complete macOS app and release ZIP in dist/\n'
	@printf 'make package-ios     Build and verify the signed iOS .ipa in dist/\n'
	@printf 'make install         Package, then install for this machine (macOS: /Applications, Linux: ~/.local/opt/nexo)\n'
	@printf 'make install-2060    Build and install on 2060, then install that release here\n'
	@printf 'make verify-release  Exercise the release ZIP with isolated state and a fake Pi\n'
	@printf 'make release SSH_TARGET=host  Build all desktop packages locally, verify SSH and publish\n'

test:
	./scripts/test.sh

lint:
	./scripts/lint-architecture.py
	./scripts/lint-docs.py

package:
	./scripts/package-macos.sh

package-ios:
	./scripts/package-ios.sh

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
	python3 scripts/release.py --ssh-target "$(SSH_TARGET)"
