"""Native CHR launch parameters. QA always uses the pristine image and fixture-only network."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

STATE = Path("/var/lib/mikrotik-chr")
CLEAN = Path("/usr/local/share/mikrotik-chr/chr-arm64-clean.qcow2")
FIRMWARE = Path("/usr/share/AAVMF")
RUNTIME = Path("/run/mikrotik-chr")
MANAGEMENT = (("tcp", 18729, 8729), ("udp", 18161, 161), ("tcp", 18291, 8291), ("tcp", 18022, 22))
VPN = (("udp", 13231, 13231), ("udp", 500, 500), ("udp", 4500, 4500), ("udp", 1701, 1701), ("tcp", 18443, 443))


def machine(disk, nvram, first, permanent=False, ports=16):
    kvm = os.access("/dev/kvm", os.R_OK | os.W_OK)
    args = ["qemu-system-aarch64", "-nodefaults", "-machine", "virt", "-accel", "kvm" if kvm else "tcg",
            "-cpu", "host" if kvm else "max", "-m", "1024", "-smp", "1", "-display", "none", "-monitor", "none",
            "-drive", f"if=pflash,format=raw,readonly=on,file={FIRMWARE}/AAVMF_CODE.fd",
            "-drive", f"if=pflash,format=raw,file={nvram}",
            "-drive", f"id=disk,if=none,format=qcow2,file={disk}", "-device", "virtio-blk-pci,drive=disk,bootindex=1",
            "-netdev", first, "-device", "virtio-net-pci,netdev=wan,romfile=,mac=02:52:01:00:00:01"]
    for n in range(2, ports+1):
        args += ["-netdev", f"hubport,id=lan{n},hubid={n}",
                 "-device", f"virtio-net-pci,netdev=lan{n},romfile=,mac=02:52:01:00:00:{n:02x}"]
        if permanent:
            args += ["-netdev", f"stream,id=link{n},server=on,addr.type=unix,addr.path={RUNTIME}/ether{n}.sock",
                     "-netdev", f"hubport,id=peer{n},hubid={n},netdev=link{n}"]
    return args


def qa_args(directory, nic):
    # The installer owns this read-only, unbooted disk. Never open the active disk or its secrets.
    if platform.machine() != "aarch64" or not CLEAN.is_file() or CLEAN.is_symlink():
        raise RuntimeError("Install the clean ARM64 lab image on an ARM64 host first")
    if CLEAN.stat().st_uid or CLEAN.stat().st_mode & 0o222:
        raise RuntimeError("QA requires a root-owned read-only backing image")
    manifest = json.loads(CLEAN.with_suffix(".json").read_text())
    with CLEAN.open("rb") as src:
        digest = hashlib.file_digest(src, "sha256").hexdigest()
    if manifest["version"] != "7.24.5" or digest != manifest["sha256"]:
        raise RuntimeError("Native acceptance requires the verified pristine 7.24.5 backing file")
    disk = directory / "test.qcow2"
    nvram = directory / "test-vars.fd"
    shutil.copyfile(FIRMWARE / "AAVMF_VARS.fd", nvram)
    subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "qcow2", "-b", str(CLEAN), str(disk)], check=True)
    # The telemetry test expects exactly one Ethernet interface.
    args = machine(disk, nvram, nic.replace("id=fixture,", "id=wan,", 1), ports=1)
    return args + ["-serial", "stdio", "-no-reboot"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["run"])
    parser.parse_args()
    cfg = json.loads((STATE / "settings.json").read_text())
    import ipaddress
    bind = str(ipaddress.IPv4Address(cfg["vpn_bind"]))
    forwards = [f"hostfwd={p}:127.0.0.1:{h}-:{g}" for p,h,g in MANAGEMENT]
    forwards += [f"hostfwd={p}:{bind}:{h}-:{g}" for p,h,g in VPN]
    argv = machine(STATE / "chr-arm64.qcow2", STATE / "guest/uefi.fd",
                   "user,id=wan,ipv6=off," + ",".join(forwards), True)
    argv += ["-chardev", f"socket,id=console,path={RUNTIME}/console.sock,server=on,wait=off",
             "-serial", "chardev:console"]
    os.execvp(argv[0], argv)
