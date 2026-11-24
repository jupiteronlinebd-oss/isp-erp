import unittest
import subprocess
from ui_snapshot import fresh_ui_tree
from fixture import ORIGIN, PASSWORD, TOKENS, dispatch

H={'host':'localhost:8443','origin':ORIGIN}
DATA={'identifier':'qa-staff@example.invalid','password':PASSWORD,'latitude':23,'longitude':90,'accuracy':15}

class FixtureTests(unittest.TestCase):
    def test_origin_and_production_names_rejected(self):
        for headers, status in [({**H,'origin':'https://erp.jupiterbd.net'},403),({**H,'host':'erp.jupiterbd.net'},400)]:
            self.assertEqual(dispatch('POST','/api/mobile/unified-login',headers,DATA)[0],status)
        self.assertEqual(dispatch('GET','https://erp.jupiterbd.net/api/mobile/session',H,{})[0],400)
    def test_synthetic_gps_checked(self):
        self.assertEqual(dispatch('POST','/api/mobile/unified-login',H,{**DATA,'accuracy':None})[0],401)
        self.assertEqual(dispatch('POST','/api/mobile/unified-login',H,{**DATA,'identifier':'real@example.com'})[0],401)
        self.assertEqual(dispatch('POST','/api/mobile/unified-login',H,DATA)[1]['mobileToken'],TOKENS['staff'])
    def test_both_actors_and_role_boundary(self):
        self.assertEqual(dispatch('POST','/api/mobile/unified-login',H,{**DATA,'identifier':'QA-CUSTOMER'})[1]['kind'],'client')
        for kind, route, forbidden in [('staff','/api/mobile/online-clients','/api/client/me'),('client','/api/client/me','/api/mobile/session')]:
            auth={**H,'authorization':'Bearer '+TOKENS[kind]}
            self.assertEqual(dispatch('GET',route,auth,{})[0],200)
            self.assertEqual(dispatch('GET',forbidden,auth,{})[0],401)
            self.assertEqual(dispatch('POST','/api/payments',auth,{})[0],404)
    def test_tickets_staff_only_read(self):
        staff={**H,'authorization':'Bearer '+TOKENS['staff']}
        customer={**H,'authorization':'Bearer '+TOKENS['client']}
        self.assertEqual(dispatch('GET','/api/tickets',staff,{}),(200,{'success':True,'data':[]}))
        for headers in (customer,H):
            self.assertEqual(dispatch('GET','/api/tickets',headers,{})[0],401)
        self.assertEqual(dispatch('POST','/api/tickets',staff,{})[0],404)
class SnapshotTests(unittest.TestCase):
    def test_failed_dump_cannot_read_old_xml(self):
        calls=[]
        def adb(*args):
            calls.append(args)
            if args[:3] == ('shell','uiautomator','dump'):
                return b'ERROR: null root node returned by UiTestAutomationBridge.'
            if args[:2] == ('exec-out','cat'):
                self.fail('Failed dump must never read any XML')
            return b''
        for _ in range(2):
            with self.assertRaises(subprocess.SubprocessError):
                fresh_ui_tree(adb)
        self.assertNotEqual(calls[0][-1], calls[2][-1])
        self.assertEqual(calls[0][-1], calls[1][-1])
    def test_valid_dump_reads_only_confirmed_path(self):
        calls=[]
        def adb(*args):
            calls.append(args)
            if args[:3] == ('shell','uiautomator','dump'):
                return b'UI hierchary dumped to: '+args[-1].encode()
            if args[:2] == ('exec-out','cat'):
                return b'<hierarchy><node text="Synthetic"/></hierarchy>'
            return b''
        self.assertEqual(next(fresh_ui_tree(adb).iter('node')).get('text'),'Synthetic')
        self.assertEqual(len({args[-1] for args in calls}),1)

if __name__=='__main__': unittest.main()
