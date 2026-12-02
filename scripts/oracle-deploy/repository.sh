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
