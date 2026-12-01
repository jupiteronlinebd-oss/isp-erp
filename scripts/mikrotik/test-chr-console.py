"""Regression cases for serial boot diagnosis. All transcripts are synthetic."""
import contextlib
import io
from pathlib import Path
import re
import runpy
import unittest

console = runpy.run_path(str(Path(__file__).with_name("chr-console.py")))


class Serial:
    def __init__(self, transcript):
        self.text = transcript
        self.before = ""
        self.sent = []

    def expect(self, patterns, timeout):
        if isinstance(patterns, str):
            patterns = [patterns]
        matches = [(m.start(), i, m.end()) for i,rx in enumerate(patterns) if (m:=re.search(rx,self.text))]
        if not matches:
            self.before = self.text
            raise TimeoutError
        start,index,end = min(matches)
        self.before,self.text = self.text[:start],self.text[end:]
        return index

    def send(self,data):
        self.sent.append(data)


class SerialTests(unittest.TestCase):
    def new(self):
        return console["ConsoleProgress"](TimeoutError,EOFError)

    def test_disk_is_preferred_and_no_nic_boot_roms(self):
        args=runpy.run_path(str(Path(__file__).with_name("chr-arm64.py")))["machine"]("disk","vars","user,id=wan")
        self.assertIn("virtio-blk-pci,drive=disk,bootindex=1",args)
        nics=[v for v in args if v.startswith("virtio-net-pci,")]
        self.assertEqual(len(nics),16)
        self.assertTrue(all("romfile=," in v for v in nics))

    def test_idle_console_and_direct_login(self):
        for txt,expected in [("MikroTik Login:",[]),("Press 'Enter' to activate this console.\r\nMikroTik Login:",["\r"])]:
            vm=Serial(txt);self.new().await_login(vm,"first-boot");self.assertEqual(vm.sent,expected)

    def test_shell_fallback_only_after_actual_prompt(self):
        vm=Serial("Press ESC to go to Shell\r\nShell> fs0:\r\nEFI stub: Booting Linux Kernel\r\nMikroTik Login:")
        self.new().await_login(vm,"first-boot");self.assertEqual(vm.sent,["fs0:\\EFI\\BOOT\\BOOTAA64.EFI\r"])
        vm=Serial("Press ESC to go to Shell\r\nMikroTik Login:")
        self.new().await_login(vm,"first-boot");self.assertEqual(vm.sent,[])
        vm=Serial("Shell> Output\r\nShell> ")
        with self.assertRaisesRegex(RuntimeError,"efi-loader-returned-to-shell"):
            self.new().await_login(vm,"package-reboot")
        self.assertEqual(len(vm.sent),1)

    def test_timeout_contains_safe_facts_only(self):
        vm=Serial("UEFI firmware\r\nEFI stub: Booting Linux Kernel\r\nsensitive fixture token 1234")
        logs=io.StringIO()
        with contextlib.redirect_stdout(logs),self.assertRaises(RuntimeError) as err:
            self.new().await_login(vm,"first-boot")
        self.assertEqual(str(err.exception),"CHR STOP stage=first-boot/login event=timeout last=kernel")
        self.assertNotIn("sensitive",logs.getvalue())

    def test_prompt_with_and_without_style(self):
        for t in ("[admin@MikroTik] > ","[admin@my-lab] /interface> ","[\x1b[32madmin\x1b[0m@Router] \x1b[0m> "):
            self.assertRegex(t,console["PROMPT"])


if __name__=="__main__":
    unittest.main()
