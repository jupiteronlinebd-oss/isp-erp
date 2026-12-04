#!/usr/bin/env bash
set -Eeuo pipefail
. "${1:-$(dirname "$0")/oracle-deploy/repository.sh}"
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export HOME="$root/home" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
mkdir -p "$HOME" "$root/bin" "$root/credentials"
git config --global user.name 'Synthetic QA'
git config --global user.email 'qa@example.invalid'
git init -q -b main "$root/upstream"
git -C "$root/upstream" commit -q --allow-empty -m baseline
base=$(git -C "$root/upstream" rev-parse HEAD)
printf 'exact source\n' > "$root/upstream/source.txt"
git -C "$root/upstream" add source.txt
git -C "$root/upstream" commit -qm candidate
sha=$(git -C "$root/upstream" rev-parse HEAD)
git -C "$root/upstream" bundle create "$root/candidate.bundle" HEAD
git -C "$root/upstream" commit -q --allow-empty -m newer
newer=$(git -C "$root/upstream" rev-parse HEAD)
git -C "$root/upstream" bundle create "$root/newer.bundle" HEAD
empty_checkout() { cd "$root"; git init -q "$1"; cd "$1"; }
empty_checkout online
fetch_erp_release_source "$sha" "$base" "$root/upstream" "$sha" "$root/missing" | grep -q 'verified GitHub fetch'
# A newer remote SHA must not be hidden by cached data.
if fetch_erp_release_source "$sha" "$base" "$root/upstream" main "$root/upstream"; then exit 1; fi
fetch_erp_release_source "$sha" "$base" "$root/missing" main "$root/missing" | grep -q 'verified Oracle QA cache'
empty_checkout owner
fetch_erp_release_source "$sha" "$base" "$root/missing" main "$root/upstream" | grep -q 'verified Oracle owner checkout'
# Mock the R2 HTTPS transport; actual Git bundle verification is not mocked.
cat > "$root/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -eu
while (($#)); do
  case "$1" in --output) out=$2; shift 2;; *) shift;; esac
done
cat >/dev/null
cp "$MOCK_R2_BUNDLE" "$out"
MOCK
chmod +x "$root/bin/curl"
export PATH="$root/bin:$PATH" CREDENTIALS_DIRECTORY="$root/credentials"
export JUPITER_RELEASE_R2_ENDPOINT=https://synthetic.example.invalid JUPITER_RELEASE_R2_BUCKET=synthetic-source JUPITER_RELEASE_R2_MAX_BYTES=1000000
printf 'fakeAccess\nfakeSecret\n' > "$CREDENTIALS_DIRECTORY/release-r2-read"
empty_checkout wrong_bundle
export MOCK_R2_BUNDLE="$root/newer.bundle"
if fetch_erp_release_source "$sha" "$base" "$root/missing" main "$root/missing"; then exit 1; fi
empty_checkout r2
export MOCK_R2_BUNDLE="$root/candidate.bundle"
fetch_erp_release_source "$sha" "$base" "$root/missing" main "$root/missing" | grep -q 'verified private R2 bundle'
[[ $(git show "$sha:source.txt") == 'exact source' ]]
empty_checkout unrelated_baseline
if fetch_erp_release_source "$sha" "$newer" "$root/missing" main "$root/missing"; then exit 1; fi
empty_checkout missing_bundle
export MOCK_R2_BUNDLE="$root/missing.bundle"
if fetch_erp_release_source "$sha" "$base" "$root/missing" main "$root/missing"; then exit 1; fi
printf 'PASS: exact remote, changed main hold, Oracle cache, owner checkout, wrong R2 SHA, exact R2 bundle, ancestry guard, missing backup hold.\n'
