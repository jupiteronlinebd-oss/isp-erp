#!/usr/bin/env bash
# Reviewed preparation: dependency plan, host-local identity, public ERP trust,
# an optional issued public controller certificate, and an explicitly requested
# isolated firewall probe. No package or service installation.
# Run as the owner account that already accesses the existing private checkout.
set -Eeuo pipefail
set +x
set +a
umask 077
usage() {
  printf 'Usage: %s COMMIT_SHA HOST_ARCHIVE_SHA256 HOST_ID TENANT_ID VPN_ENDPOINT CONTROL_ORIGIN ERP_ORIGIN [REPO_PATH [PUBLIC_CONTROL_TLS_ARTIFACT]]\n' "${0##*/}" >&2
}
if (( $# < 7 || $# > 9 )); then
  usage
  exit 2
fi
jrt_sha=$1
jrt_archive_sha256=$2
jrt_host=$3
jrt_tenant=$4
jrt_endpoint=$5
jrt_control=$6
jrt_erp=$7
jrt_repo=${8-/opt/jupiterbd/isp-erp}
jrt_tls_artifact=${9-}
if [[ ! "$jrt_sha" =~ ^[a-f0-9]{40}$ || ! "$jrt_archive_sha256" =~ ^[a-f0-9]{64}$ ]]; then
  printf 'Use a complete reviewed commit and independent archive checksum.\n' >&2
  usage
  exit 2
fi
# Only public arguments are passed to the parser. Validate before Git or sudo.
/usr/bin/python3 -I -B - "$jrt_host" "$jrt_tenant" "$jrt_endpoint" "$jrt_control" "$jrt_erp" "$jrt_repo" "$jrt_tls_artifact" <<'CHECK_ARGS'
import ipaddress, re, sys
from pathlib import Path
from urllib.parse import urlsplit
host, tenant, endpoint, control, erp, repository, tls_artifact = sys.argv[1:]
def endpoint_value(value):
    if not 0 < len(value) <= 253:
        raise ValueError()
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        if value != value.lower() or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in value.split(".")):
            raise ValueError()
    else:
        if str(address) != value or address.is_unspecified or address.is_multicast:
            raise ValueError()
def origin(value):
    parsed = urlsplit(value)
    if len(value) > 512 or parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.password is not None or parsed.path or parsed.query or parsed.fragment:
        raise ValueError()
    endpoint_value(parsed.hostname)
    port = parsed.port or 443
    normalized = "https://" + ("[" + parsed.hostname + "]" if ":" in parsed.hostname else parsed.hostname) + (":" + str(port) if port != 443 else "")
    if not 1 <= port <= 65535 or normalized != value:
        raise ValueError()
try:
    if not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", item) for item in (host, tenant)):
        raise ValueError()
    endpoint_value(endpoint)
    origin(control); origin(erp)
    if control == erp:
        raise ValueError()
    path = Path(repository)
    if not 0 < len(repository) <= 4096 or not path.is_absolute() or ".." in path.parts or any(ord(char) < 32 or ord(char) == 127 for char in repository) or not path.is_dir():
        raise ValueError()
    if tls_artifact and not re.fullmatch(r"docs/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\.json", tls_artifact):
        raise ValueError()
except (ValueError, OSError):
    print("Use valid public IDs, a normalized endpoint, distinct HTTPS origins and the existing absolute repository path.", file=sys.stderr)
    raise SystemExit(2)
CHECK_ARGS
jrt_review=''
trap 'jrt_status=$?; if (( jrt_status != 0 )); then printf "Enrollment stopped (exit %s). Retained review directory: %s\n" "$jrt_status" "${jrt_review:-not-created}" >&2; fi' EXIT
unset jrt_origin
if ! jrt_origin=$(git -c safe.directory="$jrt_repo" -C "$jrt_repo" remote get-url --all origin 2>/dev/null); then
  printf 'The existing ERP checkout origin could not be read.\n' >&2
  exit 1
fi
# Credential-bearing HTTPS origins are parsed via stdin and never logged.
if ! printf '%s' "$jrt_origin" | /usr/bin/python3 -I -B -c '
import re, sys
from urllib.parse import urlsplit
origin = sys.stdin.read(8193)
try:
    if not 0 < len(origin) <= 8192 or any(ord(char) <= 32 or ord(char) == 127 for char in origin):
        raise ValueError()
    if not re.fullmatch(r"(?:git@)?github\.com:jupiteronlinebd-oss/isp-erp(?:\.git)?", origin):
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
  printf 'The existing checkout origin is not the expected GitHub repository.\n' >&2
  exit 1
fi
unset jrt_origin
if ! git -c safe.directory="$jrt_repo" -C "$jrt_repo" cat-file -e "${jrt_sha}^{commit}" 2>/dev/null; then
  if ! GIT_TERMINAL_PROMPT=0 git -c safe.directory="$jrt_repo" -c gc.auto=0 -c maintenance.auto=false -C "$jrt_repo" fetch --no-tags --no-write-fetch-head --no-recurse-submodules origin "$jrt_sha" >/dev/null 2>&1; then
    printf 'The pinned fetch failed. Check existing Git access locally; the checkout was not changed.\n' >&2
    exit 1
  fi
fi
[[ "$(git -c safe.directory="$jrt_repo" -C "$jrt_repo" cat-file -t "$jrt_sha")" == commit ]]
jrt_source_stage=$(mktemp -d /tmp/jupiter-vpn-enrollment-source.XXXXXXXX)
jrt_archive_paths=(tools/router-tunnel-host)
if [[ -n "$jrt_tls_artifact" ]]; then
  jrt_archive_paths+=("$jrt_tls_artifact")
fi
git -c safe.directory="$jrt_repo" -c tar.umask=0000 -C "$jrt_repo" archive --format=tar --output="$jrt_source_stage/source.tar" "$jrt_sha" -- "${jrt_archive_paths[@]}"
jrt_review=$(sudo /usr/bin/mktemp -d /var/tmp/jupiter-vpn-enrollment-review.XXXXXXXX)
sudo /usr/bin/install -o root -g root -m 0600 -- "$jrt_source_stage/source.tar" "$jrt_review/source.tar"
sudo /usr/bin/python3 -I -B - "$jrt_review" "$jrt_sha" "$jrt_archive_sha256" "$jrt_host" "$jrt_tenant" "$jrt_endpoint" "$jrt_control" "$jrt_erp" "$jrt_tls_artifact" <<'PY'
import hashlib, io, json, os, re, stat, subprocess, sys, tarfile
from pathlib import Path, PurePosixPath
os.umask(0o077)
root = Path(sys.argv[1])
commit, expected, host, tenant, endpoint, control, erp, tls_artifact = sys.argv[2:]
destination = Path("/etc/jupiter-router-tunnel-enrollment")
def guarded_directory(path, private=False):
    for item in [path, *path.parents]:
        info = item.lstat()
        sticky = item in (Path("/tmp"), Path("/var/tmp")) and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 and not sticky or item == path and private and info.st_mode & 0o077:
            raise SystemExit("The reviewed staging path is not root-owned and protected.")
if os.geteuid() != 0:
    raise SystemExit("The identity operation requires the authorized root terminal.")
guarded_directory(root, private=True)
archive_path = root / "source.tar"
info = archive_path.lstat()
if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != 0 or info.st_mode & 0o077 or info.st_size > 8 * 1024 * 1024:
    raise SystemExit("The source archive is not a bounded private root-owned file.")
raw = archive_path.read_bytes()
if not re.fullmatch(r"[a-f0-9]{40}", commit) or not re.fullmatch(r"[a-f0-9]{64}", expected) or hashlib.sha256(raw).hexdigest() != expected:
    raise SystemExit("The archive does not match the independently reviewed hash.")
source = root / "source"
source.mkdir(mode=0o700)
hashes = {}
with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
    members = archive.getmembers()
    if not 1 <= len(members) <= 128 or archive.pax_headers.get("comment") != commit:
        raise SystemExit("The archive commit or member count does not match.")
    seen, total = set(), 0
    for member in members:
        path = PurePosixPath(member.name)
        if (path.is_absolute() or str(path) != member.name.rstrip("/") or any(part in (".", "..") for part in path.parts) or str(path) in seen or
                not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", part) for part in path.parts) or
                not (member.isdir() or member.isfile()) or member.mode & 0o7000 or
                not (member.isdir() and path.parts == ("tools",) or path.parts[:2] == ("tools", "router-tunnel-host") or
                     tls_artifact and (str(path) == tls_artifact and member.isfile() or path.parts == ("docs",) and member.isdir())) or
                not 0 <= member.size <= 1024 * 1024):
            raise SystemExit("The archive contains an unexpected path, link, type or size.")
        seen.add(str(path)); total += member.size
        if member.isfile():
            hashes[str(path)] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
    required = {"tools/router-tunnel-host/" + name for name in ("enrollment.py", "dependencies.py", "firewall.py")}
    if tls_artifact:
        required.add(tls_artifact)
    if total > 8 * 1024 * 1024 or not required <= hashes.keys():
        raise SystemExit("The archive is oversized or lacks a reviewed preparation program.")
    archive.extractall(source, filter="data")
for relative, expected_file in hashes.items():
    path = source / relative
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or hashlib.sha256(path.read_bytes()).hexdigest() != expected_file:
        raise SystemExit("An extracted source file failed its archive hash check.")
    path.chmod(0o600)
(root / "source-files.sha256.json").write_text(json.dumps(hashes, sort_keys=True) + "\n")
program = source / "tools/router-tunnel-host/enrollment.py"
programs = program.parent
public_spec = {"schemaVersion": 1, "hostId": host, "tenantId": tenant, "vpnEndpoint": endpoint, "controlOrigin": control, "erpOrigin": erp}
spec_path = root / "public-spec.json"
spec_path.write_text(json.dumps(public_spec, sort_keys=True) + "\n")
summary = {"schemaVersion": 1, "kind": "router-tunnel-owner-public-enrollment", "sourceCommit": commit,
           "sourceArchiveSha256": expected, "enrollmentProgramSha256": hashes["tools/router-tunnel-host/enrollment.py"],
           "reviewDirectory": str(root), "stagedSourceDirectory": str(programs), "identityDirectory": str(destination), "activated": False,
           "productionTunnelsVerified": False, "managementTransports": [],
           "preparationScope": {"protectedIdentityFiles": True, "publicArtifactDownloads": True, "isolatedTemporaryFirewallProbe": True,
                                  "issuedPublicControlCertificate": bool(tls_artifact), "installedPackagesChanged": False,
                                  "hostFilterRulesChanged": False, "servicesStarted": False, "workerSecretsUploaded": False},
           "recovery": {"reportCommand": ["sudo", "/usr/bin/python3", "-I", "-B", str(program), "report", "--directory", str(destination)],
                        "erpTrustCommand": ["sudo", "/usr/bin/python3", "-I", "-B", str(program), "erp-trust", "--directory", str(destination)]}}
def emit(code):
    serialized = json.dumps(summary, sort_keys=True, indent=2) + "\n"
    (root / "public-summary.json").write_text(serialized)
    print(serialized, end="")
    raise SystemExit(code)
def operation(name, executable, arguments, project, timeout=120):
    output, errors = root / (name + ".public.json"), root / (name + ".private-errors.txt")
    code = 124
    print("Preparing " + name + "; private evidence remains in the review directory.", file=sys.stderr, flush=True)
    # Program outputs are deliberately public-only. Preserve unexpected stderr
    # locally and never copy it into the terminal summary.
    with output.open("xb") as out, errors.open("xb") as err:
        try:
            code = subprocess.run(["/usr/bin/python3", "-I", "-B", str(executable), *arguments], stdin=subprocess.DEVNULL,
                stdout=out, stderr=err, close_fds=True, env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}, timeout=timeout).returncode
        except subprocess.TimeoutExpired:
            pass
        except OSError:
            code = 126
    entry = {"exitCode": code, "publicReportFile": str(output), "privateErrorFile": str(errors)}
    for path in (output, errors):
        if 0 < path.stat().st_size <= 1024 * 1024:
            try:
                report = json.loads(path.read_text())
                if type(report) is dict and path == output and code == 0:
                    entry["report"] = project(report)
                elif type(report) is dict and report.get("ok") is False and re.fullmatch(r"[a-z_]{1,80}", report.get("code", "")):
                    entry["code"] = report["code"]
                    if report.get("certainty") in ("rejected", "unknown"):
                        entry["certainty"] = report["certainty"]
                    # These diagnostics are already validated and bounded by the
                    # pinned dependency tool; no raw command output is returned.
                    if name == "dependencies":
                        for field in ("packageChanges", "destination", "directoryConflicts", "directoryConflictsTruncated"):
                            if field in report and len(json.dumps(report[field])) <= 32768:
                                entry[field] = report[field]
            except Exception:
                pass
    if code == 0 and "report" not in entry:
        entry.update(exitCode=1, code="public_report_invalid")
    elif code != 0 and "code" not in entry:
        entry["code"] = "preparation_stage_timeout" if code == 124 else "preparation_stage_failed"
    return entry
def public_identity(value):
    if value.get("kind") != "router-tunnel-public-enrollment" or value.get("activated") is not False or value.get("spec") != public_spec:
        raise ValueError()
    return value
def public_trust(value):
    if value.get("kind") != "router-tunnel-public-installer-trust" or value.get("activated") is not False or value.get("installerTrust", {}).get("origin") != erp:
        raise ValueError()
    return value
def public_control_tls(value):
    if (value.get("kind") != "router-tunnel-public-control-certificate" or value.get("activated") is not False or
            value.get("keysRotated") is not False or value.get("csrSha256") != summary["identity"]["report"]["controlTls"]["csrSha256"]):
        raise ValueError()
    return value
def dependency_summary(value):
    plan, digest = value["plan"], value["planSha256"]
    if plan.get("kind") != "router-tunnel-dependency-plan" or plan.get("systemReadOnly") is not True or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError()
    result = {"planSha256": digest, "planFile": str(root / "dependencies/plan.json"), "resolver": plan["resolver"],
              "newPackages": [{key: item[key] for key in ("name", "version", "architecture", "sha256", "bytes", "url")} |
                              {"maintainerScripts": item["review"]["maintainerScripts"], "units": item["review"]["units"]} for item in plan["newPackages"]],
              "packageUpgrades": plan["packageUpgrades"], "packageRemovals": plan["packageRemovals"], "existingServicesChanged": plan["existingServicesChanged"]}
    result["preservedDirectories"] = {
        "count": sum(len(item["review"].get("existingDirectories", [])) for item in plan["newPackages"]),
        "differences": [{"package": item["name"], **entry} for item in plan["newPackages"]
                        for entry in item["review"].get("preservedDirectoryDifferences", [])][:64],
        "differencesTruncated": sum(len(item["review"].get("preservedDirectoryDifferences", [])) for item in plan["newPackages"]) > 64,
        "recheckRequiredBeforeAndAfterInstall": True,
    }
    if "matchingOpenSslDev" in plan:
        result["matchingOpenSslDev"] = plan["matchingOpenSslDev"]
    return result
def probe_summary(value):
    if value.get("kind") != "router-tunnel-isolated-filter-probe" or value.get("hostFilterMutation") is not False:
        raise ValueError()
    return {"bootId": value["bootId"], "backend": value["backend"]["backend"], "version": value["backend"]["version"],
            "moduleSha256": value["backend"]["moduleSha256"], "tests": value["tests"], "hostFilterMutation": False}
summary["dependencies"] = operation("dependencies", programs / "dependencies.py", ["plan", "--bundle", str(root / "dependencies")], dependency_summary, timeout=900)
existing = destination.exists() or destination.is_symlink()
identity_arguments = ["report", "--directory", str(destination)] if existing else ["init", "--spec", str(spec_path), "--directory", str(destination)]
summary["identity"] = operation("identity", program, identity_arguments, public_identity)
summary["identity"]["action"] = "report_existing_without_regeneration" if existing else "initialize_fresh"
if tls_artifact:
    summary["controlTls"] = {"exitCode": 1, "code": "public_control_artifact_unverified"}
    try:
        artifact = json.loads((source / tls_artifact).read_text())
        if (type(artifact) is not dict or artifact.get("schemaVersion") != 1 or artifact.get("kind") != "router-tunnel-public-control-tls-artifact" or
                artifact.get("hostId") != host or artifact.get("controlOrigin") != control or summary["identity"]["exitCode"] != 0 or
                artifact.get("csrSha256") != summary["identity"]["report"]["controlTls"]["csrSha256"]):
            raise ValueError()
        for name in ("certificateSha256", "caSha256"):
            if not isinstance(artifact.get(name), str) or not re.fullmatch(r"[a-f0-9]{64}", artifact[name]):
                raise ValueError()
        for name in ("certificatePem", "caPem"):
            value = artifact.get(name)
            if not isinstance(value, str) or not 1 <= len(value) <= 16384 or not value.isascii() or "PRIVATE KEY" in value:
                raise ValueError()
        certificate_path, ca_path = root / "issued-control.pem", root / "issued-control-ca.pem"
        for path, key in ((certificate_path, "certificatePem"), (ca_path, "caPem")):
            with path.open("x") as output:
                output.write(artifact[key])
        summary["controlTls"] = operation("control-certificate", program,
            ["control-certificate", "--directory", str(destination), "--certificate-file", str(certificate_path),
             "--ca-file", str(ca_path), "--certificate-sha256", artifact["certificateSha256"], "--ca-sha256", artifact["caSha256"]], public_control_tls)
        summary["controlTls"]["publicArtifactSha256"] = hashes[tls_artifact]
    except Exception:
        pass
if summary["identity"]["exitCode"] == 0:
    summary["erpTrust"] = operation("erp-trust", program, ["erp-trust", "--directory", str(destination)], public_trust)
else:
    summary["erpTrust"] = {"exitCode": 1, "code": "identity_unconfirmed_trust_not_requested"}
summary["firewallProbe"] = operation("firewall-probe", programs / "firewall.py", ["probe", "--execute-isolated-probe"], probe_summary)
required_stages = ["dependencies", "identity", "erpTrust", "firewallProbe"] + (["controlTls"] if tls_artifact else [])
summary["completed"] = all(summary[name]["exitCode"] == 0 for name in required_stages)
if not summary["completed"]:
    summary["code"] = "preparation_incomplete_evidence_preserved"
emit(0 if summary["completed"] else 1)
PY
