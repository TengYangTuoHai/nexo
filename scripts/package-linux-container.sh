#!/usr/bin/env bash
# Build the Linux release inside a native-architecture Linux container (or an
# emulated container when the Docker host has binfmt support).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
case "${1:-}" in
  arm64) platform=linux/arm64 ;;
  x86_64) platform=linux/amd64 ;;
  *) echo "Usage: $0 arm64|x86_64 [output-directory [source-commit]]" >&2; exit 64 ;;
esac
arch="$1"
out="${2:-dist}"
if [[ -z "${DOCKER_CONTEXT:-}" && -z "${DOCKER_HOST:-}" ]]; then
  if docker_context="$(git config --get nexo.dockerContext)"; then
    export DOCKER_CONTEXT="$docker_context"
  fi
fi
mkdir -p "$out"
out="$(cd "$out" && pwd)"
staging="$(mktemp -d "${TMPDIR:-/tmp}/nexo-linux-build.XXXXXX")"
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  rm -rf "$staging"
}
trap cleanup EXIT
mkdir "$staging/source" "$staging/artifacts"
if [[ $# -ge 3 ]]; then
  git archive "$3" | tar -x -C "$staging/source"
else
  git ls-files -z --cached --others --exclude-standard | \
    rsync -a --from0 --files-from=- ./ "$staging/source/"
fi
docker build --platform "$platform" -t "nexo-linux-build:$arch" \
  -f "$staging/source/scripts/linux-build.Dockerfile" "$staging/source/scripts"
container="$(docker create --platform "$platform" -e CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}" "nexo-linux-build:$arch" \
  bash -lc './scripts/package-linux.sh /out && python3 scripts/test-release-linux.py /out/Nexo-linux-'"$arch"'.tar.gz')"
docker cp "$staging/source/." "$container:/work"
docker start -a "$container"
[[ "$(docker inspect -f '{{.State.ExitCode}}' "$container")" == 0 ]] || exit 1
docker cp "$container:/out/." "$staging/artifacts/"
(cd "$staging/artifacts" && shasum -a 256 -c ./*.sha256)
for artifact in "$staging/artifacts/"*; do mv "$artifact" "$out/"; done
printf 'Linux %s artifacts are in %s\n' "$arch" "$out"
