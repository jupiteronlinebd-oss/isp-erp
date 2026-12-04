// Emit only synthetic, disposable RouterOS configurations for native QA.
const {readFileSync,writeFileSync}=require('node:fs'),{join}=require('node:path'),ts=require('typescript');
require.extensions['.ts']=(m,file)=>m._compile(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);
const {buildTunnelScript,tunnelInstallerLine}=require('../../app/lib/mikrotik-tunnel.ts');
(async()=>{
  const f=JSON.parse(readFileSync(process.argv[2],'utf8')),directory=process.argv[3];
  if(f.endpoint!=='vpn.fixture.invalid'||f.origin!=='https://erp.fixture.invalid'||!f.identity||f.pool.cidr!=='10.77.20.0/24'||![6,7].includes(f.clientMajor))throw Error('Only isolated fixture input is accepted');
  const pair=await crypto.subtle.generateKey({name:'X25519'},true,['deriveBits']),jwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
  const b64=v=>v.replace(/-/g,'+').replace(/_/g,'/')+'=';
  writeFileSync(join(directory,'wg-public.txt'),b64(jwk.x),{mode:0o600});
  const keys={privateKey:b64(jwk.d),publicKey:b64(jwk.x)};
  const tickets=[];
  function command(name,input,body,identity=input.identity,compatibility=input.config.protocol==='openvpn'?(input.config.openvpnCompatibility==='routeros6'?6:7):null){
    const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
    const line=tunnelInstallerLine(f.origin,input.routerId,token,input.profileId,{trust:f.installerTrust,identity,protocol:input.config.protocol,compatibility});
    writeFileSync(join(directory,name),line+'\n',{mode:0o600});
    tickets.push({path:'/api/mikrotik/tunnel-install/'+input.routerId,token,body});
  }
  for(const [offset,protocol] of ['wireguard','l2tp','sstp','openvpn'].entries()){
    const config={protocol,endpoint:f.endpoint,port:{wireguard:51820,l2tp:1701,sstp:443,openvpn:1194}[protocol],interfaceName:'fixture-'+protocol,
      managementCidrs:[f.pool.cidr],serverPublicKey:protocol==='wireguard'?f.serverPublicKey:'',clientCertificate:protocol==='openvpn'?'fixture-client':'',keepalive:25,...(protocol==='openvpn'?{openvpnCompatibility:f.clientMajor===6?'routeros6':'routeros7'}:{})};
    const input={routerId:offset+1,profileId:'12345678-1234-1234-1234-123456789ab'+offset,pool:f.pool,address:'10.77.20.'+(offset+2),config,
      secrets:protocol==='wireguard'?keys:{username:'fixture-'+protocol,password:f.password,ipsecSecret:f.ipsecSecret},identity:f.identity,serverTrust:f.serverTrust};
    // Preserve the unsupported-version fixture without pretending WG works on v6.
    const known=protocol==='wireguard'&&f.clientMajor===6?{...input,routerOsVersion:null}:input;
    writeFileSync(join(directory,protocol+'.rsc'),buildTunnelScript(known),{mode:0o600});
    if(protocol==='sstp'){
      const foreign={...input,identity:{kind:'system-id',value:'FOREIGN-FIXTURE-IDENTITY'}};
      writeFileSync(join(directory,'foreign.rsc'),buildTunnelScript(foreign),{mode:0o600});
      command('foreign-command.rsc',foreign,'sstp.rsc');
      const bootstrap={...input,identity:null,routerOsVersion:null};
      writeFileSync(join(directory,'bootstrap-sstp.rsc'),buildTunnelScript(bootstrap),{mode:0o600});
      command('bootstrap-sstp-command.rsc',bootstrap,'bootstrap-sstp.rsc');
    }
    if(protocol==='wireguard'){
      const bootstrap={...input,identity:null,routerOsVersion:null};
      writeFileSync(join(directory,'bootstrap-wireguard.rsc'),buildTunnelScript(bootstrap),{mode:0o600});
      command('bootstrap-wireguard-command.rsc',bootstrap,'bootstrap-wireguard.rsc');
    }
    if(protocol==='openvpn'){
      const bootstrap={...input,identity:null,routerOsVersion:null,config:{...config,clientCertificate:''}};
      writeFileSync(join(directory,'bootstrap-openvpn.rsc'),buildTunnelScript(bootstrap),{mode:0o600});
      command('bootstrap-openvpn-command.rsc',bootstrap,'bootstrap-openvpn.rsc');
      const legacy={...bootstrap,config:{...bootstrap.config,openvpnCompatibility:'routeros6'}};
      writeFileSync(join(directory,'bootstrap-openvpn-legacy.rsc'),buildTunnelScript(legacy),{mode:0o600});
      command('bootstrap-openvpn-legacy-command.rsc',legacy,'bootstrap-openvpn-legacy.rsc');
      const modern={...bootstrap,config:{...bootstrap.config,openvpnCompatibility:'routeros7'}};
      writeFileSync(join(directory,'bootstrap-modern-only.rsc'),buildTunnelScript(modern),{mode:0o600});
      command('bootstrap-modern-only-command.rsc',modern,'bootstrap-modern-only.rsc');
    }
  }
  writeFileSync(join(directory,'tickets.json'),JSON.stringify(tickets),{mode:0o600});
})().catch(()=>{console.error('Tunnel native fixture generation failed');process.exitCode=1});
