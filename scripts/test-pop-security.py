#!/usr/bin/env python3
"""Static fail-closed guards for the POP route; no production access."""
from pathlib import Path

source = Path("app/routes/pop.$section.tsx").read_text(encoding="utf-8")
checks = {
    "staff session": "getStaffSession(env,request)",
    "shared route policy imported": 'canAccessPopSection',
    "management policy applied after authentication": 'if(!canAccessPopSection(session,"list"))',
    "finance policy applied after management gate": 'if(!canAccessPopSection(actor,section))',
    "same-origin POST": "if(!isSameOrigin(request))",
    "branch scope query": "staff_branch_scopes",
    "fail-closed scoped reads": 'POP query missing scope anchor',
    "scoped writes": 'POP outside assigned branch scope',
    "invoice ownership": 'SELECT id FROM invoices WHERE id=? AND customer_id=?',
    "invoice customer required": 'Select a customer when linking an invoice.',
    "positive integer identifiers": 'Customer and invoice IDs must be positive integers.',
    "calendar-valid payment date": "validPaymentDate",
    "payment date year guard": "Number(parsedDate[1])>=100",
    "calendar-valid settlement date": "validSettlementDate",
    "calendar-valid funding date": "validFundingDate",
    "tariff date validation": "validTariffDate(from)",
    "tariff date order": "from&&to&&from>to",
    "tariff and notice POP IDs": "Number.isSafeInteger(popId)||popId<=0",
    "admin status update POP ID": 'rawId===null||!/^[0-9]+$/.test(String(rawId).trim())||!Number.isSafeInteger(id)||id<=0||!["active","inactive","maintenance"].includes(status)',
    "POP location hierarchy IDs": "Zone, Sub Zone and Box IDs must be positive integers.",
    "zone must exist": "Selected Zone does not exist.",
    "hierarchy zone parent": "Select a Zone before Sub Zone or Box.",
    "hierarchy sub-zone parent": "Select a Sub Zone before Box.",
    "raw location identifier validation": "Location IDs must be positive whole numbers.",
    "raw POP identifier validation": "Select a valid positive whole-number POP ID.",
    "status ID coercion guard": 'rawId===null||!/^[0-9]+$/.test(String(rawId).trim())',
}
missing = [name for name, fragment in checks.items() if fragment not in source]
if missing:
    raise SystemExit("POP security regression: missing " + ", ".join(missing))
print("POP static security guards present (not a runtime authorization test)")
