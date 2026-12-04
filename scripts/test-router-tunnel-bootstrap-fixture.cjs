// Generator-fixture smoke only: no QEMU, router, native handshake or live host.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {trust,rotatedTrust}=require('./fixtures/router-tunnel-public-trust.cjs');
const root=path.resolve(__dirname,'..'),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'jos-bootstrap-generator-'));
try{
 for(const major of [6,7]){
  const directory=path.join(temporary,String(major));fs.mkdirSync(directory,{mode:0o700});
  const fixture={endpoint:'vpn.fixture.invalid',origin:'https://erp.fixture.invalid',pool:{cidr:'10.77.20.0/24',gateway:'10.77.20.1'},serverPublicKey:'A'.repeat(43)+'=',
   clientMajor:major,password:'synthetic-password',ipsecSecret:'synthetic-ipsec-secret',identity:{kind:'system-id',value:'SYNTHETIC-HARDWARE',version:major===6?'6.49.18':'7.24.5'},installerTrust:trust,serverTrust:rotatedTrust};
  const input=path.join(directory,'input.json');fs.writeFileSync(input,JSON.stringify(fixture),{mode:0o600});
  execFileSync(process.execPath,[path.join(root,'scripts/fixtures/mikrotik-tunnel-chr.cjs'),input,directory],{cwd:root,stdio:'pipe'});
  const tickets=JSON.parse(fs.readFileSync(path.join(directory,'tickets.json'),'utf8'));
  assert.equal(tickets.length,6);assert.equal(new Set(tickets.map(item=>item.token)).size,6);
  for(const file of fs.readdirSync(directory).filter(name=>name.endsWith('-command.rsc'))){
   const line=fs.readFileSync(path.join(directory,file),'utf8').trim();assert(!line.includes('\n'));assert(line.length<=24576);
   assert(line.indexOf('/certificate import')<line.indexOf('/tool fetch'));assert(line.includes(trust.certificates[0].sha256));
   assert.match(line,/check-certificate=yes http-max-redirect-count=0/);
   const token=line.match(/Authorization: Bearer ([a-f0-9]{64})/)[1],ticket=tickets.find(item=>item.token===token);assert(ticket);
   assert(line.includes(fixture.origin+ticket.path));assert(fs.existsSync(path.join(directory,ticket.body)));
   // The native harness transfers an already approved copied command through
   // the serial channel in quoted chunks, never an initial untrusted CA fetch.
   for(let offset=0;offset<line.length;offset+=48){
    const chunk=line.slice(offset,offset+48).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\$/g,'\\$');
    const statement='/file set [find where name="qa-command.txt"] contents=([/file get [find where name="qa-command.txt"] contents] . "'+chunk+'")';
    assert(Buffer.byteLength(statement)<=240,'Fixture staging respects the existing UART ceiling');
   }
  }
  const legacy=fs.readFileSync(path.join(directory,'bootstrap-openvpn-legacy.rsc'),'utf8');
  assert.match(legacy,/ovpnAuth "sha1"/);assert(!legacy.includes('$major != 6'));assert(legacy.includes(rotatedTrust.certificates[0].sha256));
  const modern=fs.readFileSync(path.join(directory,'bootstrap-modern-only.rsc'),'utf8');assert.match(modern,/\$major != 7/);assert.match(modern,/ovpnAuth "sha256"/);
 }
 console.log('PASS native acceptance fixture generation for v6/v7: exact one-line trust commands, isolated scoped HTTPS tickets, bounded serial staging, separate ERP/VPN CAs, explicit SHA1/modern SHA256 programs. No RouterOS execution occurred.');
}finally{fs.rmSync(temporary,{recursive:true,force:true});}
