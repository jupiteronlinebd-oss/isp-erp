#!/usr/bin/env python3
"""Static fail-closed guards for the POP route; no production access."""
from pathlib import Path

source = Path("app/routes/pop.$section.tsx").read_text(encoding="utf-8")
checks = {
    "staff session": "getStaffSession(env,request)",
    "management permission": 'hasPermission(session,"branches.manage")',
    "finance permission": 'hasPermission(actor,"payments.manage")',
    "same-origin POST": "if(!isSameOrigin(request))",
    "branch scope query": "staff_branch_scopes",
    "fail-closed scoped reads": 'POP query missing scope anchor',
    "scoped writes": 'POP outside assigned branch scope',
}
missing = [name for name, fragment in checks.items() if fragment not in source]
if missing:
    raise SystemExit("POP security regression: missing " + ", ".join(missing))
print("POP static security guards present (not a runtime authorization test)")
