// Render actual component output with synthetic read-only fixtures. No token is
// created, embedded or fetched; the result has no executable page JavaScript.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {harness,response,routers,workspaceProps,snapshot,keys,clients,root}=require("./fixtures/phase1-api-ui.cjs");
(async()=>{
 const api=harness("keys",{routers},()=>response({success:true,keys:structuredClone(keys)}));await api.settle();
 const policy=harness("policy",{snapshot:snapshot(),save:async()=>{}},()=>{throw Error("Preview cannot request a mutation");});
 const workspace=harness("workspace",workspaceProps,request=>{assert.notEqual(request.options.method,"POST");return response(snapshot());});await clients(workspace);
 const apiHtml=api.html(),policyHtml=policy.html(),workspaceHtml=workspace.html();
 const panels=`<section class="preview-panel mk-workspace"><h2>System API key permissions</h2><div class="mk-w-modal">${apiHtml}</div></section>`+
  `<section class="preview-panel mk-workspace"><h2>Connection policy · IP binding off by default</h2><div class="mk-w-modal">${policyHtml}</div></section>`+
  `<section class="preview-panel preview-wide">${workspaceHtml}</section>`;
 const css=fs.readFileSync(path.join(root,"app/components/mikrotik-workspace.css"),"utf8");
 const html=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'"><title>Phase 1 API controls · local preview</title><style>
 *{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#e9eef4;color:#203348}body>header{padding:24px 28px;background:#14293f;color:#fff}h1{font-size:24px;margin:0}body>header p{margin:8px 0 0;max-width:1000px}
 .preview-theme{padding:24px;--erp-text:#203348;--erp-muted:#536779;--erp-card:#fff;--erp-border:#c9d7e2;--erp-surface-alt:#eff4f7;--erp-primary:#076da6;color:var(--erp-text);background:#f3f6fa}
 .preview-theme[data-theme=dark]{color-scheme:dark;--erp-text:#e4edf6;--erp-muted:#a7bacd;--erp-card:#172a3d;--erp-border:#40566d;--erp-surface-alt:#22394e;--erp-primary:#1b6f9e;background:#0c1c2c}
 .preview-theme>h2{margin:0 0 16px}.preview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;align-items:start}.preview-panel{min-width:0}.preview-panel>h2{font-size:18px;margin:0 0 10px}.preview-wide{grid-column:1/-1}.preview-panel .mk-w-modal{width:100%;max-height:none;overflow:visible;margin:0}.preview-panel input[type=password]{width:100%}.preview-theme label:has(input[type=checkbox]){display:flex;align-items:center;gap:7px}.preview-theme code{overflow-wrap:anywhere}.preview-theme p{font-size:14px}.preview-theme button{cursor:default!important}.preview-theme fieldset>label{margin-block:8px}
 ${css}
 @media(max-width:1000px){.preview-grid{grid-template-columns:1fr}.preview-theme{padding:16px}}
 </style><body><header><h1>Phase 1 API controls · local preview</h1><p>Actual React component output with synthetic router/customer fixtures. No production data, API key, installer token, network request, or executable page script is included. The existing layout is preserved.</p></header>
 ${["normal","dark"].map(theme=>`<section class="preview-theme" data-theme="${theme}" aria-label="${theme} theme"><h2>${theme==="normal"?"Normal":"Dark"} appearance</h2><div class="preview-grid">${panels}</div></section>`).join("")}</body></html>`;
 assert(!/joshook_[0-9a-f]{64}/.test(html));assert(!html.includes("mas1.fixture.signature"));assert(!/<script\b/i.test(html));
 assert(html.includes('name="ip_binding_enabled"')&&html.includes('name="system_api_key_name"')&&html.includes('name="mikrotik-kick-11"'));
 const output=path.join(root,"docs/phase1-api-preview.html");fs.writeFileSync(output,html);for(const h of [api,policy,workspace])h.unmount();
 console.log("PASS actual React SSR preview: Normal/Dark semantic snapshots, theme variables, named controls, no script/key/session proof: "+output);
})().catch(error=>{console.error(error);process.exitCode=1;});
