// Bundle the actual shell and list routes with synthetic loader/network boundaries.
// This is a test-only application: server functions fail if invoked; no credentials.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');

function buildPreview(outputDirectory = path.join(repo, 'artifacts/client-roster')) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const modules = new Map(), styles = [];
  const serverOnly = /(?:\.server\.(?:ts|tsx)$|\/lib\/(?:db|sms|email|ui-contract|software-subscription)\.(?:ts|tsx)$)/;
  function resolveFile(specifier, parent) {
    const base = path.resolve(path.dirname(parent), specifier);
    for (const suffix of ['', '.tsx', '.ts', '.json', '/index.ts', '/index.tsx']) {
      if (fs.existsSync(base + suffix) && fs.statSync(base + suffix).isFile()) return base + suffix;
    }
    throw new Error('Missing fixture source dependency: ' + specifier + ' from ' + path.relative(repo, parent));
  }
  function gather(file) {
    const id = path.relative(repo, file).split(path.sep).join('/');
    if (modules.has(id)) return id;
    if (serverOnly.test(file.split(path.sep).join('/'))) { modules.set(id, 'module.exports=serverBoundary;'); return id; }
    if (file.endsWith('.css')) { styles.push({ id, css: fs.readFileSync(file, 'utf8') }); modules.set(id, 'module.exports={};'); return id; }
    if (file.endsWith('.json')) { modules.set(id, 'module.exports=' + fs.readFileSync(file, 'utf8') + ';'); return id; }
    modules.set(id, '');
    const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      reportDiagnostics: true,
    });
    if (compiled.diagnostics?.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(compiled.diagnostics, {
      getCanonicalFileName: value => value, getCurrentDirectory: () => repo, getNewLine: () => '\n',
    }));
    const code = compiled.outputText.replace(/require\("([^"\n]+)"\)/g, (_all, specifier) => {
      const target = specifier.startsWith('.') ? gather(resolveFile(specifier, file)) : specifier;
      return `__r(${JSON.stringify(target)})`;
    });
    modules.set(id, code); return id;
  }
  const rootId = gather(path.join(repo, 'app/root.tsx'));
  const customerId = gather(path.join(repo, 'app/routes/customers._index.tsx'));
  const billingId = gather(path.join(repo, 'app/routes/billing-list.tsx'));
  const monitoringId = gather(path.join(repo, 'app/routes/network-online-clients.tsx'));
  const logo = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(repo, 'public/jupiter-logo.svg')).toString('base64');
  const entry = `import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as baseJsx from 'react/jsx-runtime';
const remap=(type,props)=>type==='img'&&props?.src?.startsWith('/jupiter-logo.svg')?{...props,src:${JSON.stringify(logo)}}:props;
const jsxRuntime={...baseJsx,jsx:(type,props,key)=>baseJsx.jsx(type,remap(type,props),key),jsxs:(type,props,key)=>baseJsx.jsxs(type,remap(type,props),key)};
const styleText=${JSON.stringify(styles.map(item => item.css).join('\n'))};
const serverBoundary=new Proxy({},{get:(_target,key)=>key==='__esModule'?false:()=>{throw Error('Server boundary invoked in visual fixture: '+String(key))}});
const modules={${[...modules].map(([id, code]) => JSON.stringify(id) + ':(module,exports)=>{' + code + '}').join(',\n')}};
const cache={};
function __r(id){if(id==='react')return React;if(id==='react-dom')return ReactDOM;if(id==='react-dom/client')return ReactDOMClient;if(id==='react/jsx-runtime')return jsxRuntime;if(id==='react-router')return Router;if(cache[id])return cache[id].exports;const module=cache[id]={exports:{}};if(!modules[id])throw Error('Unmapped fixture module '+id);modules[id](module,module.exports);return module.exports;}
${fs.readFileSync(path.join(__dirname, 'fixtures/client-roster-preview.js'), 'utf8')}
const Root=__r(${JSON.stringify(rootId)});
const Route=__r(page==='billing'?${JSON.stringify(billingId)}:page==='monitoring'?${JSON.stringify(monitoringId)}:${JSON.stringify(customerId)}).default;
ReactDOMClient.createRoot(document).render(React.createElement(Root.Layout,null,React.createElement(DataContext.Provider,{value:rootData},React.createElement(Root.default))));
`;
  const entryPath = path.join(outputDirectory, 'entry.jsx');
  fs.writeFileSync(entryPath, entry);
  esbuild.buildSync({ entryPoints: [entryPath], bundle: true, outfile: path.join(outputDirectory, 'app.js'), platform: 'browser', format: 'iife',
    target: 'chrome120', nodePaths: [path.join(repo, 'node_modules')], define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'error' });
  fs.writeFileSync(path.join(outputDirectory, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script src="./app.js"></script></body></html>');
  const inlineScript = fs.readFileSync(path.join(outputDirectory, 'app.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
  for (const page of ['customers', 'billing', 'monitoring']) fs.writeFileSync(path.join(outputDirectory, `jupiter-${page}-preview.html`),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JupiterBD ${page} — actual UI, fixture data</title></head><body><script>window.__previewPage=${JSON.stringify(page)};\n${inlineScript}</script></body></html>`);
  return { directory: outputDirectory, modules: modules.size, styles: styles.map(item => item.id) };
}
module.exports = { buildPreview };
if (require.main === module) console.log(JSON.stringify(buildPreview(process.argv[2] ? path.resolve(process.argv[2]) : undefined)));
