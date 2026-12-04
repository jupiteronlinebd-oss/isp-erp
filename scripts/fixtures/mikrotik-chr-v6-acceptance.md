# Optional pristine RouterOS v6 acceptance image

This is an additional tunnel-client acceptance lane. It does not replace the
Oracle publisher, its immutable v7 factory image, the frozen Agent tests, or a
production router disk. The native run is **pending**. Download and checksum
verification alone are not RouterOS acceptance.

## Reviewed upstream pin

On 2026-12-03, MikroTik's [official v6 changelog](https://mikrotik.com/download/changelogs?versionFilter=6.49)
listed **6.49.23** as Stable and Long-term, published 2026-10-09. Selecting
Stable / 6.49.23 on the [official CHR download page](https://mikrotik.com/download/chr)
returned the `RAW disk` entry and SHA256 below. A separate download of that
exact HTTPS artifact matched the published checksum. The download page calls
the architecture `x86`; the [CHR installation manual](https://manual.mikrotik.com/docs/getting-started/installation-and-upgrade/install/chr-installation/)
describes CHR's x86_64 virtual-machine target. The fixture uses QEMU x86_64 with
software emulation on the Oracle ARM64 host.

| Artifact | Bytes | SHA256 |
| --- | ---: | --- |
| `chr-6.49.23.img.zip` | 34,254,703 | `3d66bfa399c2cd56f18f9912978ad8baa05b0a2b7f391fe71484ad85d16f3dd3` |
| Sole member `chr-6.49.23.img` | 67,108,864 | `450e44976e833f201582872b6bd6fe879c3d15b13acc02679fc0054cc616e557` |

The machine-readable evidence is
[`mikrotik-chr-v6-pin.json`](mikrotik-chr-v6-pin.json). The ZIP hash is published
by MikroTik and independently measured. The raw hash is independently measured
from the sole ZIP member, including successful ZIP CRC verification. Neither
artifact has been booted as part of recording this pin.

## Prepare a separate image for the owner-reviewed run

Use the exact reviewed repository checkpoint. The following preparation only
creates files in a fresh private temporary directory and downloads the pinned
public archive. It does not start a guest, install packages, modify services,
change a live CHR image, or write under the canonical factory directory.

```bash
umask 077
qa_v6_dir=$(mktemp -d /var/tmp/jupiter-v6-acceptance.XXXXXXXX)
python3 - scripts/fixtures/mikrotik-chr-v6-pin.json "$qa_v6_dir" <<'PY'
import hashlib, json, os, pathlib, sys, time, urllib.request, zipfile

pin = json.loads(pathlib.Path(sys.argv[1]).read_text())
assert pin['version'] == '6.49.23'
assert pin['source']['file'] == 'chr-6.49.23.img.zip'
assert pin['image']['zipMember'] == 'chr-6.49.23.img'
destination = pathlib.Path(sys.argv[2])
info = destination.lstat()
assert destination.is_dir() and not destination.is_symlink()
assert info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0
assert not any(destination.iterdir())
archive = destination / pin['source']['file']
image = destination / pin['image']['zipMember']
assert pin['source']['url'].startswith('https://download.mikrotik.com/routeros/6.49.23/')
deadline = time.monotonic() + 120
with urllib.request.urlopen(pin['source']['url'], timeout=30) as response:
    assert response.url == pin['source']['url']
    digest, total = hashlib.sha256(), 0
    with archive.open('xb') as output:
        while chunk := response.read(1024 * 1024):
            total += len(chunk)
            assert total <= pin['source']['bytes'] and time.monotonic() < deadline
            digest.update(chunk)
            output.write(chunk)
assert total == pin['source']['bytes'] and digest.hexdigest() == pin['source']['sha256']
with zipfile.ZipFile(archive) as source:
    members = source.infolist()
    assert len(members) == 1 and members[0].filename == pin['image']['zipMember']
    assert members[0].file_size == pin['image']['bytes']
    digest, total = hashlib.sha256(), 0
    with source.open(members[0]) as stream, image.open('xb') as output:
        while chunk := stream.read(1024 * 1024):
            total += len(chunk)
            assert total <= pin['image']['bytes']
            digest.update(chunk)
            output.write(chunk)
assert total == pin['image']['bytes'] and digest.hexdigest() == pin['image']['sha256']
os.chmod(archive, 0o400)
os.chmod(image, 0o400)
print(json.dumps({'preparedImage': str(image), 'sha256': digest.hexdigest(), 'nativeRunCompleted': False}))
PY
```

If this command fails, keep its incomplete directory for review; do not pass
that image to the runner. The hashes are taken from the reviewed checkpoint,
not a new checksum fetched immediately before execution.

## Native acceptance, after preparation succeeds

The Oracle host must already have its accepted v7.24.5 factory image and normal
QEMU / OpenSSL / Python / Node fixture dependencies. The existing v7 image and
its root-owned read-only manifest remain unchanged. Run the additional lane
from the same reviewed checkpoint:

```bash
python3 scripts/test-mikrotik-tunnel-chr.py \
  --client-image-v6 "$qa_v6_dir/chr-6.49.23.img" \
  --output "$qa_v6_dir/native-v6-result.json"
```

The runner copies images into a separate temporary directory and uses
snapshot-only QEMU guests with restricted fixture networking. The gateway
remains v7.24.5; the client must report v6.49. The receipt records the actual
observed client version. A current successful receipt must be reviewed before
claiming native v6 support.

The v6 lane covers real L2TP/IPsec, SSTP and OpenVPN private-tunnel traffic;
the copied one-line's CA bootstrap from an empty user certificate store;
verified HTTPS ticket download; password-over-verified-TLS OpenVPN and its
explicit legacy SHA1 profile; existing selected-certificate behavior; replay,
foreign-hardware and modern-v7/WireGuard rejection before CA writes; matching
certificate and script/scheduler preservation. WireGuard is rejected on v6.

To avoid the existing serial fixture's 240-byte UART command limit, the runner
stages the **identical copied one-line** through bounded serial chunks and
imports it locally. It fetches no initial trust material over the network.
This exercises RouterOS parsing and the subsequent verified HTTPS operation;
it does not claim interactive terminal paste-length validation.
