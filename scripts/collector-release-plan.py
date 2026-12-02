#!/usr/bin/env python3
"""Print the reviewed SQL still needed by an isolated SQLite copy of the ERP."""
import re
import sqlite3
import sys
from pathlib import Path

MIGRATIONS=Path(__file__).resolve().parents[1]/"migrations"
RELEASE=("2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql","2026-12-09-collector-host-control.sql")
TOKENS=re.compile(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|\[([^\]]+)\]|[A-Za-z_][A-Za-z_0-9]*|[0-9]+|[^\s]""")
CREATE=re.compile(r"CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+([a-z_0-9]+)",re.I)
COLUMN="staff_passkey_required"
def norm(sql):
    tokens=[m[0] if m[0].startswith(("'",'"',"[")) else m[0].lower() for m in TOKENS.finditer(sql.strip().rstrip(";"))]
    if tokens[:1]==["create"] and "exists" in tokens[:7]:
        i=tokens.index("exists")
        if tokens[i-2:i+1]==["if","not","exists"]:
            del tokens[i-2:i+1]
    return tokens
def statements(name):
    buffer=[]
    for line in (MIGRATIONS/name).read_text(encoding="utf-8").splitlines(keepends=True):
        if line.lstrip().startswith("--"):
            continue
        buffer.append(line)
        statement="".join(buffer).strip()
        if statement.endswith(";") and sqlite3.complete_statement(statement):
            yield statement
            buffer.clear()
    if "".join(buffer).strip():
        raise ValueError("Incomplete source migration "+name)
def plan_statements(cx):
    output=[]
    for file in RELEASE:
        pending=[]
        for stmt in statements(file):
            m=CREATE.match(stmt)
            if m:
                kind,name=m.groups()
                row=cx.execute("SELECT type,sql FROM sqlite_schema WHERE name=? COLLATE NOCASE",(name,)).fetchone()
                if not row:
                    pending.append(stmt)
                elif row[0]!=kind.lower() or norm(row[1])!=norm(stmt):
                    raise ValueError("Existing object differs: "+name)
            elif stmt.startswith("ALTER TABLE hrm_staff_account_controls ADD COLUMN "+COLUMN+" "):
                columns=cx.execute("PRAGMA table_info(hrm_staff_account_controls)").fetchall()
                if not columns:
                    raise ValueError("Missing canonical account controls")
                col=next((v for v in columns if v[1]==COLUMN),None)
                if col is None:
                    pending.append(stmt)
                else:
                    table_sql=cx.execute("SELECT sql FROM sqlite_schema WHERE name='hrm_staff_account_controls'").fetchone()[0]
                    constraint=norm(stmt[stmt.index(COLUMN):])
                    full=norm(table_sql)
                    if (col[2].upper(),col[3],col[4])!=("INTEGER",1,"0") or not any(full[i:i+len(constraint)]==constraint for i in range(len(full))):
                        raise ValueError("Existing passkey column definition differs")
            else:
                raise ValueError("Unrecognized release statement in "+file)
        tracked=cx.execute("SELECT 1 FROM d1_migrations WHERE name=?",(file,)).fetchone()
        if tracked and pending:
            raise ValueError("Ledger/schema mismatch for "+file)
        if not tracked:
            pending.append("INSERT INTO d1_migrations(name) SELECT '"+file+"' WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name='"+file+"');")
        output.extend(pending)
    return output

def plan(cx):
    return "\n".join(plan_statements(cx))
if __name__=="__main__":
    with sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True) as cx:
        print(plan(cx))
