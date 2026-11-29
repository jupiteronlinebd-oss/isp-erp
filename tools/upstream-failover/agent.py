"""Single-host control for operator-approved static RouterOS routes. Linux, Python 3."""
import base64
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Redirect refused")


def origin(value):
    url = urllib.parse.urlsplit(value)
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.path not in ("", "/") or url.query or url.fragment:
        raise ValueError("Expected an HTTPS origin")
    return value.rstrip("/")


def call(base, path, auth, method="GET", data=None):
    request = urllib.request.Request(origin(base) + path, method=method,
        headers={"Authorization": auth, "Accept": "application/json", "Content-Type": "application/json"},
        data=None if data is None else json.dumps(data).encode())
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=7) as response:
        body = response.read(262145)
        if len(body) > 262144:
            raise ValueError("Response exceeded limit")
        return json.loads(body) if body else None


def observation(rule, now):
    if rule.get("desired") not in ("primary", "backup"):
        return None
    times = []
    for key in ("primary_stamp", "backup_stamp"):
        stamp = datetime.datetime.fromisoformat(rule[key].replace("Z", "+00:00"))
        if stamp.tzinfo is None:
            stamp = stamp.replace(tzinfo=datetime.timezone.utc)
        if not -5 <= now - stamp.timestamp() <= 120:
            return None
        times.append(stamp.timestamp())
    return times


def qualify(state, rule, now):
    times = observation(rule, now)
    if not times:
        state["samples"] = 0
        return False
    previous = state.get("stamps")
    if state.get("revision") != rule["revision"] or state.get("want") != rule["desired"] or now - state.get("observed", 0) > 120:
        state.update(samples=0, stamps=None, revision=rule["revision"], want=rule["desired"])
        previous = None
    # Require both links to have been sampled again. Re-reading the same poll
    # or receiving mismatched out-of-order data cannot accumulate confirmations.
    if previous and any(a <= b for a, b in zip(times, previous)):
        return False
    state.update(samples=min(3, state.get("samples", 0)+1), stamps=times, observed=now)
    return state["samples"] >= 3 and now - state.get("last_write", 0) >= 300


def apply(binding, desired, live, reader, writer):
    main, alt = binding["primary"], binding["backup"]
    if main["id"] == alt["id"] or main["gateway"] == alt["gateway"]:
        raise ValueError("Distinct static route pair required")
    distances = [main["distance"], alt["distance"], binding["shift_distance"]]
    if not all(type(v) is int and 1 <= v <= 255 for v in distances) or distances != sorted(set(distances)):
        raise ValueError("Invalid primary/backup/shift distances")
    def verify(which):
        if not re.fullmatch(r"\*[A-Fa-f0-9]+", which["id"]):
            raise ValueError("Invalid local route ID")
        row = reader(which["id"])
        if row.get(".id") != which["id"] or row.get("dst-address") != binding["destination"] or row.get("routing-table", "main") != binding["table"] or row.get("gateway") != which["gateway"] or row.get("comment") != which["comment"] or not which["comment"] or row.get("dynamic") != "false" or row.get("disabled") != "false":
            raise ValueError("Static route identity or operator state changed")
        return int(row["distance"])
    current = verify(main)
    if verify(alt) != alt["distance"] or current not in (main["distance"], binding["shift_distance"]):
        raise ValueError("Route preference changed outside the configured pair")
    target = main["distance"] if desired == "primary" else binding["shift_distance"]
    if current == target:
        return desired, False
    if not live:
        return "held", False
    writer(main["id"], target)
    if verify(main) != target:
        raise ValueError("Router readback not confirmed")
    return desired, True


def pass_once(cfg, state, save):
    erp = origin(cfg["erp_origin"])
    auth = "Bearer " + os.environ[cfg["agent_token_env"]]
    batch = call(erp, "/api/upstream-agent", auth)
    if batch.get("tenant") != cfg["tenant"]:
        raise ValueError("Installation mismatch")
    active = {r["key"] for r in batch["rules"]}
    for key in set(state) - active:
        del state[key]
    for rule in batch["rules"]:
        key = rule["key"]
        binding = cfg["routes"].get(key)
        if not binding:
            continue
        record = state.setdefault(key, {})
        if not qualify(record, rule, time.time()):
            continue
        def request(suffix, method="GET", data=None):
            secret = os.environ[binding["username_env"]] + ":" + os.environ[binding["password_env"]]
            return call(binding["router_origin"], "/rest/ip/route/" + suffix,
                        "Basic " + base64.b64encode(secret.encode()).decode(), method, data)
        def authorized_write(route, target):
            latest = call(erp, "/api/upstream-agent", auth)
            current = next((r for r in latest.get("rules", []) if r.get("key")==key), None)
            if latest.get("tenant") != cfg["tenant"] or not current or current.get("revision") != rule["revision"] or current.get("desired") != rule["desired"] or not observation(current, time.time()):
                raise ValueError("Rule changed before route update")
            request(route, "PATCH", {"distance":str(target)})
        try:
            status, written = apply(binding, rule["desired"], cfg.get("allow_writes") is True, request,
                    authorized_write)
        except (OSError, ValueError, KeyError, TypeError):
            # A lost response may mean the router accepted the change.
            record["last_write"] = time.time()
            status, written = "held", False
        if written:
            record["last_write"] = time.time()
        save()
        receipt = [rule["revision"], status]
        if record.get("receipt") != receipt:
            call(erp, "/api/upstream-agent", auth, "POST", {"tenant":cfg["tenant"],"key":key,
                 "revision":rule["revision"],"stamp":rule["primary_stamp"],"state":status})
            record["receipt"] = receipt
    save()


def main():
    import fcntl
    config, state_path = [Path(v) for v in sys.argv[1:]]
    os.umask(0o077)
    with state_path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        state = json.loads(state_path.read_text()) if state_path.exists() else {}
        def save():
            tmp = state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(state))
            tmp.replace(state_path)
        while True:
            try:
                pass_once(json.loads(config.read_text()), state, save)
            except (ValueError, KeyError, TypeError, OSError):
                print("Observation, route verification or receipt unavailable", file=sys.stderr, flush=True)
            time.sleep(30)


if __name__ == "__main__":
    main()
