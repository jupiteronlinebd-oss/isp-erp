# Configure the public account identifier before requesting the deployment token.
configure_cloudflare_account() {
  local dir=$1 supplied=${2-} account saved
  local format='^[[:space:]]*([0-9a-fA-F]{32})[[:space:]]*$'
  if [[ -n "$supplied" ]]; then
    [[ "$supplied" =~ $format ]] || { echo "--account-id requires 32 hexadecimal characters" >&2; return 1; }
    account=${BASH_REMATCH[1],,}
  else
    account=""
  fi
  if [[ -s "$dir/cloudflare-account" ]]; then
    saved=$(cat "$dir/cloudflare-account") || return 1
    [[ "$saved" =~ ^[0-9a-f]{32}$ ]] || { echo "Saved Cloudflare account ID is invalid" >&2; return 1; }
    [[ -z "$account" || "$saved" == "$account" ]] || { echo "Supplied account differs from the saved Cloudflare account" >&2; return 1; }
    account=$saved
  else
    while [[ -z "$account" ]]; do
      IFS= read -r -p "Cloudflare account ID (32 hexadecimal characters): " supplied </dev/tty || return 1
      if [[ "$supplied" =~ $format ]]; then
        account=${BASH_REMATCH[1],,}
      else
        echo "Enter the 32-character Cloudflare account ID." >&2
      fi
    done
    (umask 077; printf '%s' "$account" > "$dir/cloudflare-account.new") || return 1
    mv -fT "$dir/cloudflare-account.new" "$dir/cloudflare-account" || return 1
  fi
  printf 'Using Cloudflare account %s\n' "$account"
}
