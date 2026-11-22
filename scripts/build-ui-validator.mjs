import {readFileSync,writeFileSync} from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
const schema=JSON.parse(readFileSync(new URL("../docs/white-label/settings.schema.json",import.meta.url),"utf8"));
const ajv=new Ajv2020({strict:false,code:{source:true,esm:true}});
const source=standalone(ajv,ajv.compile(schema)).replace(/const (\w+) = require\("([^"]+)"\)\.default;/g,(_,name,path)=>'import '+name+'Module from "'+path+'.js"; const '+name+'='+name+'Module.default || '+name+'Module;');
writeFileSync(new URL("../app/lib/ui-schema.generated.js",import.meta.url),source);

