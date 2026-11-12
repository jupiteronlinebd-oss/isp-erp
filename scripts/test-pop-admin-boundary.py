#!/usr/bin/env python3
"""Static regression guard: branches.manage must not bypass POP scope."""
from pathlib import Path
import re
source=(Path(__file__).resolve().parents[1]/"app/routes/pop.$section.tsx").read_text()
match=re.search(r"function isPopAdmin\([^)]*\):boolean\s*\{([^}]*)\}",source)
assert match, "isPopAdmin helper missing"
body=match.group(1)
assert 'actor.role === "admin"' in body and 'actor.role === "super_admin"' in body
assert 'hasPermission' not in body and 'branches.manage' not in body, "Permission-based global POP bypass detected"
assert "const allowedIds=isPopAdmin(actor)?null:await scopedPopIds(db,actor.staffId)" in source
assert "if (!isPopAdmin(actor))" in source
print("PASS: only admin roles bypass assigned POP scope")
