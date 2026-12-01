"""Track serial provisioning without recording console text, commands or credentials."""
import re
import time


# Only these fixed labels can reach the operator. The serial stream may echo secrets.
MILESTONES = (
    (r"(?i)UEFI firmware|EDK II|BdsDxe:", "uefi"),
    (r"(?i)EFI stub:|Booting Linux Kernel", "kernel"),
    (r"(?i)Starting services", "services"),
    (r"(?i)(?:Start PXE|PXE-E[0-9]+)", "pxe"),
    (r"(?i)no bootable (?:option|device)|no boot option", "no-boot-device"),
    (r"(?i)failed to load Boot[0-9a-f]+", "efi-load-failed"),
    (r"(?i)kernel panic", "kernel-panic"),
    (r"(?i)could not access KVM|failed to initialize kvm", "kvm-error"),
    (r"(?i)permission denied|access denied", "access-denied"),
)
START_CONSOLE = r"(?i)press\s+(?:the\s+)?['\"]?(?:enter|return)['\"]?\s+(?:key\s+)?to\s+(?:start|activate|initiate|access)\s+(?:the\s+|this\s+)?console"
LOGIN = r"(?i)\blogin\s*:"
SHELL = r"(?im)(?:^|[\r\n])(?:\x1b\[[0-?]*[ -/]*[@-~])*Shell>\s*"
CSI = r"(?:\x1b\[[0-?]*[ -/]*[@-~])*"
PROMPT = rf"\[{CSI}admin{CSI}@[^\]\r\n]+\]{CSI}[ \t]*{CSI}(?:/[^>\r\n]*)?>{CSI}[ \t]*"
CONFIRM = r"(?i)\[\s*y\s*/\s*n\s*\]"


class ConsoleProgress:
    def __init__(self, timeout_error, eof_error):
        self.events = (timeout_error, eof_error)
        self.stage = "starting"
        self.milestone = "no-recognized-serial-output"

    def move(self, stage):
        if stage != self.stage:
            self.stage = stage
            print("CHR stage="+stage, flush=True)

    def wait(self, vm, patterns, timeout=180):
        try:
            result = vm.expect(patterns, timeout=timeout)
        except self.events as exc:
            self.note(getattr(vm, "before", ""))
            why = "timeout" if isinstance(exc, self.events[0]) else "console-closed"
            raise RuntimeError(f"CHR STOP stage={self.stage} event={why} last={self.milestone}") from None
        self.note(vm.before)
        return result

    def note(self, text):
        if not isinstance(text, str):
            return
        matches = [(m.start(), label) for pattern,label in MILESTONES for m in re.finditer(pattern,text)]
        if matches:
            self.milestone = max(matches)[1]

    def await_login(self, vm, label):
        self.move(label+"/login")
        self.milestone = "no-recognized-serial-output"
        deadline = time.monotonic()+300
        attempted_file = False
        activated = False
        while True:
            remaining = deadline-time.monotonic()
            if remaining <= 0:
                raise RuntimeError(f"CHR STOP stage={self.stage} event=boot-deadline last={self.milestone}")
            result = self.wait(vm, [LOGIN, START_CONSOLE, SHELL], remaining)
            if result == 0:
                self.milestone = "routeros-login"
                return
            if result == 1:
                if activated:
                    raise RuntimeError(f"CHR STOP stage={self.stage} event=console-activation-repeated")
                activated = True
                vm.send("\r")
            else:
                if attempted_file:
                    raise RuntimeError(f"CHR STOP stage={self.stage} event=efi-loader-returned-to-shell")
                attempted_file = True
                self.milestone = "efi-shell"
                print("CHR firmware shell: trying the ARM64 EFI loader on the guest disk", flush=True)
                vm.send("fs0:\\EFI\\BOOT\\BOOTAA64.EFI\r")
