const fs=require("node:fs"),ts=require("typescript"),vm=require("node:vm");
// Isolated SSR tests use the same search controls as the application.
const source=fs.readFileSync("app/components/UnifiedSearchBar.tsx","utf8");
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
vm.runInNewContext(compiled,{exports:module.exports,require(name){
  if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({t:label=>label})};
  if(name==="react"||name==="react/jsx-runtime")return require(name);
  throw new Error("Unexpected search dependency: "+name);
}});
