"""Exercise actual collector dispatch and normalization with a synthetic SNMP transport."""
import importlib.util
import pathlib
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("olt_worker",pathlib.Path("collector/olt_snmp_worker.py"))
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.cfg={"allowed_host":"olt.example","allowed_port":5161,"operation_timeout_sec":4,"request_timeout_sec":2,"identity_oid":"1.3.6.1.2.1.1.5.0","expected_identity":"fixture olt"}
        self.policy={"host":"olt.example","port":5161,"version":"3","revision":9,"job":{"id":"j","lease":"l","target_kind":"onu","target_key":"1.2","operation":"admin","desired":"up"},
                     "profile":{"onu.admin":{"oid":"1.3.6.1.4.1.99.1","values":{"1":"up","2":"down"}}}}
        self.secrets={"rw":{"user":"agent","authProtocol":"SHA-256","privProtocol":"AES","auth":"fixture-auth","priv":"fixture-priv"}}

    def test_private_configuration_file(self):
        with worker.tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            path=root/"config.json"
            path.write_bytes(b'{"token":"fixture","allowed_port":5161}')
            path.chmod(0o600)
            self.assertEqual(worker.read_config(path), {"token":"fixture","allowed_port":5161})
            path.chmod(0o400)
            self.assertEqual(worker.read_config(path)["allowed_port"],5161)
            path.chmod(0o640)
            with self.assertRaises(ValueError):
                worker.read_config(path)
            path.chmod(0o600)
            uid=worker.os.geteuid()
            with patch.object(worker.os,"geteuid",return_value=uid+1):
                with self.assertRaises(ValueError):
                    worker.read_config(path)
            symlink=root/"symlink"
            symlink.symlink_to(path)
            with self.assertRaises(OSError):
                worker.read_config(symlink)
            link=root/"hardlink"
            worker.os.link(path,link)
            with self.assertRaises(ValueError):
                worker.read_config(path)
            link.unlink()
            fifo=root/"fifo"
            worker.os.mkfifo(fifo,0o600)
            with self.assertRaises(ValueError):
                worker.read_config(fifo)
            with self.assertRaises(ValueError):
                worker.read_config(root)
            with self.assertRaises(OSError):
                worker.read_config(root/"missing")
            for bad in (b'null',b'[]',b'true',b'1',b'"token"',
                        b'{"token":"a","token":"b"}',b'{"nested":{"x":1,"x":2}}',
                        b'{"x":NaN}',b'{"x":1e999}',b'{"x":"\xff"}',b' '*(1024*1024+1)):
                with self.subTest(raw=bad[:80]):
                    path.write_bytes(bad)
                    with self.assertRaises(ValueError):
                        worker.read_config(path)
                    self.assertEqual(path.read_bytes(),bad)
            path.write_bytes(b'{"token":"fixture"}')
            self.assertEqual(worker.read_config(path),{"token":"fixture"})

    def test_configuration_opened_inode_and_descriptor_cleanup(self):
        with worker.tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            path=root/"config.json"
            path.write_bytes(b'{"token":"fixture"}')
            path.chmod(0o600)
            other=root/"other.json"
            other.write_bytes(b'{"token":"wrong"}')
            other.chmod(0o666)
            original=worker.os.open
            fds=[]
            def swap(*args,**kwargs):
                fd=original(*args,**kwargs)
                fds.append(fd)
                worker.os.rename(path,root/"old.json")
                worker.os.replace(other,path)
                return fd
            with patch.object(worker.os,"open",side_effect=swap):
                self.assertEqual(worker.read_config(path),{"token":"fixture"})
            for fd in fds:
                with self.assertRaises(OSError):
                    worker.os.fstat(fd)
            self.assertEqual(path.read_bytes(),b'{"token":"wrong"}')

    def test_private_session_isolates_child_environment(self):
        for version, credential, marker in (
            ("2c", "fixture-community", 'defCommunity "fixture-community"'),
            ("3", {"user":"fixture-user", "authProtocol":"SHA-256", "privProtocol":"AES",
                   "auth":"fixture-auth", "priv":"fixture-priv"}, 'defAuthPassphrase "fixture-auth"'),
        ):
            with self.subTest(version=version), patch.dict(worker.os.environ, {
                "ERP_TOKEN":"fixture-token", "LD_PRELOAD":"fixture-library", "PATH":"/untrusted",
                "SNMP_PERSISTENT_DIR":"/untrusted", "HOME":"/untrusted",
                "SNMPCONFPATH":"/untrusted"}, clear=True):
                with worker.private_session(version, credential) as env:
                    root = pathlib.Path(env["SNMPCONFPATH"])
                    conf = root / "snmp.conf"
                    self.assertEqual(set(env), {"PATH", "SNMPCONFPATH", "SNMP_PERSISTENT_DIR",
                                                "HOME", "MIBS", "LC_ALL"})
                    self.assertEqual(env["PATH"], worker.os.defpath)
                    self.assertEqual(env["SNMP_PERSISTENT_DIR"], str(root))
                    self.assertEqual(env["HOME"], str(root))
                    self.assertEqual(root.stat().st_mode & 0o777, 0o700)
                    self.assertEqual(conf.stat().st_mode & 0o777, 0o600)
                    self.assertIn(marker, conf.read_text())
                    self.assertNotIn("fixture-token", repr(env))
                    (root / "persistent-fixture").write_text("fixture")
                self.assertFalse(root.exists())

    def test_private_session_rejects_invalid_credentials_before_yield(self):
        with self.assertRaises(ValueError):
            with worker.private_session("2c", "invalid\ncredential"):
                self.fail("Invalid session yielded")

    def test_legacy_write_jobs_never_touch_transport_or_ack(self):
        for operation in ("admin", "description", "unknown", None):
            p = {**self.policy, "job": {**self.policy["job"], "operation": operation}}
            with patch.object(worker, "private_session") as session, patch.object(worker, "run_snmp") as transport, patch.object(worker, "post") as post:
                self.assertFalse(worker.execute(p, self.cfg, self.secrets))
                session.assert_not_called()
                transport.assert_not_called()
                post.assert_not_called()

    def test_transport_denies_mutation_even_if_called_directly(self):
        with patch.object(worker.subprocess, "run") as transport:
            for mode, extra in (("set", ("i", "1")), ("set", ()), ("unknown", ()), ("get", ("-c", "fixture"))):
                with self.assertRaisesRegex(ValueError, "read-only"):
                    worker.run_snmp(mode, "1.3.6.1.2.1.1.5.0", self.policy, self.cfg, {}, extra)
            transport.assert_not_called()

    def test_read_only_probe_uses_read_credential_and_exact_ack(self):
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                         "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}}
        secrets = {"ro": self.secrets["rw"], "rw": None}
        for values, status in [(["fixture olt", "Fixture OLT", "12 days", "fixture olt"], "verified"),
                               (["fixture olt", None, "12 days"], "failed"),
                               (["wrong device"], "failed"),
                               (["fixture olt", "Fixture OLT", "12 days", "wrong device"], "failed")]:
            with patch.object(worker, "read_oid", side_effect=values), patch.object(worker, "post") as post:
                self.assertTrue(worker.execute(p, self.cfg, secrets))
                post.assert_called_once()
                self.assertEqual(post.call_args.args[1], "ack")
                self.assertEqual(post.call_args.kwargs["status"], status)
                self.assertEqual(post.call_args.kwargs["id"], "j")
                self.assertEqual(post.call_args.kwargs["lease"], "l")
                self.assertEqual(post.call_args.kwargs["revision"], 9)

    def test_probe_failure_diagnostics_are_allowlisted_without_raw_stderr(self):
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                         "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}}
        secrets = {"ro": self.secrets["rw"]}
        for stderr, expected in (
            ("Timeout: fixture-secret", "SNMP timeout"),
            ("Authentication failure fixture-secret", "SNMP authentication failed"),
            ("Unknown user fixture-secret", "Unknown SNMPv3 user"),
            ("Decryption error fixture-secret", "SNMP decryption failed"),
            ("Authorization error fixture-secret", "Device denied SNMP access"),
            ("raw fixture-secret", "SNMP transport failed"),
        ):
            with self.subTest(stderr=stderr), patch.object(worker.subprocess, "run") as transport, \
                    patch.object(worker, "post_read_result") as post:
                transport.return_value.returncode = 1
                transport.return_value.stderr = stderr
                self.assertTrue(worker.execute(p, self.cfg, secrets))
                transport.assert_called_once()
                post.assert_called_once_with(self.cfg, "ack", revision=9, id="j", lease="l",
                                             status="failed", result=expected)
        for exc, expected in (
            (RuntimeError("fixture-secret"), "Collector could not verify operation"),
            (worker.subprocess.TimeoutExpired("fixture-secret", 4), "SNMP timeout"),
            (ValueError("Device endpoint differs from approved local assignment"),
             "Device endpoint differs from approved local assignment"),
        ):
            with self.subTest(exc=type(exc).__name__), patch.object(worker, "read_oid", side_effect=exc), \
                    patch.object(worker, "post_read_result") as post:
                self.assertTrue(worker.execute(p, self.cfg, secrets))
                post.assert_called_once_with(self.cfg, "ack", revision=9, id="j", lease="l",
                                             status="failed", result=expected)

    def test_explicit_probe_defaults_do_not_enable_recurring_observations(self):
        defaults = {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                    "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {}, "probe_profile": defaults, "envelope": {}, "interval": 30}
        with patch.object(worker, "post", return_value=p) as post, \
                patch.object(worker, "unseal", return_value={"ro": self.secrets["rw"]}), \
                patch.object(worker, "read_oid", side_effect=["fixture olt", "Fixture", "12 days", "fixture olt"]), \
                patch.object(worker, "observation") as observation:
            self.assertEqual(worker.cycle(self.cfg), 30)
            observation.assert_not_called()
            self.assertEqual(post.call_count, 2)
            self.assertEqual(post.call_args.args[1], "ack")
            self.assertEqual(post.call_args.kwargs["status"], "verified")
            self.assertEqual(post.call_args.kwargs["result"], "Fixture · 12 days")

    def test_legacy_probe_profile_with_separate_empty_telemetry_profile(self):
        defaults = {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                    "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": defaults, "probe_profile": defaults, "telemetry_profile": {}, "envelope": {}, "interval": 30}
        with patch.object(worker, "post", return_value=p) as post, \
                patch.object(worker, "unseal", return_value={"ro": self.secrets["rw"]}), \
                patch.object(worker, "read_oid", side_effect=["fixture olt", "Fixture", "12 days", "fixture olt"]), \
                patch.object(worker, "observation") as observation:
            self.assertEqual(worker.cycle(self.cfg), 30)
            observation.assert_not_called()
            self.assertEqual(post.call_count, 2)
            self.assertEqual(post.call_args.args[1], "ack")
            self.assertEqual(post.call_args.kwargs["status"], "verified")
            self.assertEqual(post.call_args.kwargs["result"], "Fixture · 12 days")

    def test_pinned_identity_blocks_unverified_observations(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30}
        cfg = {**self.cfg, "batch_rows": 100}
        secrets = {"ro": self.secrets["rw"]}
        for identity in ("different device", None, ""):
            with self.subTest(identity=identity), patch.object(worker, "post", return_value=p) as post, \
                    patch.object(worker, "unseal", return_value=secrets), \
                    patch.object(worker, "read_oid", return_value=identity), \
                    patch.object(worker, "observation", return_value=({"oper_status": "online"}, [], [])) as observation:
                with self.assertRaisesRegex(ValueError, "identity"):
                    worker.cycle(cfg)
                observation.assert_not_called()
                post.assert_called_once_with(cfg, "poll")

    def test_pinned_identity_rechecked_before_upload(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30}
        cfg = {**self.cfg, "batch_rows": 100}
        secrets = {"ro": self.secrets["rw"]}
        for identities, accepted in ((["fixture olt", "fixture olt"], True), (["fixture olt", "wrong device"], False)):
            with self.subTest(identities=identities), patch.object(worker, "post", return_value=p) as post, \
                    patch.object(worker, "unseal", return_value=secrets), \
                    patch.object(worker, "read_oid", side_effect=identities) as read, \
                    patch.object(worker, "observation", return_value=({"oper_status": "online"}, [], [])):
                if accepted:
                    self.assertEqual(worker.cycle(cfg), 30)
                    self.assertEqual(post.call_count, 2)
                    self.assertEqual(post.call_args.args[1], "telemetry")
                else:
                    with self.assertRaisesRegex(ValueError, "identity"):
                        worker.cycle(cfg)
                    post.assert_called_once_with(cfg, "poll")
                self.assertEqual(read.call_count, 2)

    def test_failed_observation_rechecks_pinned_identity_before_status_upload(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30}
        cfg = {**self.cfg, "batch_rows": 100}
        secrets = {"ro": self.secrets["rw"]}
        for error, status in ((worker.Unreachable(), "offline"), (RuntimeError(), "unknown")):
            for identity in ("fixture olt", "wrong device", None, TimeoutError()):
                with self.subTest(status=status, identity=identity), patch.object(worker, "post", side_effect=[p, {"accepted": True}]) as post, \
                        patch.object(worker, "unseal", return_value=secrets), \
                        patch.object(worker, "read_oid", side_effect=["fixture olt", identity]) as read, \
                        patch.object(worker, "observation", side_effect=error):
                    expected_error = type(error) if identity == "fixture olt" else TimeoutError if isinstance(identity, TimeoutError) else ValueError
                    with self.assertRaises(expected_error):
                        worker.cycle(cfg)
                    self.assertEqual(read.call_count, 2)
                    if identity == "fixture olt":
                        self.assertEqual(post.call_count, 2)
                        self.assertEqual(post.call_args.args[1], "telemetry")
                        self.assertEqual(post.call_args.kwargs["health"], {"oper_status": status})
                    else:
                        post.assert_called_once_with(cfg, "poll")

    def test_pin_configuration_is_optional_only_when_entirely_absent(self):
        with patch.object(worker, "read_oid") as read:
            worker.verify_pinned_identity(self.policy, {}, {})
            for cfg in ({"identity_oid": self.cfg["identity_oid"]}, {"expected_identity": "fixture olt"},
                        {**self.cfg, "expected_identity": ""}, {**self.cfg, "identity_oid": "invalid"}):
                with self.subTest(cfg=cfg), self.assertRaisesRegex(ValueError, "identity"):
                    worker.verify_pinned_identity(self.policy, cfg, {})
            read.assert_not_called()

    def test_strict_custom_device_port(self):
        for remote, local, expected in (
                (1, 1, True), (5161, 5161, True), (65535, 65535, True),
                (65536, 65536, False), (True, 1, False), (1, True, False),
                (5161.0, 5161, False), (5161, 5161.0, False),
                ("5161", 5161, False), (5161, "5161", False),
                (0, 0, False), (-1, -1, False), (5162, 5161, False)):
            with self.subTest(remote=remote, local=local):
                policy = {**self.policy, "port": remote}
                cfg = {**self.cfg, "allowed_port": local}
                if expected:
                    self.assertEqual(worker.target(policy, cfg), "udp:olt.example:" + str(remote))
                else:
                    with self.assertRaises(ValueError):
                        worker.target(policy, cfg)
        self.assertEqual(worker.target({**self.policy, "host": "2001:db8::1"},
                                       {**self.cfg, "allowed_host": "2001:db8::1"}),
                         "udp6:[2001:db8::1]:5161")
        self.assertEqual(worker.target({**self.policy, "host": "OLT.Example"}, self.cfg),
                         "udp:olt.example:5161")

    def test_snmp_response_oid_binding_and_conflicting_values(self):
        root = "1.3.6.1.2.1.1.5.0"
        fixtures = [
            ("get", f".{root}.1 wrong", {}),
            ("get", f".{root} right", {root: "right"}),
            ("walk", f".{root}.1 right", {root+".1": "right"}),
            ("walk", f".{root}.x wrong", {}),
            ("walk", f".{root}0 wrong", {}),
            ("walk", f".{root}.1 first\n.{root}.1 first", {root+".1": "first"}),
            ("get", f'.{root} "fixture olt"', {root: "fixture olt"}),
            ("walk", f".{root}.1 No Such Instance", {}),
        ]
        for mode, stdout, expected in fixtures:
            with self.subTest(mode=mode, stdout=stdout), patch.object(
                    worker.subprocess, "run", return_value=worker.subprocess.CompletedProcess([], 0, stdout, "")):
                self.assertEqual(worker.run_snmp(mode, root, self.policy, self.cfg, {}), expected)
        for mode, key in (("get", root), ("walk", root+".1")):
            stdout = f".{key} first\n.{key} second"
            with self.subTest(mode=mode), patch.object(
                    worker.subprocess, "run", return_value=worker.subprocess.CompletedProcess([], 0, stdout, "")):
                with self.assertRaisesRegex(RuntimeError, "Conflicting SNMP observation"):
                    worker.run_snmp(mode, root, self.policy, self.cfg, {})

    def test_foreign_device(self):
        with self.assertRaises(ValueError):
            worker.target({**self.policy,"host":"another.invalid"},self.cfg)

    def test_optics_and_vendor_mapping(self):
        p={**self.policy,"profile":{"onu.rx":{"oid":"1.3.6.1.4.1.42","scale":0.1},"onu.oper":{"oid":"1.3.6.1.4.1.43","values":{"7":"los"}}}}
        with patch.object(worker,"run_snmp",side_effect=[{"1.3.6.1.4.1.42.7.1":"-294"},{"1.3.6.1.4.1.43.7.1":"7"}]):
            health,ports,onus=worker.observation(p,self.cfg,{})
            self.assertEqual(health["oper_status"],"online")
            self.assertEqual(ports,[])
            self.assertEqual(onus[0]["oper_status"],"los")
            self.assertAlmostEqual(onus[0]["rx_power_dbm"],-29.4)

    def test_observation_matches_receiver_metric_domains(self):
        # A vendor map can contain arbitrary strings; the ERP receiver only
        # accepts up/down/unknown for administrative state, not ONU LOS etc.
        # Invalid numeric fields must not poison an otherwise usable batch.
        p = {**self.policy, "profile": {
            "health.cpu": {"oid": "1.3.6.1.4.1.1"},
            "health.ram": {"oid": "1.3.6.1.4.1.2"},
            "health.temperature": {"oid": "1.3.6.1.4.1.3"},
            "port.admin": {"oid": "1.3.6.1.4.1.4"},
            "port.oper": {"oid": "1.3.6.1.4.1.5"},
            "onu.admin": {"oid": "1.3.6.1.4.1.6"},
            "onu.oper": {"oid": "1.3.6.1.4.1.7"},
            "onu.rx": {"oid": "1.3.6.1.4.1.8", "scale": 0.1},
            "onu.tx": {"oid": "1.3.6.1.4.1.9"},
        }}
        rows = [{"1.3.6.1.4.1.1": "101"}, {"1.3.6.1.4.1.2": "100"},
                {"1.3.6.1.4.1.3": "-274"}, {"1.3.6.1.4.1.4.1": "online"},
                {"1.3.6.1.4.1.5.1": "up"}, {"1.3.6.1.4.1.6.2": "los"},
                {"1.3.6.1.4.1.7.2": "los"}, {"1.3.6.1.4.1.8.2": "-1501"},
                {"1.3.6.1.4.1.9.2": "100"}]
        with patch.object(worker, "run_snmp", side_effect=rows):
            health, ports, onus = worker.observation(p, self.cfg, {})
        self.assertEqual(health, {"ram_usage_pct": 100.0, "oper_status": "online"})
        self.assertEqual(ports, [{"key": "1", "admin_status": "unknown", "oper_status": "up", "kind": "interface"}])
        self.assertEqual(onus, [{"key": "2", "admin_status": "unknown", "oper_status": "los", "tx_power_dbm": 100.0}])

    def test_all_invalid_numeric_values_are_not_observations(self):
        p = {**self.policy, "profile": {"health.cpu": {"oid": "1.3.6.1.4.1.1"}}}
        with patch.object(worker, "run_snmp", return_value={"1.3.6.1.4.1.1": "-1"}):
            with self.assertRaisesRegex(RuntimeError, "No verified observations"):
                worker.observation(p, self.cfg, {})

    def test_durable_probe_receipt_recovers_before_new_poll(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/api","device_id":"fixture","token":"fixture-token"}
        p={**self.policy,"job":{**self.policy["job"],"operation":"probe"},
           "profile":{},"probe_profile":{"health.description":{"oid":"1.3.6.1.2.1.1.1.0"},
                                         "health.uptime":{"oid":"1.3.6.1.2.1.1.3.0"}}}
        receipt={"revision":9,"id":"j","lease":"l","status":"verified","result":"Fixture · 12 days"}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal, \
                    patch.object(worker,"read_oid",side_effect=["fixture olt","Fixture","12 days","fixture olt"]) as read, \
                    patch.object(worker,"post_read_result",side_effect=TimeoutError):
                with self.assertRaises(TimeoutError):
                    worker.execute(p,cfg,{"ro":self.secrets["rw"]},journal)
                self.assertEqual(journal.pending(),receipt)
                self.assertEqual(read.call_count,4)
                self.assertNotIn(cfg["token"],(pathlib.Path(state)/"probe.json").read_text())
                self.assertEqual((pathlib.Path(state)/"probe.json").stat().st_mode & 0o777,0o600)
                with self.assertRaises(BlockingIOError):
                    with worker.ProbeReceiptJournal(state,cfg):
                        self.fail("Concurrent writer accepted")
            with worker.ProbeReceiptJournal(state,cfg) as journal, \
                    patch.object(worker,"post_read_result",side_effect=TimeoutError), \
                    patch.object(worker,"post") as poll:
                with self.assertRaises(TimeoutError):
                    worker.cycle(cfg,journal)
                poll.assert_not_called()
            with worker.ProbeReceiptJournal(state,cfg) as journal, \
                    patch.object(worker,"post_read_result",return_value={"accepted":True}) as send, \
                    patch.object(worker,"post") as poll, patch.object(worker,"unseal",return_value={"ro":None}), \
                    patch.object(worker,"run_snmp") as transport:
                def next_poll(*args,**kwargs):
                    send.assert_called_once_with(cfg,"ack",**receipt)
                    self.assertIsNone(journal.pending())
                    return {**p,"job":None,"envelope":{},"interval":30}
                poll.side_effect=next_poll
                self.assertEqual(worker.cycle(cfg,journal),30)
                transport.assert_not_called()

    def test_durable_probe_receipt_denial_and_assignment_change(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/api","device_id":"fixture","token":"fixture-token"}
        receipt={"revision":9,"id":"j","lease":"l","status":"failed","result":"SNMP timeout"}
        for code in (400,401,403,409,413,422):
            with self.subTest(code=code), worker.tempfile.TemporaryDirectory() as state:
                with worker.ProbeReceiptJournal(state,cfg) as journal:
                    journal.save(receipt)
                    with patch.object(worker,"post_read_result",side_effect=worker.urllib.error.HTTPError(cfg["telemetry_url"],code,"",{},None)):
                        with self.assertRaises(worker.urllib.error.HTTPError):
                            journal.recover(cfg)
                with worker.ProbeReceiptJournal(state,cfg) as journal, patch.object(worker,"post_read_result") as send:
                    with self.assertRaisesRegex(RuntimeError,"review required"):
                        journal.recover(cfg)
                    send.assert_not_called()
                    self.assertEqual(journal.pending(),receipt)
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal:
                journal.save(receipt)
            for key,value in (("token","different-token"),("device_id","different-device"),("allowed_port",161),
                              ("telemetry_url","https://other.example/api"),("expected_identity","different")):
                changed={**cfg,key:value}
                with worker.ProbeReceiptJournal(state,changed) as journal, patch.object(worker,"post_read_result") as send:
                    with self.assertRaisesRegex(ValueError,"assignment changed"):
                        journal.recover(changed)
                    send.assert_not_called()

    def test_durable_probe_receipt_transient_and_invalid_ack(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/api","device_id":"fixture","token":"fixture-token"}
        receipt={"revision":9,"id":"j","lease":"l","status":"verified","result":"Fixture"}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal:
                journal.save(receipt)
                journal.save(receipt)
                with self.assertRaisesRegex(RuntimeError,"Unresolved"):
                    journal.save({**receipt,"result":"conflict"})
                for code in (429,503):
                    with patch.object(worker,"post_read_result",side_effect=worker.urllib.error.HTTPError(cfg["telemetry_url"],code,"",{},None)):
                        with self.assertRaises(worker.urllib.error.HTTPError):
                            journal.recover(cfg)
                    self.assertEqual(journal.pending(),receipt)
                for ack in ({"accepted":False},{"accepted":1},{},None):
                    with patch.object(worker,"post_read_result",return_value=ack):
                        with self.assertRaises(RuntimeError):
                            journal.recover(cfg)
                    self.assertEqual(journal.pending(),receipt)
                path=pathlib.Path(state)/"probe.json"
                path.chmod(0o644)
                with self.assertRaises(ValueError):
                    journal.pending()

    def test_durable_probe_receipt_unsafe_or_corrupt_state_fails_closed(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/api","device_id":"fixture","token":"fixture-token"}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal, patch.object(worker,"post_read_result") as send:
                path=pathlib.Path(state)/"probe.json"
                path.symlink_to(pathlib.Path(state)/"not-a-receipt")
                with self.assertRaises(OSError):
                    journal.recover(cfg)
                path.unlink()
                path.write_text("{")
                path.chmod(0o600)
                with self.assertRaises(ValueError):
                    journal.recover(cfg)
                send.assert_not_called()

    def test_durable_journal_closes_descriptor_on_read_setup_failure(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/api","device_id":"fixture","token":"fixture-token"}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal:
                for filename in ("probe.json","telemetry.json"):
                    path=pathlib.Path(state)/filename
                    for kind in ("directory","fifo","fdopen_error"):
                        with self.subTest(filename=filename,kind=kind):
                            if kind=="directory":
                                path.mkdir(mode=0o700)
                            elif kind=="fifo":
                                worker.os.mkfifo(path,0o600)
                            else:
                                path.write_text('{}')
                                path.chmod(0o600)
                            opened=[]
                            original=worker.os.open
                            def track(*args,**kwargs):
                                fd=original(*args,**kwargs)
                                opened.append(fd)
                                return fd
                            try:
                                with patch.object(worker.os,"open",side_effect=track):
                                    if kind=="fdopen_error":
                                        with patch.object(worker.os,"fdopen",side_effect=OSError("fixture setup failure")):
                                            with self.assertRaises(OSError):
                                                journal._read_record(filename,8192)
                                    else:
                                        with self.assertRaises(ValueError):
                                            journal._read_record(filename,8192)
                                self.assertEqual(len(opened),1)
                                for fd in opened:
                                    with self.assertRaises(OSError):
                                        worker.os.fstat(fd)
                                self.assertTrue(path.exists())
                            finally:
                                for fd in opened:
                                    try:
                                        worker.os.close(fd)
                                    except OSError:
                                        pass
                                if kind=="directory":
                                    path.rmdir()
                                else:
                                    path.unlink()

    def test_durable_journal_write_failure_closes_descriptor(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/api","device_id":"fixture","token":"fixture-token"}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal:
                for filename in ("probe.json","telemetry.json"):
                    path=pathlib.Path(state)/filename
                    for fault in ("fdopen","fsync","replace",None):
                        with self.subTest(filename=filename,fault=fault):
                            journal._write({"prior":1},filename)
                            prior=path.read_bytes()
                            opened=[]
                            original=worker.os.open
                            def track(*args,**kwargs):
                                fd=original(*args,**kwargs)
                                opened.append(fd)
                                return fd
                            try:
                                with patch.object(worker.os,"open",side_effect=track):
                                    if fault is None:
                                        journal._write({"next":2},filename)
                                    else:
                                        with patch.object(worker.os,fault,side_effect=OSError("fixture write failure")):
                                            with self.assertRaises(OSError):
                                                journal._write({"next":2},filename)
                                self.assertEqual(len(opened),1)
                                with self.assertRaises(OSError):
                                    worker.os.fstat(opened[0])
                                self.assertEqual(path.read_bytes(),prior if fault else b'{"next":2}')
                                self.assertFalse(list(pathlib.Path(state).glob(".probe-*")))
                            finally:
                                for fd in opened:
                                    try:
                                        worker.os.close(fd)
                                    except OSError:
                                        pass

    def test_probe_ack_retry_preserves_original_receipt(self):
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                         "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}}
        secrets = {"ro": self.secrets["rw"]}
        for error in (worker.urllib.error.URLError("lost"), TimeoutError(),
                      ConnectionResetError(), worker.http.client.IncompleteRead(b"")):
            for values, status in ((["fixture olt", "Fixture OLT", "12 days", "fixture olt"], "verified"),
                                   (["fixture olt", None, "12 days"], "failed")):
                with self.subTest(error=type(error).__name__, status=status), \
                        patch.object(worker, "read_oid", side_effect=values) as read, \
                        patch.object(worker, "post", side_effect=[error, {"accepted": True}]) as post:
                    self.assertTrue(worker.execute(p, self.cfg, secrets))
                    self.assertEqual(post.call_count, 2)
                    self.assertEqual(post.call_args_list[0], post.call_args_list[1])
                    self.assertEqual(post.call_args.kwargs["status"], status)
                    self.assertEqual(read.call_count, len(values))

    def test_probe_ack_retry_is_bounded_and_never_retries_rejection(self):
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                         "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}}
        secrets = {"ro": self.secrets["rw"]}
        for error, attempts in ((TimeoutError(), 2),
                                (worker.urllib.error.HTTPError("https://example.invalid", 409, "conflict", {}, None), 1),
                                (RuntimeError("not accepted"), 1), (ValueError("invalid reply"), 1)):
            with self.subTest(error=type(error).__name__), \
                    patch.object(worker, "read_oid", side_effect=["fixture olt", "Fixture OLT", "12 days", "fixture olt"]) as read, \
                    patch.object(worker, "post", side_effect=error) as post:
                with self.assertRaises(type(error)):
                    worker.execute(p, self.cfg, secrets)
                self.assertEqual(post.call_count, attempts)
                self.assertEqual(read.call_count, 4)

    def test_post_rejects_unaccepted_receipt(self):
        cfg = {**self.cfg, "telemetry_url": "https://erp.example/collector", "device_id": "fixture", "token": "fixture-token"}
        for op in ("ack", "telemetry"):
            for reply in ({"accepted": False}, {}, {"accepted": 1}, []):
                with self.subTest(op=op, reply=reply):
                    with patch.object(worker.urllib.request, "build_opener") as opener:
                        response = opener.return_value.open.return_value.__enter__.return_value
                        response.read.return_value = worker.json.dumps(reply).encode()
                        with self.assertRaises((ValueError, RuntimeError)):
                            worker.post(cfg, op, revision=9)
            with patch.object(worker.urllib.request, "build_opener") as opener:
                response = opener.return_value.open.return_value.__enter__.return_value
                response.read.return_value = b'{"accepted":true}'
                self.assertEqual(worker.post(cfg, op, revision=9), {"accepted": True})
        with patch.object(worker.urllib.request, "build_opener") as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            response.read.return_value = b'{"revision":9}'
            self.assertEqual(worker.post(cfg, "poll"), {"revision": 9})


    def test_telemetry_retry_replays_each_original_chunk(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30}
        cfg = {**self.cfg, "batch_rows": 2}
        health = {"oper_status": "online"}
        ports = [{"key": str(i)} for i in range(3)]
        onus = [{"key": str(i)} for i in range(5)]
        errors = (worker.urllib.error.URLError("lost"), TimeoutError(),
                  ConnectionResetError(), worker.http.client.IncompleteRead(b""))
        for i in range(6):
            for error in errors:
                replies = [p] + [{"accepted": True}] * i + [error, {"accepted": True}] + [{"accepted": True}] * (5-i)
                with self.subTest(chunk=i, error=type(error).__name__), \
                        patch.object(worker, "post", side_effect=replies) as post, \
                        patch.object(worker, "unseal", return_value={"ro": self.secrets["rw"]}), \
                        patch.object(worker, "verify_pinned_identity") as verify, \
                        patch.object(worker, "observation", return_value=(health, ports, onus)) as observation:
                    self.assertEqual(worker.cycle(cfg), 30)
                    self.assertEqual(post.call_count, 8)
                    self.assertEqual(post.call_args_list[i+1], post.call_args_list[i+2])
                    observation.assert_called_once()
                    self.assertEqual(verify.call_count, 2)

    def test_telemetry_retry_stops_on_rejection_or_second_transport_failure(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30}
        cfg = {**self.cfg, "batch_rows": 2}
        errors = (worker.urllib.error.HTTPError("https://example.invalid", 409, "conflict", {}, None),
                  RuntimeError("not accepted"), ValueError("invalid reply"), TimeoutError())
        for error in errors:
            count = 2 if isinstance(error, TimeoutError) else 1
            with self.subTest(error=type(error).__name__), \
                    patch.object(worker, "post", side_effect=[p] + [error] * count) as post, \
                    patch.object(worker, "unseal", return_value={"ro": self.secrets["rw"]}), \
                    patch.object(worker, "verify_pinned_identity"), \
                    patch.object(worker, "observation", return_value=({"oper_status": "online"}, [], [{"key": "1"}])) as observation:
                with self.assertRaises(type(error)):
                    worker.cycle(cfg)
                self.assertEqual(post.call_count, 1 + count)
                if count == 2:
                    self.assertEqual(post.call_args_list[1], post.call_args_list[2])
                observation.assert_called_once()

    def test_failed_observation_retry_preserves_status_and_poll_is_not_retried(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30}
        cfg = {**self.cfg, "batch_rows": 2}
        for error, status in ((worker.Unreachable(), "offline"), (RuntimeError(), "unknown")):
            with self.subTest(status=status), \
                    patch.object(worker, "post", side_effect=[p, TimeoutError(), {"accepted": True}]) as post, \
                    patch.object(worker, "unseal", return_value={"ro": self.secrets["rw"]}), \
                    patch.object(worker, "verify_pinned_identity"), \
                    patch.object(worker, "observation", side_effect=error) as observation:
                with self.assertRaises(type(error)):
                    worker.cycle(cfg)
                self.assertEqual(post.call_count, 3)
                self.assertEqual(post.call_args_list[1], post.call_args_list[2])
                self.assertEqual(post.call_args.kwargs["health"], {"oper_status": status})
                observation.assert_called_once()
        with patch.object(worker, "post", side_effect=TimeoutError()) as post:
            with self.assertRaises(TimeoutError):
                worker.cycle(cfg)
            post.assert_called_once_with(cfg, "poll")
            post.reset_mock()
            with self.assertRaises(ValueError):
                worker.post_read_result(cfg, "poll")
            post.assert_not_called()

    def test_receiver_text_and_index_bounds(self):
        root = "1.3.6.1.4.1.42"
        cases = [
            ("health.uptime", "bad\nvalue", "1", False),
            ("health.uptime", "a"*240, "1", True),
            ("health.uptime", "a"*241, "1", False),
            ("onu.serial", "\U0001f600"*120, "1", True),
            ("onu.serial", "\U0001f600"*121, "1", False),
            ("onu.serial", "bad\x7f", "1", False),
            ("onu.serial", "\ud800", "1", False),
            ("onu.serial", "00123", "1", True),
            ("onu.oper", "unexpected", "1", True),
            ("onu.serial", "normal", "1", True),
            ("onu.serial", "normal", "1234567890."*14+"1234567890", False),
        ]
        for metric, value, idx, expected in cases:
            key = root if metric.startswith("health") else root+"."+idx
            p = {**self.policy, "profile": {metric: {"oid": root}}}
            with self.subTest(metric=metric, index=idx, expected=expected), \
                    patch.object(worker, "run_snmp", return_value={key: value}):
                if expected:
                    health, ports, onus = worker.observation(p, self.cfg, {})
                    self.assertEqual(health["oper_status"], "online")
                    if metric == "onu.serial":
                        self.assertEqual(onus[0]["serial"], value)
                    if metric == "onu.oper":
                        self.assertEqual(onus[0]["oper_status"], "unknown")
                else:
                    with self.assertRaisesRegex(RuntimeError, "No verified observations"):
                        worker.observation(p, self.cfg, {})

    def test_probe_receipt_matches_utf16_and_control_character_contract(self):
        p = {**self.policy, "job": {**self.policy["job"], "operation": "probe"},
             "profile": {"health.description": {"oid": "1.3.6.1.2.1.1.1.0"},
                         "health.uptime": {"oid": "1.3.6.1.2.1.1.3.0"}}}
        cases = [
            ("Fixture OLT", "12 days", "verified"),
            ("a"*240, "12 days", "verified"),
            ("\U0001f600"*120, "12 days", "verified"),
            ("a"+"\U0001f600"*120, "12 days", "verified"),
            ("bad\nvalue", "12 days", "failed"),
            ("bad\x7f", "12 days", "failed"),
            ("\ud800", "12 days", "failed"),
            (None, "12 days", "failed"),
            ("OLT", "bad\rtime", "failed"),
        ]
        for desc, uptime, status in cases:
            with self.subTest(status=status, desc=repr(desc)[:30]), \
                    patch.object(worker, "verify_pinned_identity"), \
                    patch.object(worker, "read_oid", side_effect=[desc, uptime]), \
                    patch.object(worker, "post_read_result") as post:
                self.assertTrue(worker.execute(p, self.cfg, {"ro": self.secrets["rw"]}))
                post.assert_called_once()
                receipt = post.call_args.kwargs
                self.assertEqual(receipt["status"], status)
                self.assertEqual((receipt["revision"], receipt["id"], receipt["lease"]), (9, "j", "l"))
                if status == "verified":
                    expected = (desc + " · " + uptime).encode("utf-16-le")[:480].decode("utf-16-le", errors="ignore")
                    self.assertEqual(receipt["result"], expected)
                    self.assertTrue(worker.receiver_text(receipt["result"]))
                else:
                    self.assertIn(receipt["result"], {"Probe verification failed", "Collector could not verify operation"})

    def test_durable_journal_rejects_ambiguous_or_nonfinite_json(self):
        cfg = {**self.cfg, "telemetry_url":"https://erp.example/collector",
               "device_id":"fixture", "token":"fixture-token"}
        receipt = {"revision":9,"id":"j","lease":"l","status":"verified","result":"fixture"}
        batches = [{"revision":9,"sampled_at":123,"policy_revisions":[None,None,None],"health":{"oper_status":"online"}}]
        for filename, recover, valid in (
            ("probe.json", "recover", {"receipt":receipt}),
            ("telemetry.json", "recover_telemetry", {"batches":batches,"next":0}),
        ):
            with self.subTest(filename=filename), worker.tempfile.TemporaryDirectory() as state:
                with worker.ProbeReceiptJournal(state,cfg) as journal, \
                        patch.object(worker,"post_read_result",return_value={"accepted":True}) as send:
                    path = pathlib.Path(state)/filename
                    raw = worker.json.dumps({"scope":journal.scope,**valid}).encode()
                    for suffix in (b',"scope":"'+journal.scope.encode()+b'"',
                                   b',"extra":{"id":"a","i\\u0064":"b"}',
                                   b',"extra":NaN', b',"extra":Infinity', b',"extra":1e999',
                                   b',"extra":"\xff"'):
                        # Corrupt even otherwise replayable receipts; preserve them for review.
                        malformed = raw[:-1]+suffix+b'}'
                        path.write_bytes(malformed)
                        path.chmod(0o600)
                        with self.assertRaises(ValueError):
                            getattr(journal,recover)(cfg)
                        self.assertEqual(path.read_bytes(),malformed)
                        send.assert_not_called()
                    # Only an absent file may mean no receipt. A persisted JSON
                    # null (or other non-object) must never be treated as empty.
                    for malformed in (b'null', b'[]', b'true', b'0', b'"fixture"'):
                        path.write_bytes(malformed)
                        path.chmod(0o600)
                        with self.assertRaises(ValueError):
                            getattr(journal,recover)(cfg)
                        with self.assertRaises(ValueError):
                            if filename == "probe.json":
                                journal.save(receipt)
                            else:
                                journal.save_telemetry(batches)
                        self.assertEqual(path.read_bytes(), malformed)
                        send.assert_not_called()
                    path.write_bytes(raw)
                    getattr(journal,recover)(cfg)
                    send.assert_called_once()
                    self.assertFalse(path.exists())

    def test_strict_collector_receipt_and_poll_json(self):
        cfg = {**self.cfg, "telemetry_url": "https://erp.example/collector",
               "device_id": "fixture", "token": "fixture-token"}
        fixtures = [
            ("ack", b'{"accepted":true}', 0, True),
            ("telemetry", b'{"accepted":false,"accepted":true}', 0, False),
            ("ack", b'{"accepted":true,"acce\\u0070ted":true}', 0, False),
            ("poll", b'{"job":{"id":"first","id":"second"}}', 0, False),
            ("ack", b'{"accepted":true,"n":NaN}', 0, False),
            ("ack", b'{"accepted":true,"n":Infinity}', 0, False),
            ("poll", b'{"interval":1e999}', 0, False),
            ("ack", b'{"accepted":true}'+b' '*8192, 0, False),
            ("ack", b'{"accepted":true}', 10, False),
            ("ack", b'{"accepted":true,"text":"\xff"}', 0, False),
            ("poll", b'{"revision":9,"profile":{"scale":0.1}}', 0, True),
            ("ack", b'{"accepted":false}', 0, False),
        ]
        for op, raw, remaining, expected in fixtures:
            with self.subTest(op=op, raw=repr(raw[:80]), remaining=remaining), \
                    patch.object(worker.urllib.request, "build_opener") as opener:
                response = opener.return_value.open.return_value.__enter__.return_value
                response.read.return_value = raw
                response.length = remaining
                if expected:
                    self.assertIsInstance(worker.post(cfg, op, revision=9), dict)
                else:
                    with self.assertRaises((ValueError, RuntimeError, worker.http.client.IncompleteRead)):
                        worker.post(cfg, op, revision=9)

    def test_partial_content_length_retries_identical_terminal_receipt(self):
        cfg = {**self.cfg, "telemetry_url": "https://erp.example/collector",
               "device_id": "fixture", "token": "fixture-token"}
        with patch.object(worker.urllib.request, "build_opener") as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            def read(size):
                response.length = 10 if response.read.call_count == 1 else 0
                return b'{"accepted":true}'
            response.read.side_effect = read
            payload = {"revision":9, "id":"j", "lease":"l", "status":"verified", "result":"ok"}
            self.assertEqual(worker.post_read_result(cfg, "ack", **payload), {"accepted":True})
            calls = opener.return_value.open.call_args_list
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0].args[0].data, calls[1].args[0].data)

    def test_bound_telemetry_response_requires_matching_echo(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/collector","device_id":"fixture","token":"fixture-token"}
        binding=["a"*8+"-aaaa-aaaa-aaaa-"+"a"*12,None,None]
        payload={"revision":9,"sampled_at":123,"policy_revisions":binding,"health":{"oper_status":"online"}}
        digest=lambda body: worker.hashlib.sha256(worker.json.dumps({"device_id":cfg["device_id"],"op":"telemetry",**body}).encode()).hexdigest()
        accepted={"accepted":True,"policy_revisions":binding,"sampled_at":123,"request_sha256":digest(payload)}
        # Every chunk in one cycle has the same timestamp and revisions; an
        # acknowledgement for another chunk must not advance its checkpoint.
        other={**payload,"health":{"oper_status":"offline"}}
        missing_digest={k:v for k,v in accepted.items() if k!="request_sha256"}
        with patch.object(worker.urllib.request,"build_opener") as opener:
            response=opener.return_value.open.return_value.__enter__.return_value
            response.length=0
            for reply in ({"accepted":True},{**accepted,"policy_revisions":[None,None,None]},
                          {**accepted,"sampled_at":124},{**accepted,"sampled_at":True},
                          missing_digest,{**accepted,"request_sha256":digest(other)}):
                response.read.return_value=worker.json.dumps(reply).encode()
                with self.assertRaisesRegex(RuntimeError,"binding mismatch"):
                    worker.post(cfg,"telemetry",**payload)
            response.read.return_value=worker.json.dumps(accepted).encode()
            self.assertEqual(worker.post(cfg,"telemetry",**payload),accepted)
            with self.assertRaisesRegex(RuntimeError,"binding mismatch"):
                worker.post(cfg,"telemetry",**other)
            response.read.return_value=worker.json.dumps({**accepted,"request_sha256":digest(other)}).encode()
            self.assertEqual(worker.post(cfg,"telemetry",**other)["request_sha256"],digest(other))

    def test_durable_unbound_or_mixed_telemetry_is_not_replayed(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/collector","device_id":"fixture","token":"fixture-token"}
        sample={"revision":9,"sampled_at":123,"health":{"oper_status":"online"}}
        for batches in ([sample],[{**sample,"policy_revisions":[None,None,None]},
                                    {"revision":9,"sampled_at":123,"policy_revisions":[None,"a"*8+"-aaaa-aaaa-aaaa-"+"a"*12,None],"onus":[{"key":"1"}]}]):
            with worker.tempfile.TemporaryDirectory() as state:
                with worker.ProbeReceiptJournal(state,cfg) as journal:
                    journal._write({"scope":journal.scope,"batches":batches,"next":0},"telemetry.json",journal.TELEMETRY_LIMIT)
                    path=pathlib.Path(state)/"telemetry.json"
                    before=path.read_bytes()
                    with patch.object(worker,"post_read_result") as send:
                        with self.assertRaises(ValueError):
                            journal.recover_telemetry(cfg)
                        send.assert_not_called()
                    self.assertEqual(path.read_bytes(),before)

    def test_durable_telemetry_old_receiver_does_not_observe(self):
        cfg={**self.cfg,"telemetry_url":"https://erp.example/collector","device_id":"fixture","token":"fixture-token"}
        p={**self.policy,"job":None,"envelope":{},"interval":30}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal, patch.object(worker,"post",return_value=p), patch.object(worker,"unseal",return_value={"ro":self.secrets["rw"]}), patch.object(worker,"observation") as observe:
                with self.assertRaisesRegex(RuntimeError,"revision-bound receiver"):
                    worker.cycle(cfg,journal)
                observe.assert_not_called()
                self.assertFalse((pathlib.Path(state)/"telemetry.json").exists())

    def test_durable_telemetry_restart_before_poll(self):
        p = {**self.policy, "job": None, "envelope": {}, "interval": 30, "policy_revisions": [None,None,None]}
        cfg = {**self.cfg, "batch_rows": 2, "telemetry_url": "https://erp.example/collector",
               "device_id": "fixture", "token": "fixture-token"}
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state, cfg) as journal, \
                    patch.object(worker, "post", return_value=p), \
                    patch.object(worker, "unseal", return_value={"ro": self.secrets["rw"]}), \
                    patch.object(worker, "verify_pinned_identity"), \
                    patch.object(worker, "observation", return_value=({"oper_status": "online"}, [{"key":"1"}], [{"key":"2"}])), \
                    patch.object(worker, "post_read_result", side_effect=[{"accepted": True}, TimeoutError()]) as send:
                with self.assertRaises(TimeoutError):
                    worker.cycle(cfg, journal)
                original = journal._telemetry_record()["batches"]
                self.assertEqual(journal._telemetry_record()["next"], 1)
                self.assertEqual(send.call_args.kwargs, original[1])
            with worker.ProbeReceiptJournal(state, cfg) as journal, \
                    patch.object(worker, "post", side_effect=TimeoutError()) as poll, \
                    patch.object(worker, "post_read_result", return_value={"accepted": True}) as send, \
                    patch.object(worker, "observation") as observe:
                with self.assertRaises(TimeoutError):
                    worker.cycle(cfg, journal)
                self.assertEqual([c.kwargs for c in send.call_args_list], original[1:])
                self.assertIsNone(journal._telemetry_record())
                poll.assert_called_once_with(cfg, "poll")
                observe.assert_not_called()

    def test_durable_telemetry_exact_replay_after_checkpoint_loss(self):
        cfg = {**self.cfg, "telemetry_url": "https://erp.example/collector",
               "device_id": "fixture", "token": "fixture-token"}
        batches = [{"revision":9,"sampled_at":123,"policy_revisions":[None,None,None],"health":{"oper_status":"online"}},
                   {"revision":9,"sampled_at":123,"policy_revisions":[None,None,None],"onus":[{"key":"1"}]}]
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal:
                journal.save_telemetry(batches)
                with patch.object(worker,"post_read_result",return_value={"accepted":True}), \
                        patch.object(journal,"_write",side_effect=OSError()):
                    with self.assertRaises(OSError):
                        journal.recover_telemetry(cfg)
            with worker.ProbeReceiptJournal(state,cfg) as journal, \
                    patch.object(worker,"post_read_result",return_value={"accepted":True}) as send:
                journal.recover_telemetry(cfg)
                self.assertEqual([c.kwargs for c in send.call_args_list],batches)
                self.assertIsNone(journal._telemetry_record())

    def test_durable_telemetry_capacity_reserves_checkpoint_and_denial(self):
        import errno
        cfg = {**self.cfg, "telemetry_url":"https://erp.example/collector",
               "device_id":"fixture", "token":"fixture-token"}
        for count in (1, 9, 10, 99, 100):
            with self.subTest(count=count), worker.tempfile.TemporaryDirectory() as state:
                batch = {"revision":9,"sampled_at":123,"policy_revisions":[None,None,None]}
                batches = [{**batch,"health":{"oper_status":"online"}}] + [
                    {**batch,"ports":[{"key":str(i)}]} for i in range(count-1)]
                path = pathlib.Path(state)/"telemetry.json"
                with worker.ProbeReceiptJournal(state,cfg) as journal:
                    record = {"scope":journal.scope,"batches":batches,"next":0}
                    largest = {**record,"next":count,"blocked":True}
                    limit = len(worker.json.dumps(largest,separators=(",",":"),allow_nan=False).encode())
                    with patch.object(journal,"TELEMETRY_LIMIT",limit-1), patch.object(worker,"post_read_result") as send:
                        with self.assertRaisesRegex(ValueError,"Oversized collector receipt"):
                            worker.deliver_telemetry(cfg,journal,batches)
                        send.assert_not_called()
                        self.assertFalse(path.exists())
                    with patch.object(journal,"TELEMETRY_LIMIT",limit):
                        journal.save_telemetry(batches)
                        before = path.read_bytes()
                        with patch.object(worker,"post_read_result",return_value={"accepted":True}) as send, \
                                patch.object(worker,"post") as poll, \
                                patch.object(worker.os,"fsync",side_effect=OSError(errno.ENOSPC,"fixture full")):
                            with self.assertRaises(OSError) as raised:
                                worker.cycle(cfg,journal)
                            self.assertEqual(raised.exception.errno,errno.ENOSPC)
                            send.assert_called_once_with(cfg,"telemetry",**batches[0])
                            poll.assert_not_called()
                        self.assertEqual(path.read_bytes(),before)
                        self.assertEqual(list(pathlib.Path(state).glob(".probe-*")),[])
                        # A largest checkpoint fits without rewriting the observation.
                        journal._write(largest,"telemetry.json",limit)
                        self.assertEqual(journal._telemetry_record(),largest)

    def test_durable_telemetry_rejection_and_scope(self):
        cfg = {**self.cfg, "telemetry_url": "https://erp.example/collector",
               "device_id": "fixture", "token": "fixture-token"}
        batches = [{"revision":9,"sampled_at":123,"policy_revisions":[None,None,None],"health":{"oper_status":"online"}}]
        for code in (400,401,403,409,413,422,429,503):
            with self.subTest(code=code), worker.tempfile.TemporaryDirectory() as state:
                with worker.ProbeReceiptJournal(state,cfg) as journal:
                    journal.save_telemetry(batches)
                    with patch.object(worker,"post_read_result",side_effect=worker.urllib.error.HTTPError("",code,"",{},None)):
                        with self.assertRaises(worker.urllib.error.HTTPError):
                            journal.recover_telemetry(cfg)
                    self.assertEqual(journal._telemetry_record()["next"],0)
                with worker.ProbeReceiptJournal(state,cfg) as journal, \
                        patch.object(worker,"post_read_result",return_value={"accepted":True}) as send:
                    if code in (429,503):
                        journal.recover_telemetry(cfg)
                        send.assert_called_once_with(cfg,"telemetry",**batches[0])
                    else:
                        with self.assertRaises(RuntimeError):
                            journal.recover_telemetry(cfg)
                        send.assert_not_called()
        with worker.tempfile.TemporaryDirectory() as state:
            with worker.ProbeReceiptJournal(state,cfg) as journal:
                journal.save_telemetry(batches)
                with self.assertRaises(RuntimeError):
                    journal.save_telemetry(batches)
            changed={**cfg,"token":"different"}
            with worker.ProbeReceiptJournal(state,changed) as journal, patch.object(worker,"post_read_result") as send:
                with self.assertRaises(ValueError):
                    journal.recover_telemetry(changed)
                send.assert_not_called()

class OracleContinuousRead(unittest.TestCase):
    def test_usm_only_reads_fixed_scalars_and_hides_credentials(self):
        from types import SimpleNamespace
        spec=importlib.util.spec_from_file_location("isp_snmp",pathlib.Path("scripts/mikrotik/oracle-inspector-snmp.py"))
        snmp=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(snmp)
        task={"host":"10.1.2.3","port":18161,"sysName":"fixture","sysObject":"1.3.6.1.4.1.22","version":"3","usm":{
            "user":"reader","authProtocol":"SHA-256","privProtocol":"AES","auth":"fixture-auth","priv":"fixture-priv"}}
        def run(argv,**opts):
            self.assertEqual(argv[0],"/usr/bin/snmpget")
            self.assertNotIn("fixture-auth",str(argv))
            self.assertNotIn("fixture-priv",str(opts["env"]))
            conf=pathlib.Path(opts["env"]["SNMPCONFPATH"])/"snmp.conf"
            self.assertIn('defAuthPassphrase "fixture-auth"',conf.read_text())
            self.assertIn("udp:10.1.2.3:18161",argv)
            return SimpleNamespace(returncode=0,stdout=b'.1.3.6.1.2.1.1.5.0 "fixture"\n.1.3.6.1.2.1.1.2.0 .1.3.6.1.4.1.22\n.1.3.6.1.2.1.1.3.0 4200\n',stderr=b"")
        with patch.object(snmp.subprocess,"run",side_effect=run):
            self.assertEqual(snmp.observe(task,["10.0.0.0/8"])["ticks"],4200)
            self.assertEqual(snmp.observe({**task,"sysName":"wrong"},["10.0.0.0/8"])["result"],"identity_mismatch")
        with patch.object(snmp.subprocess,"run",return_value=SimpleNamespace(returncode=1,stderr=b"Authentication failure")):
            self.assertEqual(snmp.observe(task,["10.0.0.0/8"])["result"],"authentication")
        public = {**task, "host":"11.12.13.14", "access":"dst_nat", "usm":{**task["usm"], "authProtocol":"MD5", "privProtocol":"DES"}}
        with patch.object(snmp.subprocess,"run",return_value=SimpleNamespace(returncode=1,stderr=b"Timeout: No Response")) as client:
            for invalid, enabled in [(public,False),({**public,"version":"2c"},True),({**public,"community":"unused"},True),({**public,"host":"127.0.0.1"},True),({**public,"host":"224.0.0.1"},True)]:
                self.assertEqual(snmp.observe(invalid,[],enabled)["result"],"host_policy")
            client.assert_not_called()
            self.assertEqual(snmp.observe(public,[],True)["result"],"timeout")
            args=client.call_args.args[0]
            self.assertIn("udp:11.12.13.14:18161",args)
            self.assertIn("MD5",args); self.assertIn("DES",args)
        with patch.object(snmp.subprocess,"run",side_effect=FileNotFoundError):
            self.assertEqual(snmp.observe(task,["10.0.0.0/8"])["result"],"v3_unavailable")

    def test_private_get_and_matching_receipt(self):
        import importlib.util
        from unittest.mock import MagicMock, patch
        spec = importlib.util.spec_from_file_location("oracle_snmp", pathlib.Path("scripts/mikrotik/oracle-inspector-snmp.py"))
        agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(agent)
        f = agent.field
        community = b"synthetic-read"
        oid = bytes([43, 6, 1, 4, 1, 99])
        task = dict(host="10.2.3.4", port=5161, sysName="test", sysObject="1.3.6.1.4.1.99", community=community.decode())
        bindings = b"".join(f(48, f(6, k) + f(tag, v)) for k, tag, v in zip(agent.SCALARS, (4, 6, 67), (b"test", oid, bytes([100]))))
        reply = f(48, f(2, bytes([1])) + f(4, community) + f(162, f(2, bytes([1])) + f(2, bytes([0])) * 2 + f(48, bindings)))
        sock = MagicMock()
        sock.__enter__.return_value = sock
        sock.recv.return_value = reply
        with patch.object(agent.socket, "socket", return_value=sock) as opened, patch.object(agent.secrets, "randbelow", return_value=0):
            self.assertEqual(agent.observe(task, ["192.168.0.0/16"]), {"result":"host_policy"})
            opened.assert_not_called()
            self.assertEqual(agent.observe(task, ["10.0.0.0/8"])["ticks"], 100)
            sock.connect.assert_called_with(("10.2.3.4",5161))
            self.assertEqual(agent.observe(dict(task,sysName="different"), ["10.0.0.0/8"])["result"], "identity_mismatch")
            sock.recv.return_value=reply[:-1]
            self.assertEqual(agent.observe(task, ["10.0.0.0/8"])["result"], "invalid_reply")
            sock.recv.side_effect=TimeoutError
            self.assertEqual(agent.observe(task, ["10.0.0.0/8"])["result"], "timeout")

    def test_get_round_trip(self):
        import concurrent.futures
        import socket
        spec = importlib.util.spec_from_file_location("oracle_snmp", pathlib.Path("scripts/mikrotik/oracle-inspector-snmp.py"))
        agent = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(agent)
        f = agent.field
        cases = {"valid":"read", "wrong community":"invalid_reply", "wrong request id":"invalid_reply",
                 "wrong oid":"invalid_reply", "wrong identity":"identity_mismatch", "truncated":"invalid_reply",
                 "trailing":"invalid_reply", "access denied":"access_denied", "oversized":"invalid_reply", "timeout":"timeout"}
        for case, expected in cases.items():
            with self.subTest(case=case), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as peer, concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                peer.bind(("127.0.0.1",0))
                peer.settimeout(5)
                def respond():
                    raw, sender = peer.recvfrom(4096)
                    message = agent.Reader(raw)
                    outer = agent.Reader(message.take(48))
                    message.end()
                    self.assertEqual(outer.take(2), bytes([1]))
                    community = outer.take(4)
                    pdu = agent.Reader(outer.take(160))
                    outer.end()
                    rid = pdu.take(2)
                    self.assertEqual(pdu.take(2)+pdu.take(2), bytes(2))
                    bindings = agent.Reader(pdu.take(48))
                    for oid in agent.SCALARS:
                        part = agent.Reader(bindings.take(48))
                        self.assertEqual(part.take(6),oid)
                        self.assertEqual(part.take(5),b"")
                        part.end()
                    bindings.end()
                    pdu.end()
                    if case == "timeout":
                        return
                    if case == "wrong community":
                        community = b"foreign"
                    if case == "wrong request id":
                        rid = bytes([2 if int.from_bytes(rid,"big")==1 else 1])
                    oids = list(agent.SCALARS)
                    if case == "wrong oid":
                        oids[0] = oids[1]
                    reply = b"".join(f(48,f(6,k)+f(tag,v)) for k,tag,v in zip(oids,(4,6,67),(b"foreign" if case=="wrong identity" else b"test",bytes([43,6,1,4,1,99]),bytes([99]))))
                    status = bytes([6 if case=="access denied" else 0])
                    packet = f(48,f(2,bytes([1]))+f(4,community)+f(162,f(2,rid)+f(2,status)+f(2,bytes([0]))+f(48,reply)))
                    if case == "truncated":
                        packet = packet[:-1]
                    if case == "trailing":
                        packet += b"\x00"
                    if case == "oversized":
                        packet += bytes(4097)
                    peer.sendto(packet,sender)
                responding = pool.submit(respond)
                task = dict(host="127.0.0.1",port=peer.getsockname()[1],community="fixture read",sysName="test",sysObject="1.3.6.1.4.1.99")
                result = agent.observe(task,["127.0.0.0/8"])
                responding.result(timeout=5)
                self.assertEqual(result["result"],expected)
                if case == "valid":
                    self.assertEqual(result["ticks"],99)
                else:
                    self.assertNotIn("ticks",result)

if __name__=="__main__":
    unittest.main()
