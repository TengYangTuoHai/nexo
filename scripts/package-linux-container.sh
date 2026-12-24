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
# The Dockerfile pins `ubuntu:24.04` by manifest-list digest. Fetch it only
# when the runner does not already have it (a fresh GitHub-hosted runner
# always needs the pull; the persistent nexo-linux runner usually has it),
# retrying the registry instead of letting one transient EOF or TLS failure
# fail the whole job. The build then uses --pull=false, so a cached base is
# never re-resolved against the registry.
base_image='ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09'
if ! docker image inspect "$base_image" >/dev/null 2>&1; then
  for attempt in 1 2 3 4 5; do
    if docker pull --platform "$platform" "$base_image"; then break; fi
    if [[ "$attempt" -eq 5 ]]; then
      echo "Could not pull $base_image after 5 attempts" >&2
      exit 1
    fi
    sleep $((attempt * 10))
  done
fi
docker build --pull=false --platform "$platform" \
  --build-arg "NSH_VERSION=${NSH_VERSION:-v0.11.0}" \
  -t "nexo-linux-build:$arch" \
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
