"""UIAutomator evidence contains only disposable test data."""
import re
import subprocess
import sys
import time
from pathlib import Path
from xml.etree import ElementTree as ET

out=Path(sys.argv[1])
def adb(*args):
    return subprocess.check_output(['adb','-s','emulator-5554',*args],timeout=8)
def screenshot(name):
    frame=adb('exec-out','screencap','-p')
    if not frame.startswith(b'\x89PNG\r\n\x1a\n') or len(frame)<24:
        raise AssertionError('Synthetic screen capture was not a PNG')
    (out/f'{name}.png').write_bytes(frame)
def ui():
    adb('shell','uiautomator','dump','/sdcard/jupiter-qa.xml')
    raw=adb('exec-out','cat','/sdcard/jupiter-qa.xml')
    return ET.fromstring(raw)
def label(n):
    return [n.attrib.get('text',''),n.attrib.get('content-desc','')]
def await_tree(pred, seconds=60):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            tree=ui()
            if pred(tree): return tree
        except (subprocess.SubprocessError, ET.ParseError): pass
        time.sleep(1)
    raise AssertionError('Expected synthetic app screen was not visible')
def find(tree,names,*,action=False):
    return next((node for node in tree.iter('node')
                 if any(x in names for x in label(node))
                 and (not action or (node.get('clickable')=='true' and node.get('enabled')=='true'))),None)
def tap(node):
    x,y,a,b=map(int,re.findall(r'\d+',node.attrib['bounds']))
    adb('shell','input','tap',str((x+a)//2),str((y+b)//2))
def visible(names, step, *, action=False):
    tree=await_tree(lambda t:find(t,names,action=action) is not None)
    # No full UI dump is retained; PNGs are taken only at explicit synthetic checkpoints.
    (out/'ui-smoke.txt').open('a').write(step+' passed\n')
    return tree
fields=lambda tree:[n for n in tree.iter('node') if n.attrib.get('class')=='android.widget.EditText']
def login(identifier):
    tree=await_tree(lambda t:len(fields(t))>=2)
    tap(fields(tree)[0]); adb('shell','input','text',identifier)
    tree=await_tree(lambda t:len(fields(t))>=2)
    tap(fields(tree)[1]); adb('shell','input','text','Synthetic-only-pass!')
    adb('shell','input','keyevent','4')
    adb('emu','geo','fix','90.1','23.5')
    actions={'Log in','লগ ইন'}
    tree=await_tree(lambda t:find(t,actions,action=True) is not None)
    tap(find(tree,actions,action=True))
visible({'Password recovery','পাসওয়ার্ড পুনরুদ্ধার'},'Cold-launch login')
screenshot('01-login-empty')
login('qa-staff@example.invalid')
visible({'Synthetic Staff'},'Synthetic staff identity')
screenshot('02-staff-dashboard')
tree=await_tree(lambda t:find(t,{'Menu','মেনু'}) is not None)
tap(find(tree,{'Menu','মেনু'}))
tree=visible({'Online Client Monitoring','অনলাইন গ্রাহক পর্যবেক্ষণ'},'Scoped staff drawer')
tap(find(tree,{'Online Client Monitoring','অনলাইন গ্রাহক পর্যবেক্ষণ'}))
visible({'Synthetic Client'},'Scoped monitoring fixture row')
screenshot('03-staff-monitoring')
adb('shell','am','force-stop','bd.jupiter.erp.qaoffline')
adb('shell','pm','clear','bd.jupiter.erp.qaoffline')
for perm in ('ACCESS_COARSE_LOCATION','ACCESS_FINE_LOCATION'):
    adb('shell','pm','grant','bd.jupiter.erp.qaoffline','android.permission.'+perm)
# UI readiness, not ActivityManager's blocking window-drawn timer, is the
# acceptance criterion. Re-check the login screen after clearing staff data.
launch=adb('shell','am','start','bd.jupiter.erp.qaoffline/.MainActivity')
if re.search(rb'(^Error|^Exception|unable to resolve)',launch,re.I|re.M):
    raise AssertionError('Synthetic customer activity launch rejected')
visible({'Password recovery','পাসওয়ার্ড পুনরুদ্ধার'},'Customer cold-launch login')
login('QA-CUSTOMER')
visible({'Synthetic Client'},'Synthetic customer portal')
visible({'View your invoices','আপনার বিল দেখুন'},'Customer-only bills control',action=True)
screenshot('04-customer-portal')
