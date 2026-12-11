#!/usr/bin/env bash
# Read-only host review from an exact reviewed commit and independent archive hash.
# Run as the same owner account that already accesses the private ERP checkout.
# Executes inventory and dependency planning only; no package/service installation.
set -Eeuo pipefail
# A caller's debug/export options must not expose a credential-bearing origin.
set +x
set +a
umask 077
usage() {
  printf 'Usage: %s COMMIT_SHA HOST_ARCHIVE_SHA256 ENDPOINT_HOSTNAME PUBLIC_IPV4 [REPO_PATH]\n' "${0##*/}" >&2
}
if (( $# < 4 || $# > 5 )); then
  usage
  exit 2
fi
jrt_sha=$1
jrt_archive_sha256=$2
jrt_endpoint=$3
jrt_public_ipv4=$4
jrt_repo=${5-/opt/jupiterbd/isp-erp}
if [[ ! "$jrt_sha" =~ ^[a-f0-9]{40}$ || ! "$jrt_archive_sha256" =~ ^[a-f0-9]{64}$ ]]; then
  printf 'The commit and archive checksum must be complete lowercase hexadecimal values.\n' >&2
  usage
  exit 2
fi
# Validate all remaining input before Git, sudo, network access or directory creation.
/usr/bin/python3 -I -B - "$jrt_endpoint" "$jrt_public_ipv4" "$jrt_repo" <<'CHECK_ARGS'
import ipaddress, re, sys
from pathlib import Path
endpoint, public, repository = sys.argv[1:]
try:
    if not 0 < len(endpoint) <= 253 or not all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part) for part in endpoint.split(".")):
        raise ValueError()
    address = ipaddress.IPv4Address(public)
    if str(address) != public or not address.is_global or address.is_multicast or address.is_reserved:
        raise ValueError()
    path = Path(repository)
    if not 0 < len(repository) <= 4096 or not path.is_absolute() or ".." in path.parts or any(ord(char) < 32 or ord(char) == 127 for char in repository) or not path.is_dir():
        raise ValueError()
except (ValueError, OSError):
    print("Use a valid endpoint hostname, public IPv4 address and existing absolute ERP repository path.", file=sys.stderr)
    raise SystemExit(2)
CHECK_ARGS
jrt_review=''
trap 'jrt_status=$?; if (( jrt_status != 0 )); then printf "Review stopped (exit %s). Retained review directory: %s\n" "$jrt_status" "${jrt_review:-not-created}" >&2; fi' EXIT
unset jrt_origin
if ! jrt_origin=$(git -c safe.directory="$jrt_repo" -C "$jrt_repo" remote get-url --all origin 2>/dev/null); then
  printf 'The existing ERP checkout origin could not be read.\n' >&2
  exit 1
fi
# Raw origin may contain an HTTPS credential. It travels through stdin only;
# neither parser output nor fetch diagnostics may print it.
if ! printf '%s' "$jrt_origin" | /usr/bin/python3 -I -B -c '
import re, sys
from urllib.parse import urlsplit
origin = sys.stdin.read(8193)
try:
    if not 0 < len(origin) <= 8192 or any(ord(char) <= 32 or ord(char) == 127 for char in origin):
        raise ValueError()
    scp = re.fullmatch(r"(?:git@)?github\.com:jupiteronlinebd-oss/isp-erp(?:\.git)?", origin)
    if not scp:
        value = urlsplit(origin)
        if value.hostname != "github.com" or value.path not in ("/jupiteronlinebd-oss/isp-erp", "/jupiteronlinebd-oss/isp-erp.git") or value.query or value.fragment:
            raise ValueError()
        if value.scheme == "https":
            if value.port not in (None, 443):
                raise ValueError()
        elif value.scheme == "ssh":
            if value.port not in (None, 22) or value.username not in (None, "git") or value.password is not None:
                raise ValueError()
        else:
            raise ValueError()
except (ValueError, UnicodeError):
    raise SystemExit(1)
'; then
  unset jrt_origin
  printf 'The existing ERP checkout origin is not the expected GitHub repository.\n' >&2
  exit 1
fi
unset jrt_origin
if ! git -c safe.directory="$jrt_repo" -C "$jrt_repo" cat-file -e "${jrt_sha}^{commit}" 2>/dev/null; then
  if ! GIT_TERMINAL_PROMPT=0 git -c safe.directory="$jrt_repo" -c gc.auto=0 -c maintenance.auto=false -C "$jrt_repo" fetch --no-tags --no-write-fetch-head --no-recurse-submodules origin "$jrt_sha" >/dev/null 2>&1; then
    printf 'The pinned fetch failed. Verify the existing checkout Git access locally; no checkout change was requested.\n' >&2
    exit 1
  fi
fi
[[ "$(git -c safe.directory="$jrt_repo" -C "$jrt_repo" cat-file -t "$jrt_sha")" == commit ]]
jrt_source_stage=$(mktemp -d /tmp/jupiter-vpn-source.XXXXXXXX)
git -c safe.directory="$jrt_repo" -c tar.umask=0000 -C "$jrt_repo" archive --format=tar --output="$jrt_source_stage/source.tar" "$jrt_sha" -- tools/router-tunnel-host
jrt_review=$(sudo /usr/bin/mktemp -d /var/tmp/jupiter-vpn-review.XXXXXXXX)
sudo /usr/bin/install -o root -g root -m 0600 -- "$jrt_source_stage/source.tar" "$jrt_review/source.tar"
printf 'Read-only review directory: %s\n' "$jrt_review"
sudo /usr/bin/python3 -I -B - "$jrt_review" "$jrt_sha" "$jrt_archive_sha256" "$jrt_endpoint" "$jrt_public_ipv4" <<'PY'
import hashlib, io, ipaddress, json, os, re, stat, subprocess, sys, tarfile
from pathlib import Path, PurePosixPath
os.umask(0o077)
root, commit, expected, endpoint, public_ipv4 = Path(sys.argv[1]), *sys.argv[2:]
if not 0 < len(endpoint) <= 253 or not all(re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part) for part in endpoint.split(".")) or str(ipaddress.IPv4Address(public_ipv4)) != public_ipv4:
    raise SystemExit("The inventory endpoint labels are invalid.")
info = root.lstat()
if os.geteuid() != 0 or not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
    raise SystemExit("The review directory must be a fresh root-owned private directory.")
archive_path = root / "source.tar"
info = archive_path.lstat()
if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != 0 or info.st_mode & 0o077 or info.st_size > 8 * 1024 * 1024:
    raise SystemExit("The reviewed source archive is not a bounded owned regular file.")
raw = archive_path.read_bytes()
if not re.fullmatch(r"[a-f0-9]{40}", commit) or not re.fullmatch(r"[a-f0-9]{64}", expected) or hashlib.sha256(raw).hexdigest() != expected:
    raise SystemExit("The source archive does not match the independently reviewed pinned hash.")
source = root / "source"
source.mkdir(mode=0o700)
with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
    members = archive.getmembers()
    if not 1 <= len(members) <= 128 or archive.pax_headers.get("comment") != commit:
        raise SystemExit("The archive commit or member count does not match.")
    seen, total = set(), 0
    for member in members:
        path = PurePosixPath(member.name)
        if (path.is_absolute() or any(part in (".", "..") for part in path.parts) or str(path) in seen or
                not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", part) for part in path.parts) or
                not (member.isdir() or member.isfile()) or member.mode & 0o7000 or
                not (member.isdir() and path.parts == ("tools",) or path.parts[:2] == ("tools", "router-tunnel-host")) or
                not 0 <= member.size <= 1024 * 1024):
            raise SystemExit("The pinned archive contains an unexpected path, link, type or size.")
        seen.add(str(path)); total += member.size
    if total > 8 * 1024 * 1024:
        raise SystemExit("The source archive exceeds its reviewed size limit.")
    # Data filter ignores archive owner/group and blocks paths outside the new
    # destination. Links and special files were already rejected above.
    archive.extractall(source, filter="data")
programs = source / "tools/router-tunnel-host"
summary = {"kind": "router-tunnel-owner-readonly-review", "systemReadOnly": True,
           "reviewDirectory": str(root), "sourceCommit": commit, "sourceArchiveSha256": expected,
           "draftEndpoint": endpoint, "draftPublicAddress": public_ipv4,
           "productionTunnelsVerified": False, "managementTransports": []}
commands = (
    ("inventory", [str(programs / "installer.py"), "inventory", "--draft-endpoint", endpoint, "--draft-public-address", public_ipv4], 180),
    ("dependencies", [str(programs / "dependencies.py"), "plan", "--bundle", str(root / "dependencies")], 900),
)
ok = True
for name, arguments, timeout in commands:
    output, errors = root / (name + ".json"), root / (name + ".errors.json")
    with output.open("xb") as out, errors.open("xb") as err:
        try:
            result = subprocess.run(["/usr/bin/python3", "-I", "-B", *arguments], stdin=subprocess.DEVNULL,
                stdout=out, stderr=err, env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C", "LC_ALL": "C"}, timeout=timeout)
            code = result.returncode
        except subprocess.TimeoutExpired:
            code = 124
    entry = {"exitCode": code, "reportFile": str(output), "errorFile": str(errors)}
    for file, field in ((output, "report"), (errors, "error")):
        if 0 < file.stat().st_size <= 4 * 1024 * 1024:
            try:
                entry[field] = json.loads(file.read_text())
            except (ValueError, UnicodeError):
                entry[field] = {"code": "non_json_output_retained_for_local_review"}
    summary[name] = entry
    ok = ok and code == 0
summary["completed"] = ok
serialized = json.dumps(summary, sort_keys=True, indent=2) + "\n"
(root / "summary.json").write_text(serialized)
print(serialized, end="")
raise SystemExit(0 if ok else 1)
PY
