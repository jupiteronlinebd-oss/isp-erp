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

# Fetch only the SHA already pinned by the trusted release supervisor. A successful
# upstream response naming another SHA is a release conflict, not an outage.
release_source_valid() {
  local expected=$1 baseline=$2
  [[ "$expected" =~ ^[0-9a-f]{40}$ && "$baseline" =~ ^[0-9a-f]{40}$ ]] || return 1
  [[ "$(git cat-file -t "$expected" 2>/dev/null)" == commit ]] || return 1
  git --no-replace-objects merge-base --is-ancestor "$baseline" "$expected"
}

# Optional private, bucket-scoped R2 read credential. Its two lines are the S3
# access key and secret key, not a Cloudflare API token. Never print either.
release_r2_bundle() (
  set -Eeuo pipefail
  local expected=$1 endpoint=${JUPITER_RELEASE_R2_ENDPOINT:-} bucket=${JUPITER_RELEASE_R2_BUCKET:-}
  local limit=${JUPITER_RELEASE_R2_MAX_BYTES:-} credential=${CREDENTIALS_DIRECTORY:-}/release-r2-read
  local access secret scratch bundle
  [[ "$expected" =~ ^[0-9a-f]{40}$ && "$endpoint" =~ ^https://[a-zA-Z0-9.-]+$ && "$bucket" =~ ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$ ]] || return 1
  [[ "$limit" =~ ^[1-9][0-9]{0,9}$ && "$limit" -le 1073741824 && -r "$credential" ]] || return 1
  { IFS= read -r access && IFS= read -r secret; } < "$credential" || return 1
  [[ "$access" =~ ^[A-Za-z0-9]+$ && "$secret" =~ ^[A-Za-z0-9]+$ ]] || return 1
  scratch=$(mktemp -d) || return 1
  trap 'rm -rf -- "$scratch"' EXIT
  bundle=$scratch/source.bundle
  # Keep credentials off the command line and disable ambient curl config.
  printf 'user = "%s:%s"\n' "$access" "$secret" | curl -q --config - \
    --aws-sigv4 'aws:amz:auto:s3' --proto '=https' --fail --silent --show-error \
    --connect-timeout 10 --max-time 180 --max-filesize "$limit" \
    --output "$bundle" "$endpoint/$bucket/releases/$expected.bundle" || return 1
  [[ -f "$bundle" && ! -L "$bundle" && $(stat -c %s "$bundle") -le "$limit" ]] || return 1
  [[ "$(git bundle list-heads "$bundle" HEAD)" == "$expected HEAD" ]] || return 1
  git bundle verify "$bundle" >/dev/null || return 1
  git -c protocol.allow=never -c protocol.file.allow=always -c fetch.fsckObjects=true \
    fetch --no-tags -- "$bundle" HEAD || return 1
  [[ "$(git rev-parse FETCH_HEAD)" == "$expected" ]]
)

fetch_erp_release_source() {
  local expected=$1 baseline=$2 origin=$3 remote_ref=$4 owner_repo=$5
  [[ "$expected" =~ ^[0-9a-f]{40}$ && "$baseline" =~ ^[0-9a-f]{40}$ ]] || return 1
  if git -c credential.helper= fetch --no-tags -- "$origin" "$remote_ref"; then
    [[ "$(git rev-parse FETCH_HEAD)" == "$expected" ]] || {
      echo 'Upstream release SHA changed; refusing fallback' >&2; return 1;
    }
    release_source_valid "$expected" "$baseline" || return 1
    echo 'Release source: verified GitHub fetch'
    return 0
  fi
  if release_source_valid "$expected" "$baseline" && git fsck --full --no-dangling "$expected"; then
    echo 'Release source: verified Oracle QA cache'
    return 0
  fi
  if git -c safe.directory="$owner_repo" -c protocol.allow=never -c protocol.file.allow=always \
      -c fetch.fsckObjects=true fetch --no-tags -- "$owner_repo" "$expected" &&
      [[ "$(git rev-parse FETCH_HEAD)" == "$expected" ]] &&
      release_source_valid "$expected" "$baseline" && git fsck --full --no-dangling "$expected"; then
    echo 'Release source: verified Oracle owner checkout'
    return 0
  fi
  if release_r2_bundle "$expected" && release_source_valid "$expected" "$baseline" &&
      git fsck --full --no-dangling "$expected"; then
    echo 'Release source: verified private R2 bundle'
    return 0
  fi
  echo 'No verified source for requested release SHA; holding release' >&2
  return 1
}
