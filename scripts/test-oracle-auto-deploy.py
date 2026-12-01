"""Exercise the installed supervisor against fake Git, systemd, Wrangler and health receipts."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPTS=Path(__file__).resolve().parent
SHA="1"*40

class DeployTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.bash=shutil.which("bash") or r"C:\Program Files\Git\bin\bash.exe"
        for d in ("repo","bin","pub","qa/source/build/server","lib/wrangler","credentials"):
            (self.root/d).mkdir(parents=True)
        shutil.copyfile(SCRIPTS/"oracle-deploy/repository.sh", self.root/"lib/repository.sh")
        for name in ("cloudflare-token","cloudflare-account"):
            (self.root/"credentials"/name).write_text("fixture")
        (self.root/"release.lock").touch()
        script=(SCRIPTS/"oracle-auto-deploy.sh").read_text()
        for original,target in (("/usr/local/lib/jupiter-oracle-deploy","lib"),
            ("/var/lib/jupiter-oracle-qa","qa"),("/var/lib/jupiter-oracle-publish","pub"),
            ("/opt/jupiterbd/isp-erp","repo"),("/run/lock/jupiter-oracle-release.lock","release.lock")):
            script=script.replace(original,'"$FIXTURE/'+target+'"')
        (self.root/"run.sh").write_bytes(script.encode())
        mocks={
            "git": 'case "$*" in *get-url*) printf "%s\\n" "${CHECKOUT_URL:-https://github.com/jupiteronlinebd-oss/isp-erp.git}";; *ls-remote*) printf "%s\\trefs/heads/main\\n" "$REV";; *) exit 20;; esac',
            "systemctl": '''case "$*" in
                *jupiter-oracle-qa.service) echo qa >> "$FIXTURE/calls"; test -z "$FAIL_QA" || exit 1; echo "$REV" > "$FIXTURE/qa/qualified";;
                *jupiter-oracle-schema.service) echo migrations >> "$FIXTURE/calls"; test -z "$FAIL_MIGRATION";;
                *) exit 1;;
            esac''',
            "npx": 'echo publish >> "$FIXTURE/calls"; test -z "$AMBIGUOUS" || exit 1; echo "$REV" > "$FIXTURE/live"',
            "curl": 'echo "HTTP/2 200"; old=0000000000000000000000000000000000000000; if test -f "$FIXTURE/live"; then old=$(cat "$FIXTURE/live"); fi; echo "X-Jupiter-Release-SHA: $old"',
            "python3": 'echo "$*" >> "$FIXTURE/events"; if [[ "$*" == *preflight.py* && -n "$NO_SCHEMA" ]]; then exit 1; fi',
            "sleep":"true", "sync":"true",
        }
        if os.name=="nt":
            mocks["flock"]="true"  # Linux contention is verified separately.
        for name,body in mocks.items():
            p=self.root/"bin"/name
            p.write_bytes(("#!/usr/bin/env bash\n"+body+"\n").encode())
            p.chmod(0o755)
    def invoke(self,mode="timer",**extra):
        env={**os.environ,"REV":SHA,**extra}
        command='export FIXTURE="$PWD" STATE_DIRECTORY="$PWD/pub" CREDENTIALS_DIRECTORY="$PWD/credentials"; export PATH="$PWD/bin:$PATH"; exec bash run.sh "$1"'
        return subprocess.run([self.bash,"-c",command,"fixture",mode],env=env,cwd=self.root,capture_output=True,timeout=30)
    def calls(self):
        return (self.root/"calls").read_text().splitlines()
    def test_installer_accepts_public_account_without_a_terminal(self):
        cfg=self.root/"credentials"
        (cfg/"cloudflare-account").unlink()
        helper=(SCRIPTS/"oracle-deploy/account.sh").resolve().as_posix()
        account="0123456789abcdef"*2
        def configure(value):
            return subprocess.run([self.bash,"-c",'. "$1"; configure_cloudflare_account "$2" "$3"',
                                   "_",helper,cfg.as_posix(),value],
                                  stdin=subprocess.DEVNULL,capture_output=True,timeout=5)
        self.assertNotEqual(configure("broken").returncode,0)
        self.assertFalse((cfg/"cloudflare-account").exists())
        for value in (" "+account.upper()+"\r",account,""):
            result=configure(value)
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn(account.encode(),result.stdout)
        self.assertNotEqual(configure("a"*32).returncode,0)
        self.assertEqual((cfg/"cloudflare-account").read_text(),account)
    def test_owner_ssh_checkout(self):
        for url in ("git@github.com:jupiteronlinebd-oss/isp-erp.git",
                    "github.com:jupiteronlinebd-oss/isp-erp",
                    "ssh://git@github.com:22/jupiteronlinebd-oss/isp-erp"):
            result=self.invoke(CHECKOUT_URL=url)
            self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls().count("publish"),1)
    def test_wrong_repo_is_rejected_before_fetch(self):
        for url in ("git@github.com:other/isp-erp.git","https://example.net/jupiteronlinebd-oss/isp-erp.git","https://github.com/jupiteronlinebd-oss/isp-erp.git\nhttps://elsewhere.invalid/repo"):
            result=self.invoke(CHECKOUT_URL=url)
            self.assertNotEqual(result.returncode,0)
            self.assertIn(b"Expected one GitHub",result.stderr)
            self.assertFalse((self.root/"calls").exists())
    def test_tests_and_schema_must_pass_before_publish(self):
        self.assertNotEqual(self.invoke(FAIL_QA="1").returncode,0)
        self.assertEqual(self.invoke().returncode,0)
        self.assertEqual(self.calls(),["qa"])
        self.assertNotEqual(self.invoke("manual",NO_SCHEMA="1").returncode,0)
        self.assertNotIn("publish",self.calls())
        result=self.invoke("manual")
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.invoke("manual").returncode,0)
        self.assertEqual(self.calls().count("publish"),1)
    def test_lost_ack_never_resubmits(self):
        self.assertNotEqual(self.invoke(AMBIGUOUS="1").returncode,0)
        self.assertNotEqual(self.invoke("manual").returncode,0)
        (self.root/"live").write_text(SHA)
        result=self.invoke()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls().count("publish"),1)
    def test_schema_failure_blocks_upload_and_retry_reuses_qualification(self):
        self.assertNotEqual(self.invoke(FAIL_MIGRATION="1").returncode,0)
        self.assertEqual(self.calls(),["qa","migrations"])
        (self.root/"pub/recheck").write_text("0")
        result=self.invoke()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.calls(),["qa","migrations","migrations","publish"])
    @unittest.skipIf(os.name=="nt","Linux flock required")
    def test_competing_trigger(self):
        import fcntl
        with (self.root/"release.lock").open() as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            self.assertEqual(self.invoke().returncode,0)
            self.assertFalse((self.root/"calls").exists())

if __name__=="__main__":
    unittest.main()
