from pathlib import Path
import sqlite3
db=sqlite3.connect(":memory:")
db.executescript("""
PRAGMA foreign_keys=ON;
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);
CREATE TABLE payroll(id INTEGER PRIMARY KEY,staff_id INTEGER,status TEXT,net_salary REAL);
CREATE TABLE hrm_payroll_rules(id INTEGER PRIMARY KEY,rule_name TEXT);
CREATE TABLE employee_attendance(id INTEGER PRIMARY KEY,notes TEXT);
INSERT INTO staff VALUES(1,'Employee'),(2,'HR');
INSERT INTO payroll VALUES(8,1,'approved',28999.95),(9,1,'paid',1399.10);
INSERT INTO hrm_payroll_rules VALUES(1,'Active');
INSERT INTO employee_attendance VALUES(1,'Verified prior attendance');
""")
before={t:list(db.execute("SELECT * FROM "+t)) for t in ["staff","payroll","employee_attendance"]}
schema=Path("migrations/2026-11-27_configurable_hrm_payroll.sql").read_text()
db.executescript(schema)
for table,rows in before.items(): assert list(db.execute("SELECT * FROM "+table))==rows
assert list(db.execute("SELECT * FROM hrm_payroll_rules"))==[(1,"Active",None)]
db.execute("INSERT INTO hrm_salary_advances(staff_id,recovery_month,amount_minor,external_reference,paid_date,recorded_by) VALUES(1,'2025-01',5000,'VOUCHER-A','2024-12-30',2)")
db.execute("INSERT OR IGNORE INTO hrm_salary_advances(staff_id,recovery_month,amount_minor,external_reference,paid_date,recorded_by) VALUES(1,'2025-02',5000,'voucher-a','2024-12-30',2)")
assert list(db.execute("SELECT recovery_month,amount_minor FROM hrm_salary_advances"))==[("2025-01",5000)]
assert list(db.execute("SELECT * FROM hrm_payroll_calculations"))==[]
print("PASS: additive payroll schema preserves exact historical attendance, salary and staff data; paid references cannot be recovered twice")
