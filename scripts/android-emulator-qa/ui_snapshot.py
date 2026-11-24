"""Read only a newly completed UIAutomator dump from the disposable QA guest."""
import subprocess
from uuid import uuid4
from xml.etree import ElementTree as ET


def fresh_ui_tree(adb):
    # A failed uiautomator dump can exit zero and leave the previous XML intact.
    # Unique paths also prevent a timed-out remote dump from racing a later poll.
    remote = '/sdcard/jupiter-qa-' + uuid4().hex + '.xml'
    try:
        report = adb('shell', 'uiautomator', 'dump', remote)
        if remote.encode() not in report or b'ERROR:' in report.upper():
            raise subprocess.SubprocessError('Fresh UIAutomator dump not confirmed')
        tree = ET.fromstring(adb('exec-out', 'cat', remote))
        if tree.tag != 'hierarchy' or next(tree.iter('node'), None) is None:
            raise subprocess.SubprocessError('Fresh UIAutomator hierarchy is empty')
        return tree
    finally:
        try:
            adb('shell', 'rm', '-f', remote)
        except subprocess.SubprocessError:
            pass  # Disposable guest; the next poll never reuses this path.
