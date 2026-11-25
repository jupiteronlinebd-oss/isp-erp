"""UIAutomator evidence contains only disposable test data."""
import re
import struct
import subprocess
import sys
import time
from pathlib import Path
from xml.etree import ElementTree as ET
from ui_snapshot import fresh_ui_tree

out=Path(sys.argv[1])
def adb(*args):
    # Android input can block while the IME settles on a cold, restored viewport.
    # Keep read-only polling at 8s; allow a bounded 25s only for input mutations.
    # Never replay a timed-out mutation: the guest might already have applied it.
    timeout=25 if args[:2]==('shell','input') else 8
    return subprocess.check_output(['adb','-s','emulator-5554',*args],timeout=timeout)
def screenshot(name, dimensions=None):
    frame=adb('exec-out','screencap','-p')
    if not frame.startswith(b'\x89PNG\r\n\x1a\n') or len(frame)<24 or frame[12:16]!=b'IHDR':
        raise AssertionError('Synthetic screen capture was not a PNG')
    if dimensions is not None and struct.unpack('>II',frame[16:24])!=dimensions:
        raise AssertionError('Synthetic screen did not match compact display')
    (out/f'{name}.png').write_bytes(frame)
def ui():
    return fresh_ui_tree(adb)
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
APP='bd.jupiter.erp.qaoffline'
ACTION_CLASS={'android.widget.Button','android.view.View','android.view.ViewGroup',
              'android.widget.FrameLayout','android.widget.LinearLayout','android.widget.TextView'}
def rect(node):
    m=re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node.get('bounds',''))
    if not m: return None
    a,b,c,d=map(int,m.groups())
    return (a,b,c,d) if c>a and d>b else None
def find_login_action(tree,names):
    parents={child:parent for parent in tree.iter('node') for child in parent if child.tag=='node'}
    candidates=set()
    label_seen=False
    for entry in tree.iter('node'):
        if entry.get('package')!=APP or not any(value in names for value in label(entry)):
            continue
        label_seen=True
        box=rect(entry)
        if box is None: continue
        x,y,a,b=box
        node=entry
        for _ in range(4):
            if node is None or node.get('package')!=APP or node.get('enabled')!='true': break
            if node.get('clickable')=='true':
                area=rect(node)
                if area is not None and node.get('class') in ACTION_CLASS and not any(
                    child.get('class')=='android.widget.EditText' for child in node.iter('node')
                ):
                    l,t,r,bt=area
                    if l<=x<a<=r and t<=y<b<=bt and bt-t<=6*(b-y):
                        candidates.add(node)
                # Never jump across a different clickable container.
                break
            node=parents.get(node)
    if len(candidates)==1: return next(iter(candidates)), 'found'
    if len(candidates)>1: return None, 'ambiguous'
    return None, 'label-without-safe-action' if label_seen else 'label-not-exposed'
def tap(node):
    x,y,a,b=map(int,re.findall(r'\d+',node.attrib['bounds']))
    adb('shell','input','tap',str((x+a)//2),str((y+b)//2))
def visible(names, step, *, action=False):
    tree=await_tree(lambda t:find(t,names,action=action) is not None)
    # No full UI dump is retained; PNGs are taken only at explicit synthetic checkpoints.
    (out/'ui-smoke.txt').open('a').write(step+' passed\n')
    return tree
fields=lambda tree:[n for n in tree.iter('node') if n.get('package')==APP and n.get('class')=='android.widget.EditText']
def login(identifier):
    tree=await_tree(lambda t:len(fields(t))==2)
    tap(fields(tree)[0])
    (out/'ui-smoke.txt').open('a').write('Synthetic identifier field tapped\n')
    adb('shell','input','text',identifier)
    # Check the actual fresh UI before entering the password; do not save field values.
    tree=await_tree(lambda t:len(fields(t))==2 and fields(t)[0].get('text')==identifier)
    (out/'ui-smoke.txt').open('a').write('Synthetic identifier entry verified\n')
    tap(fields(tree)[1]); adb('shell','input','text','Synthetic-only-pass!')
    (out/'ui-smoke.txt').open('a').write('Synthetic password input command completed\n')
    adb('shell','input','keyevent','4')
    adb('emu','geo','fix','90.1','23.5')
    actions={'Log in','লগ ইন'}
    node=None
    last='no-ui-tree'
    def login_action_ready(tree):
        nonlocal node,last
        node,last=find_login_action(tree,actions)
        return node is not None
    try:
        await_tree(login_action_ready)
    except AssertionError:
        (out/'ui-smoke.txt').open('a').write('login-action: '+last+'\n')
        raise AssertionError('Synthetic login action was not safely identified') from None
    tap(node)
    (out/'ui-smoke.txt').open('a').write('Synthetic login action tapped\n')
def await_identity(names, step):
    # A fix injected before the button tap can predate the actual native GPS
    # request. Supply fresh fixes only to the disposable emulator while the
    # real app obtains location and performs the real synthetic HTTPS login.
    # Never substitute a location payload or bypass the authentication gate.
    if adb('emu','avd','name').splitlines()[0].strip()!=b'jupiter-qa':
        raise AssertionError('Refusing synthetic GPS outside QA AVD')
    phases=set()
    deadline=time.monotonic()+60
    while time.monotonic()<deadline:
        result=adb('emu','geo','fix','90.1','23.5')
        if b'OK' not in result.splitlines():
            raise AssertionError('Synthetic emulator GPS injection not acknowledged')
        try:
            tree=ui()
        except (subprocess.SubprocessError, ET.ParseError):
            time.sleep(1)
            continue
        nodes=[n for n in tree.iter('node') if n.get('package')==APP]
        if any(any(v in names for v in label(n)) for n in nodes):
            (out/'ui-smoke.txt').open('a').write(step+' passed\n')
            return
        # Record only fixed stage names, never UI text, credentials or tokens.
        if any(any(v in {'Signing in…','লগ ইন হচ্ছে…'} for v in label(n)) for n in nodes):
            phases.add('signing-in')
        if any(any(v in {'Log in','লগ ইন'} for v in label(n)) for n in nodes):
            phases.add('login-visible')
        if any(any(v in {'Network request failed','Unable to connect.'} for v in label(n)) for n in nodes):
            phases.add('transport-error')
        if any(any(v in {'Location permission is required to sign in to JupiterBD ERP.'} for v in label(n)) for n in nodes):
            phases.add('location-permission-error')
        if any(any(v in {'Synthetic login rejected','Fixture origin required','Fixture host required','Wrong fixture account'} for v in label(n)) for n in nodes):
            phases.add('fixture-rejected')
        if any(any(v in {'Identity is required','Password is required','লগইন আইডি বা ক্লায়েন্ট কোড লিখুন','পাসওয়ার্ড লিখুন'} for v in label(n)) for n in nodes):
            phases.add('input-required')
        time.sleep(1)
    (out/'ui-smoke.txt').open('a').write(step+' not verified; phases='+(','.join(sorted(phases)) or 'none-observed')+'\n')
    raise AssertionError('Expected synthetic identity was not visible')

def launch_fresh_login():
    adb('shell','am','force-stop',APP)
    response=adb('shell','am','start','-n',APP+'/.MainActivity')
    if ('cmp='+APP+'/.MainActivity').encode() not in response or re.search(rb'(^Error|^Exception|Permission Denial)',response,re.M):
        raise AssertionError('Synthetic relaunch request was rejected')
    visible({'Password recovery','পাসওয়ার্ড পুনরুদ্ধার'},'Cold-launch login')
def display_defaults():
    size=adb('shell','wm','size')
    density=adb('shell','wm','density')
    if b'Override' in size or b'Override' in density or not re.search(rb'^Physical size: [0-9]+x[0-9]+',size,re.M) or not re.search(rb'^Physical density: [0-9]+',density,re.M):
        raise AssertionError('Expected unmodified synthetic emulator display')
    return size,density
def capture_login_viewport(name, size, density, label_name):
    bottom_inset=(24*density+159)//160
    minimum_action=(44*density+159)//160
    width,height=size
    def fits(node):
        area=rect(node)
        if area is None: return False
        l,t,r,b=area
        return 0<l<r<width and 0<t<b<=height-bottom_inset
    def empty_login(tree):
        entries=[node for node in tree.iter('node') if node.get('package')==APP]
        form=[node for node in entries if node.get('class')=='android.widget.EditText']
        hints={'','User ID','ইউজার আইডি','Password','পাসওয়ার্ড'}
        return (len(form)==2 and all(node.get('text','') in hints for node in form)
            and any(rect(node) is not None and any(v in {'Password recovery','পাসওয়ার্ড পুনরুদ্ধার'}
                    for v in label(node)) for node in entries))
    await_tree(empty_login,seconds=35)
    def ready(tree):
        action,_=find_login_action(tree,{'Log in','লগ ইন'})
        field_names=({'User ID','ইউজার আইডি'},{'Password','পাসওয়ার্ড'})
        entries=[node for node in tree.iter('node') if node.get('package')==APP]
        return (action is not None and fits(action) and rect(action)[3]-rect(action)[1]>=minimum_action
            and all(any(node.get('class')=='android.widget.EditText' and fits(node)
                        and any(v in names for v in label(node)) for node in entries)
                    for names in field_names)
            and any(fits(node) and any(v in {'Password recovery','পাসওয়ার্ড পুনরুদ্ধার'} for v in label(node))
                    for node in entries))
    try:
        tree=await_tree(lambda t: empty_login(t) and ready(t),seconds=35)
    except AssertionError:
        (out/'ui-smoke.txt').open('a').write(f'{label_name} login viewport bounds not proven\n')
        return False
    screenshot(name,dimensions=size)
    (out/'ui-smoke.txt').open('a').write(f'{label_name} empty signed-out full frame captured after fresh viewport verification\n')
    action,_=find_login_action(tree,{'Log in','লগ ইন'})
    footer=next((node for node in tree.iter('node') if node.get('package')==APP and any(
        v in {'One secure login for staff and customers','স্টাফ ও গ্রাহকের জন্য একটি নিরাপদ লগইন'} for v in label(node))),None)
    action_box=','.join(map(str,rect(action)))
    footer_box=','.join(map(str,rect(footer))) if footer is not None and fits(footer) else 'outside-initial-viewport'
    (out/'ui-smoke.txt').open('a').write(f'{label_name} unscrolled essential login controls fit; action={action_box}; footer={footer_box}\n')
    return True
def compact_login_preview():
    if adb('emu','avd','name').splitlines()[0].strip()!=b'jupiter-qa':
        raise AssertionError('Refusing compact display override outside QA AVD')
    original=display_defaults()
    try:
        adb('shell','am','force-stop',APP)
        # 2x raw raster at the same 360x640dp, never post-resize a 1x PNG.
        width,height,density=720,1280,320
        adb('shell','wm','size',f'{width}x{height}')
        adb('shell','wm','density',str(density))
        sizes=adb('shell','wm','size').splitlines()
        densities=adb('shell','wm','density').splitlines()
        if f'Override size: {width}x{height}'.encode() not in sizes or f'Override density: {density}'.encode() not in densities:
            raise AssertionError('QA compact display override verification failed')
        launch_fresh_login()
        compact_pass=capture_login_viewport('01b-login-360x640dp-2x',(width,height),density,'Compact')
    finally:
        # Nested finally ensures both independent resets are attempted on failure.
        try: adb('shell','am','force-stop',APP)
        finally:
            try: adb('shell','wm','density','reset')
            finally: adb('shell','wm','size','reset')
        if display_defaults()!=original:
            raise AssertionError('QA display restoration verification failed')
    launch_fresh_login()
    return compact_pass
visible({'Password recovery','পাসওয়ার্ড পুনরুদ্ধার'},'Cold-launch login')
physical_size,physical_density=display_defaults()
m=re.search(rb'^Physical size: ([0-9]+)x([0-9]+)',physical_size,re.M)
normal_size=tuple(map(int,m.groups()))
normal_density=int(re.search(rb'^Physical density: ([0-9]+)',physical_density,re.M).group(1))
normal_pass=capture_login_viewport('01-login-empty',normal_size,normal_density,'Normal')
compact_pass=compact_login_preview()
if not (normal_pass and compact_pass):
    raise AssertionError('Native login preview captured; initial viewport bounds were not fully verified')
login('qa-staff@example.invalid')
await_identity({'Synthetic Staff'},'Synthetic staff identity')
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
await_identity({'Synthetic Client'},'Synthetic customer portal')
visible({'View your invoices','আপনার বিল দেখুন'},'Customer-only bills control',action=True)
screenshot('04-customer-portal')
