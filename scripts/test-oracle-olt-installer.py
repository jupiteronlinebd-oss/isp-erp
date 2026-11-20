#!/usr/bin/env python3
"""Static fail-closed checks for the Oracle Ubuntu OLT installer."""
from pathlib import Path

installer = Path("scripts/install-oracle-ubuntu-olt.sh").read_text()
lock_check = installer.index('if [[ ! -f /opt/jupiterbd-olt/package-lock.json ]]')
first_mutation = installer.index('useradd --system')
assert lock_check < first_mutation, "lockfile gate must precede user creation"
assert lock_check < installer.index('install -d -m 0755'), "lockfile gate must precede directory creation"
assert "npm ci --omit=dev --ignore-scripts" in installer
assert "systemctl enable --now" in installer.split('echo "Then explicitly run:')[-1], "activation must be an instruction only"
assert "systemctl daemon-reload" in installer
assert 'refusing overwrite' in installer
preflight = Path("scripts/oracle-ubuntu-olt-preflight.sh").read_text()
assert "validate-oracle-olt-config.py" in preflight
assert "passes offline structure validation" in preflight
print("Oracle OLT installer and host preflight fail-closed static checks passed")
