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


    def test_commercial_tenant_foreign_keys_and_amounts(self):
        self.db.execute("INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn) VALUES('a','sample','Sample','Sample')")
        self.reject("INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor) VALUES('b','sample','tier','Tier','Tier','monthly','BDT',100)")
        self.db.execute("INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor) VALUES('a','sample','tier','Tier','Tier','monthly','BDT',100)")
        self.assertEqual(self.db.execute("SELECT enabled FROM saas_services WHERE tenant_id='a'").fetchone()[0],0)
        self.assertEqual(self.db.execute("SELECT enabled FROM saas_service_plans WHERE tenant_id='a'").fetchone()[0],0)
        self.db.execute("INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) VALUES('a','one','One','one'),('b','two','Two','two')")
        self.reject("INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) VALUES('b','other','Other','one')")
        self.reject("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) VALUES('b','s1','one','a','sample','tier')")
        self.reject("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) VALUES('b','s1','two','b','sample','tier')")
        self.db.execute("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) VALUES('b','s1','two','a','sample','tier')")
        self.reject("UPDATE saas_subscriptions SET status='active' WHERE tenant_id='b' AND subscription_id='s1'")
        invoice = "INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) VALUES(?,?,'s1',?,'BDT','monthly',1,10,5)"
        self.reject(invoice, ('a','i1',100))
        self.reject(invoice, ('b','i1',-1))
        self.db.execute(invoice, ('b','i1',100))
        self.reject(invoice, ('b','i2',100))
        self.reject("UPDATE saas_invoices SET status='paid' WHERE tenant_id='b' AND invoice_id='i1'")
        self.reject("INSERT INTO saas_support_tickets(tenant_id,ticket_id,business_id,category,subject) VALUES('a','t1','two','General','Question')")
        self.db.execute("INSERT INTO saas_support_tickets(tenant_id,ticket_id,business_id,category,subject) VALUES('b','t1','two','General','Question')")
        self.reject("INSERT INTO saas_ticket_replies(tenant_id,ticket_id,reply_id,actor_subject,body) VALUES('a','t1','r1','fixture','Reply')")
        self.db.execute("INSERT INTO saas_ticket_replies(tenant_id,ticket_id,reply_id,actor_subject,body) VALUES('b','t1','r1','fixture','Reply')")
        self.assertEqual(self.db.execute("SELECT status FROM saas_invoices WHERE tenant_id='b' AND invoice_id='i1'").fetchone()[0],'unpaid')
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(),[])
    def test_branding_revision_isolation(self):
        sql = "INSERT INTO platform_branding_settings(tenant_id,revision,platform_name,primary_color,secondary_color,primary_domain,wildcard_suffix,actor_subject) VALUES(?,1,'Fixture','#123456','#ABCDEF','example.test','example.test','fixture')"
        self.db.execute(sql, ('a',))
        self.db.execute(sql, ('b',))
        self.reject(sql, ('a',))
        self.reject("UPDATE platform_branding_settings SET platform_name='Changed' WHERE tenant_id='a'")
        self.reject("DELETE FROM platform_branding_settings WHERE tenant_id='a'")
        self.assertEqual(self.db.execute("SELECT count(*) FROM saas_domains").fetchone()[0],0)

if __name__ == '__main__':
    unittest.main()
