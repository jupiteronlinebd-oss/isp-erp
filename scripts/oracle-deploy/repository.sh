# Shared check for the owner's checkout. The QA clone uses its own HTTPS credential.
check_erp_checkout() {
  local repo_path=$1 checkout_url project=jupiteronlinebd-oss/isp-erp
  checkout_url=$(git -c safe.directory="$repo_path" -C "$repo_path" remote get-url --all origin) || {
    echo "Cannot read origin from $repo_path" >&2
    return 1
  }
  # Compare the complete result, including the host and owner. Never print a URL
  # that may contain embedded credentials.
  case "${checkout_url%.git}" in
    "https://github.com/$project"|"git@github.com:$project"|"github.com:$project"|\
    "ssh://git@github.com/$project"|"ssh://git@github.com:22/$project"|"ssh://github.com/$project"|"ssh://github.com:22/$project")
      return 0 ;;
    *)
      echo "Expected one GitHub SSH or HTTPS origin for $project in $repo_path" >&2
      return 1 ;;
  esac
}

# The root-installed copy defines the watch list. Compare Git objects, never the
# working tree, repository settings, or an approval file from a candidate.
owner_design_fingerprint() (
  set -euo pipefail
  local checkout=$1 commit=$2 digest
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || return 1
  local -a git_ro=(git --no-replace-objects -c "safe.directory=$checkout" -C "$checkout")
  "${git_ro[@]}" cat-file -e "$commit^{commit}"
  digest=$("${git_ro[@]}" ls-tree -r -z --full-tree "$commit" -- \
    '.github/CODEOWNERS' \
    '.github/workflows' \
    'app/root.tsx' \
    'app/routes.ts' \
    'app/styles' \
    'app/components' \
    'public/fonts/appearance' \
    'public/jupiter-logo.svg' \
    'public/jupiter-logo.png' \
    'app/lib/erp-appearance.ts' \
    'app/lib/list-layout.ts' \
    'app/lib/ledger-network.ts' \
    'app/lib/ledger-network.server.ts' \
    'app/routes/_index.tsx' \
    'app/routes/billing-list.tsx' \
    'app/routes/configuration.$type.tsx' \
    'app/routes/customers._index.tsx' \
    'app/routes/network-online-clients.tsx' \
    'app/routes/network-collector.tsx' \
    'app/routes/network-ubuntu-collector.tsx' \
    'app/routes/network-devices.tsx' \
    'app/routes/network-vpn-nodes.tsx' \
    'app/routes/modules-mikrotik-telemetry.tsx' \
    'scripts/oracle-auto-deploy.sh' \
    'scripts/oracle-pinned-release.sh' \
    'scripts/oracle-deploy' \
    'scripts/test-brand-shell-browser.cjs' \
    'scripts/test-owner-design.mjs' \
    'docs/owner-design-approval.md' \
    | sha256sum)
  printf '%s\n' "${digest%% *}"
)
verify_owner_design() {
  local anchor=$1 checkout=$2 channel_commit=$3 expected actual
  [[ -f $anchor && ! -L $anchor ]] || { echo 'Owner design approval is missing.' >&2; return 1; }
  read -r expected < "$anchor" || return 1
  [[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo 'Invalid owner design approval.' >&2; return 1; }
  actual=$(owner_design_fingerprint "$checkout" "$channel_commit") || return 1
  [[ $actual == "$expected" ]] || { echo 'Design changed. This release needs a new explicit owner approval on Oracle.' >&2; return 1; }
}
