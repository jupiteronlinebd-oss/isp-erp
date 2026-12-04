/** Shipped source only: no credentials, filesystem lookup or remote code URL.
 * The enrollment command pins both the executable and the complete source
 * bundle to the exact bytes included in this ERP build. */
const shipped=import.meta.glob("../../tools/router-tunnel-host/*.py",{query:"?raw",import:"default",eager:true}) as Record<string,string>;
// Keep this exact list in sync with onboard.py FILES. Merely adding a helper
// beside these programs must not silently change the privileged bundle.
const sourceNames=["control.py","dependencies.py","enrollment.py","firewall.py","gateway.py","ingress.py","installer.py","native.py","onboard.py","preflight.py","rest.py"] as const;
const encoder=new TextEncoder();
const sha=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value))),x=>x.toString(16).padStart(2,"0")).join("");
let artifacts:Promise<{bootstrap:string;bootstrapSha256:string;bundle:string;bundleSha256:string}>|undefined;
export function vpnNodeSourceArtifacts(){
  return artifacts??=(async()=>{
    const files=await Promise.all(sourceNames.map(async name=>{
      const content=shipped["../../tools/router-tunnel-host/"+name];
      if(typeof content!=="string"||!content)throw Error("VPN host onboarding source is unavailable.");
      return {path:name,sha256:await sha(content),content};
    }));
    const bootstrap=files.find(file=>file.path==="onboard.py")?.content;
    if(!bootstrap)throw Error("VPN host onboarding source is unavailable.");
    const bundle=JSON.stringify({schemaVersion:1,files})+"\n";
    return {bootstrap,bootstrapSha256:await sha(bootstrap),bundle,bundleSha256:await sha(bundle)};
  })();
}
const quote=(value:string)=>"'"+value.replace(/'/g,"'\"'\"'")+"'";
export async function vpnNodeEnrollmentCommand(origin:string,id:string,revision:number){
  const url=new URL(origin);
  if(url.protocol!=="https:"||url.origin!==origin||url.username||url.password||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)||!Number.isSafeInteger(revision)||revision<1)throw Error("Invalid enrollment command scope.");
  const source=await vpnNodeSourceArtifacts();
  const bootstrapUrl=origin+"/downloads/vpn-node-bootstrap.py?sha256="+source.bootstrapSha256;
  const bundleUrl=origin+"/downloads/vpn-node-bundle.json?sha256="+source.bundleSha256;
  return ["(","  set +x","  set -Eeuo pipefail","  umask 077","  vpn_node_bootstrap=$(mktemp /tmp/erp-vpn-node.XXXXXXXX)",
    "  trap 'rm -f -- \"$vpn_node_bootstrap\"' EXIT",
    "  curl --proto '=https' --tlsv1.2 --fail --silent --show-error --max-time 60 "+quote(bootstrapUrl)+" -o \"$vpn_node_bootstrap\"",
    "  sudo -v",
    "  vpn_node_root_source=$(sudo /usr/bin/python3 -I -B - \"$vpn_node_bootstrap\" "+quote(source.bootstrapSha256)+" <<'ERP_VPN_SOURCE'",
    "import hashlib, os, pathlib, stat, sys, tempfile",
    "fd=os.open(sys.argv[1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)",
    "try:",
    "    if not stat.S_ISREG(os.fstat(fd).st_mode): raise SystemExit('Regular source file required')",
    "    with os.fdopen(fd,'rb',closefd=False) as stream: source=stream.read(1048577)",
    "finally: os.close(fd)",
    "if len(source)>1048576 or hashlib.sha256(source).hexdigest()!=sys.argv[2]: raise SystemExit('Source checksum mismatch')",
    "directory=pathlib.Path(tempfile.mkdtemp(prefix='erp-vpn-bootstrap.',dir='/var/tmp'))",
    "os.chmod(directory,0o700)",
    "path=directory/'onboard.py'",
    "fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)",
    "with os.fdopen(fd,'wb') as stream: stream.write(source); stream.flush(); os.fsync(stream.fileno())",
    "print(path)","ERP_VPN_SOURCE","  )",
    "  IFS= read -r -s -p 'Paste the one-time ERP enrollment token: ' vpn_node_grant </dev/tty",
    "  printf '\\n' >&2",
    "  printf '%s\\n' \"$vpn_node_grant\" | sudo /usr/bin/python3 -I -B \"$vpn_node_root_source\" prepare \\",
    "    --erp-origin "+quote(origin)+" --node-id "+quote(id)+" --revision "+revision+" \\",
    "    --bundle-url "+quote(bundleUrl)+" --bundle-sha256 "+quote(source.bundleSha256)+" \\",
    "    --grant-stdin",
    "  unset vpn_node_grant",
    ")"].join("\n");
}
export async function serveVpnNodeSource(request:Request,kind:"bootstrap"|"bundle"){
  if(!["GET","HEAD"].includes(request.method))return new Response(null,{status:405,headers:{Allow:"GET, HEAD"}});
  const url=new URL(request.url),source=await vpnNodeSourceArtifacts();
  const value=kind==="bootstrap"?source.bootstrap:source.bundle,hash=kind==="bootstrap"?source.bootstrapSha256:source.bundleSha256;
  if(url.searchParams.get("sha256")!==hash||[...url.searchParams].length!==1)
    return Response.json({ok:false,error:"This source checksum is not present in the current ERP release. Generate a new enrollment command."},{status:409,headers:{"Cache-Control":"no-store"}});
  return new Response(request.method==="HEAD"?null:value,{headers:{"Content-Type":kind==="bootstrap"?"text/x-python; charset=utf-8":"application/json; charset=utf-8",
    "Cache-Control":"public, max-age=31536000, immutable","X-Content-Type-Options":"nosniff","Content-Disposition":"attachment; filename=\""+(kind==="bootstrap"?"vpn-node-bootstrap.py":"vpn-node-bundle.json")+"\"","X-Content-SHA256":hash}});
}
