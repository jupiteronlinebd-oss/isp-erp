"""Overlay only a disposable exact-source candidate copy. Never run against release tree."""
import argparse
import re
from pathlib import Path
import sys

p=argparse.ArgumentParser()
p.add_argument('disposable_copy', type=Path)
p.add_argument('--confirm-disposable-copy',action='store_true',required=True)
a=p.parse_args()
base=a.disposable_copy.resolve()
if (base/'.git').exists():
    sys.exit('Refusing to edit a Git checkout; use a disposable export')
target=base/'apps/mobile/src/lib/api.ts'
if target.resolve()!=target:
    sys.exit('Refusing symlinked API file')
old=target.read_text()
pat=r"^export const ERP_ORIGIN = [^\n]+$"
new,count=re.subn(pat,"export const ERP_ORIGIN = 'https://localhost:8443'; // SYNTHETIC-QA-NOT-FOR-RELEASE",old,flags=re.M)
if count!=1 or new==old or 'erp.jupiterbd.net' in new or 'EXPO_PUBLIC_ERP_ORIGIN' in new:
    sys.exit('Origin contract changed; refusing to create QA overlay')
target.write_text(new)
print('QA-only origin pinned. Do not sign or publish this overlay.')
