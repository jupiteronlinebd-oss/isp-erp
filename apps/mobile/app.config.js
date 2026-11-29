const fs=require('node:fs');
const path=require('node:path');
module.exports=({config})=>{
  if(process.env.EXPO_USE_TENANT_BRAND!=='true')return config;
  const base=path.resolve(__dirname,'.tenant-brand');
  const p=JSON.parse(fs.readFileSync(path.join(base,'current.json'),'utf8'));
  if(p.origin!==process.env.EXPO_PUBLIC_ERP_ORIGIN?.replace(/\/$/,''))throw Error('Prepared branding does not match the ERP origin');
  function asset(name){
    if(!name)return undefined;
    if(!/^release-[a-z0-9]+\/(logo|splash)\.png$/i.test(name))throw Error('Invalid packaged image');
    return './.tenant-brand/'+name;
  }
  const icon=asset(p.logo),splash=asset(p.splash);
  const neutralText=value=>typeof value==='string'?value.replace(/JupiterBD ERP/g,p.name):value;
  const plugins=config.plugins.map(plugin=>{
    if(!Array.isArray(plugin))return plugin;
    const [id,options]=plugin;
    if(id==='expo-splash-screen')return [id,{...options,...(p.primary&&{backgroundColor:p.primary}),...(splash&&{image:splash})}];
    return [id,Object.fromEntries(Object.entries(options).map(([key,value])=>[key,neutralText(value)]))];
  });
  return {...config,name:p.name,version:p.version,plugins,...(icon&&{icon}),ios:{...config.ios,...(icon&&{icon}),infoPlist:Object.fromEntries(Object.entries(config.ios.infoPlist).map(([key,value])=>[key,neutralText(value)]))},android:{...config.android,...(icon&&{adaptiveIcon:{foregroundImage:icon,backgroundColor:p.primary||'#ffffff'}})},web:{...config.web,name:p.name,shortName:p.name,...(p.primary&&{themeColor:p.primary}),...(icon&&{favicon:icon})}};
};
