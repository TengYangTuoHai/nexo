# Starts an sshd on this machine and prints the target `scripts/release.py
# --ssh-target` connects to.
#
# The release's cold-install test installs the published daemon on a Linux host
# over SSH and completes a turn there, because that host is what an environment
# in the app is. A machine that has one to spare passes it; a CI job has no
# second machine and cannot reach the person's, so it hosts that machine itself.
set -euo pipefail

target="${1:-127.0.0.1}"
[[ "$(uname -s)" == Linux ]] || { echo 'Run this script on Linux.' >&2; exit 1; }

step() { printf '\n\033[1m==> %s\033[0m\n' "$1" >&2; }

step "Starting sshd"
# A server image usually has the client and neither the daemon nor its host keys.
if [[ ! -x /usr/sbin/sshd ]]; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq openssh-server
fi
sudo ssh-keygen -A >/dev/null
sudo install -d -m 755 /run/sshd
# An image that already runs a server answers here instead; the login below is
# what decides whether this machine can be the host.
if ! sudo /usr/sbin/sshd; then
  echo 'sshd did not start; trying the one already listening' >&2
fi

step "Trusting the host, and the key that logs in to it"
# The test runs `ssh -o BatchMode=yes`, so a prompt of any kind is a failure: the
# login has to be a key that is already authorized.
install -d -m 700 "$HOME/.ssh"
[[ -f "$HOME/.ssh/id_ed25519" ]] || ssh-keygen -q -t ed25519 -N '' -f "$HOME/.ssh/id_ed25519"
# Derived from the private key, so a missing `.pub` cannot leave the two apart.
public_key="$(ssh-keygen -y -f "$HOME/.ssh/id_ed25519")"
touch "$HOME/.ssh/authorized_keys"
grep -qxF "$public_key" "$HOME/.ssh/authorized_keys" || printf '%s\n' "$public_key" >> "$HOME/.ssh/authorized_keys"
chmod 600 "$HOME/.ssh/authorized_keys"

step "Waiting for the host to answer"
# `sshd` returns before it listens, so the host key is the first thing to wait
# for; without it in `known_hosts` every connection would be refused.
keys=''
for ((attempt = 0; attempt < 100; attempt++)); do
  if keys=$(ssh-keyscan -t ed25519 "$target" 2>/dev/null) && [[ -n "$keys" ]]; then break; fi
  sleep 0.1
done
if [[ -z "$keys" ]]; then
  echo "sshd on $target never announced a host key" >&2
  exit 1
fi
printf '%s\n' "$keys" >> "$HOME/.ssh/known_hosts"
if [[ "$(ssh -o BatchMode=yes -o ConnectTimeout=10 -- "$target" uname -s 2>/dev/null)" != Linux ]]; then
  echo "key login to $target does not work" >&2
  exit 1
fi

printf '%s\n' "$target"
