// Emit only synthetic, disposable RouterOS configurations for native QA.
const {readFileSync,writeFileSync}=require('node:fs'),{join}=require('node:path'),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {buildTunnelScript}=require('../../app/lib/mikrotik-tunnel.ts');
(async()=>{
  const f=JSON.parse(readFileSync(process.argv[2],'utf8')),directory=process.argv[3];
  if(f.endpoint!=='vpn.fixture.invalid'||!f.identity||f.pool.cidr!=='10.77.20.0/24')throw Error('Only isolated fixture input is accepted');
  const pair=await crypto.subtle.generateKey({name:'X25519'},true,['deriveBits']),jwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
  const b64=v=>v.replace(/-/g,'+').replace(/_/g,'/')+'=';
  writeFileSync(join(directory,'wg-public.txt'),b64(jwk.x),{mode:0o600});
  const keys={privateKey:b64(jwk.d),publicKey:b64(jwk.x)};
  for(const [offset,protocol] of ['wireguard','l2tp','sstp','openvpn'].entries()){
    const config={protocol,endpoint:f.endpoint,port:{wireguard:51820,l2tp:1701,sstp:443,openvpn:1194}[protocol],interfaceName:'fixture-'+protocol,
      managementCidrs:[f.pool.cidr],serverPublicKey:protocol==='wireguard'?f.serverPublicKey:'',clientCertificate:protocol==='openvpn'?'fixture-client':'',keepalive:25,...(protocol==='openvpn'?{openvpnCompatibility:'routeros7'}:{})};
    const input={routerId:offset+1,profileId:'12345678-1234-1234-1234-123456789ab'+offset,pool:f.pool,address:'10.77.20.'+(offset+2),config,
      secrets:protocol==='wireguard'?keys:{username:'fixture-'+protocol,password:f.password,ipsecSecret:f.ipsecSecret},identity:f.identity};
    writeFileSync(join(directory,protocol+'.rsc'),buildTunnelScript(input),{mode:0o600});
    if(protocol==='wireguard')writeFileSync(join(directory,'foreign.rsc'),buildTunnelScript({...input,identity:{kind:'system-id',value:'FOREIGN-FIXTURE-IDENTITY'}}),{mode:0o600});
    if(protocol==='wireguard')writeFileSync(join(directory,'bootstrap-wireguard.rsc'),buildTunnelScript({...input,identity:null,routerOsVersion:null}),{mode:0o600});
    if(protocol==='openvpn'){
      const bootstrap={...input,identity:null,routerOsVersion:null,config:{...config,clientCertificate:''}};
      writeFileSync(join(directory,'bootstrap-openvpn.rsc'),buildTunnelScript(bootstrap),{mode:0o600});
      writeFileSync(join(directory,'bootstrap-wrong-version.rsc'),buildTunnelScript({...bootstrap,config:{...bootstrap.config,openvpnCompatibility:'routeros6'}}),{mode:0o600});
    }
  }
})().catch(()=>{console.error('Tunnel native fixture generation failed');process.exitCode=1});
