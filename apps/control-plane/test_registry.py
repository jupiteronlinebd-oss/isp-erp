import pathlib
import sqlite3
import unittest

SCHEMA = pathlib.Path(__file__).with_name("schema.sql").read_text()

class RegistryTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript(SCHEMA)
        self.db.executescript(SCHEMA) # idempotent
        self.db.execute("INSERT INTO saas_tenants(tenant_id,display_name) VALUES('a','ISP A'),('b','ISP B')")
    def tearDown(self):
        self.db.close()
    def reject(self,sql,args=()):
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(sql,args)
    def test_defaults_and_orphans(self):
        self.assertEqual(self.db.execute("SELECT state FROM saas_tenants WHERE tenant_id='a'").fetchone()[0],"pending")
        self.reject("INSERT INTO saas_tenants VALUES('BAD','Bad','active','now')")
        self.reject("INSERT INTO saas_domains(hostname,tenant_id) VALUES('erp.a.test','missing')")
        self.reject("INSERT INTO saas_module_grants VALUES('a','unknown',1)")
        self.reject("INSERT INTO saas_module_grants VALUES('a','billing',2)")
    def test_domain_conflicts(self):
        self.db.execute("INSERT INTO saas_domains(hostname,tenant_id) VALUES('erp.a.test','a')")
        self.reject("INSERT INTO saas_domains(hostname,tenant_id) VALUES('erp.a.test','b')")
        self.reject("INSERT INTO saas_domains(hostname,tenant_id) VALUES('ERP.A.TEST','b')")
        self.reject("DELETE FROM saas_tenants WHERE tenant_id='a'")
        self.assertIsNone(self.db.execute("SELECT verified_at_ms FROM saas_domains").fetchone()[0])
    def test_shared_resources_rejected(self):
        for k in ('worker','d1','kv','r2','credential_scope','android_app'):
            self.db.execute("INSERT INTO saas_resource_assignments VALUES(?,?,?)",(k,"synthetic-id","a"))
            self.reject("INSERT INTO saas_resource_assignments VALUES(?,?,?)",(k,"synthetic-id","b"))
            self.reject("INSERT INTO saas_resource_assignments VALUES(?,?,?)",(k,"SYNTHETIC-ID","b"))
    def test_license_intervals(self):
        self.reject("INSERT INTO saas_licenses VALUES('a','trial',10,NULL)")
        self.reject("INSERT INTO saas_licenses VALUES('a','monthly',10,10)")
        self.reject("INSERT INTO saas_licenses VALUES('a','lifetime',10,20)")
        self.db.execute("INSERT INTO saas_licenses VALUES('a','monthly',10,20)")
        self.db.execute("INSERT INTO saas_licenses VALUES('b','lifetime',0,NULL)")
    def test_per_tenant_modules_and_limits(self):
        self.db.execute("INSERT INTO saas_module_grants VALUES('a','billing',1),('b','billing',0)")
        self.assertEqual(self.db.execute("SELECT enabled FROM saas_module_grants WHERE tenant_id='b' AND module_key='billing'").fetchone()[0],0)
        self.db.execute("INSERT INTO saas_limits VALUES('a','clients',100),('b','clients',NULL)")
        self.reject("INSERT INTO saas_limits VALUES('a','staff',-1)")
        self.reject("INSERT INTO saas_limits VALUES('b','invalid',10)")
    def test_audit_and_suspension(self):
        self.db.execute("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES('test-master','a','license.update','request-1')")
        self.reject("UPDATE saas_control_audit SET action='changed'")
        self.reject("DELETE FROM saas_control_audit")
        self.reject("INSERT INTO saas_control_audit(actor_subject,tenant_id,action,request_id) VALUES('other','b','license.update','request-1')")
        self.db.execute("UPDATE saas_tenants SET state='suspended' WHERE tenant_id='a'")
        self.assertEqual(self.db.execute("SELECT count(*) FROM saas_control_audit").fetchone()[0],1)

if __name__ == '__main__':
    unittest.main()
