#!/usr/bin/env bash
# This independently installed gate runs with the existing service identities.
set -euo pipefail
lib=/usr/local/lib/jupiter-oracle-deploy
anchor=/usr/local/share/jupiter-owner-design/approved.sha256
. "$lib/repository.sh"
case "${1:-}" in
  qa)
    sha=$(cat /var/lib/jupiter-oracle-publish/request)
    [[ $sha =~ ^[0-9a-f]{40}$ ]]
    checkout=$(mktemp -d)
    trap 'rm -rf -- "$checkout"' EXIT
    export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS="$lib/git-askpass.sh"
    git init --bare -q "$checkout"
    git -C "$checkout" -c credential.helper= fetch --depth=1 --no-tags https://github.com/jupiteronlinebd-oss/isp-erp.git "$sha"
    verify_owner_design "$anchor" "$checkout" "$sha"
    ;;
  publish) verify_owner_design "$anchor" /var/lib/jupiter-oracle-qa/source "$2" ;;
  *) exit 2 ;;
esac
