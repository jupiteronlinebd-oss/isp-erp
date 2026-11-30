import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";

const source=readFileSync("app/lib/kyc-ocr.client.ts","utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {detectKycDocumentType,parseKycText,readNidSubtype,readNidBackAddress,parseRegistrationPhoto}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));

assert.equal(detectKycDocumentType("Smart National ID"),"nid_smart");
assert.equal(detectKycDocumentType("Birth Registration Number"),"birth_certificate");
assert.equal(detectKycDocumentType("Passport No: A12345678"),"passport");
assert.equal(detectKycDocumentType("unreadable text"),null);
const smartSample="Government of the People's Republic of Bangladesh\nNational ID Card\nনাম\nনমুনা গ্রাহক\nName\nSAMPLE PERSON\nপিতা\nনমুনা পিতা\nমাতা\nনমুনা মাতা\nDate of Birth 21 Jan 1985\nNID No. 123 456 7890\nI<BGD1234567890<43<<<<<<<<<<<<<<<";
assert.equal(detectKycDocumentType(smartSample),"nid_smart","Printed Smart-card MRZ must outrank generic National ID title");
assert.equal(readNidSubtype("National ID Card\nNID No. 123 456 7890"),null,"Generic NID text is not enough to call it Old");
assert.equal(readNidSubtype("Random BGD barcode 1234567890"),null);
assert.deepEqual(parseKycText(smartSample,"nid_smart"),{name:"SAMPLE PERSON",name_bn:"নমুনা গ্রাহক",father_name:"নমুনা পিতা",mother_name:"নমুনা মাতা",date_of_birth:"1985-01-21",nid_number:"1234567890"});
assert.equal(parseKycText("Name\nDate of Birth\n01/01/2000", "nid_smart").name,undefined);
assert.equal(parseKycText("Name\nSAMPLE PERSON\nName\nOTHER PERSON", "nid_smart").name,undefined);
for(const [english,expected] of [
 ["Name SAMPLE PERSON","SAMPLE PERSON"],
 ["Name – SAMPLE PERSON","SAMPLE PERSON"],
 ["Name—SAMPLE PERSON","SAMPLE PERSON"],
 ["নাম (ইংরেজি) SAMPLE PERSON","SAMPLE PERSON"],
 ["Name: SAMPLE PERSON\nName SAMPLE PERSON","SAMPLE PERSON"],
 ["Name: SAMPLE PERSON\nName – OTHER PERSON",undefined],
 ["Name\nSAMPLE PERSON\nName: OTHER PERSON",undefined],
 ["Name: 01/02/2000",undefined],
 ["Company Name – SAMPLE PERSON",undefined],
 ["SAMPLE PERSON",undefined]
]){
 const data=parseKycText("নাম: নমুনা গ্রাহক\n"+english+"\nDate of Birth: 01/02/2000","nid_old");
 assert.equal(data.name,expected,english);
 assert.equal(data.name_bn,"নমুনা গ্রাহক");
 assert.equal(data.date_of_birth,"2000-02-01");
}
const data=parseKycText("Name: JOHN DOE\nনাম (বাংলা): জন ডো\nDate of Birth: 01/02/2000\nFather's Name: TEST FATHER","nid_old");
assert.equal(data.name,"JOHN DOE");
assert.equal(data.name_bn,"জন ডো");
assert.equal(data.date_of_birth,"2000-02-01");
assert.equal(data.father_name,"TEST FATHER");
assert.equal(parseKycText("Date of Birth: 31/02/2000","nid_old").date_of_birth,undefined);
for(const lines of [
 ["নাম: জন ডো","Name: JOHN DOE"],
 ["Name: JOHN DOE","নাম (বাংলা): জন ডো"],
 ["নাম (ইংরেজি): JOHN DOE","বাংলা নাম: জন ডো"],
]){
 const names=parseKycText(lines.join("\n"),"nid_old");
 assert.equal(names.name,"JOHN DOE","English name must survive either document language order");
 assert.equal(names.name_bn,"জন ডো","Bangla name must stay separate from the English name");
}
for(const [label,value,expected] of [
 ["Date of Birth","01/02/2000","2000-02-01"],
 ["জন্ম তারিখ","০১/০২/২০০০","2000-02-01"],
 ["DOB","2000-02-01","2000-02-01"],
 ["DOB","29.02.2000","2000-02-29"],
 ["DOB","29/02/1900",undefined],
 ["DOB","31/04/2000",undefined],
 ["DOB","01/02/2999",undefined],
 ["DOB","01/02/2000 trailing text",undefined],
]){
 assert.equal(parseKycText(label+": "+value,"nid_old").date_of_birth,expected,value);
}
assert.equal(parseKycText("Name: 01/02/2000","nid_old").name,undefined,"A date is not a person name");
assert.equal(parseKycText("Address: 12/3 Main Road","nid_old").permanent_address,"12/3 Main Road","A numeric house address must remain valid");
assert.equal(parseKycText("Driving License No: 12/345678","driving_license").kyc_document_number,"12/345678","An ID containing a slash is not a DOB");


const laminated="পিতাঃ নমুনা পিতা\nমাতা: নমুনা মাতা\nGovernment of the People's Republic of Bangladesh\nNational ID Card / জাতীয় পরিচয় পত্র\nName: SAMPLE CUSTOMER\nWatermark Date of Birth: 14 Aug 1990\n• ID NO: 8031564279 ;";
assert.equal(detectKycDocumentType(laminated),"nid_old");
assert.equal(detectKycDocumentType(laminated.replace(/^.*National ID Card.*\n/m,"")),"nid_old");
assert.equal(detectKycDocumentType("Unrelated company\nID NO: 8031564279\nDate of Birth: 14 Aug 1990"),null);
assert.deepEqual(parseKycText(laminated,"nid_old"),{name:"SAMPLE CUSTOMER",date_of_birth:"1990-08-14",nid_number:"8031564279",father_name:"নমুনা পিতা",mother_name:"নমুনা মাতা"});
assert.equal(parseKycText("Date of Birth: 31 Feb 2000","nid_old").date_of_birth,undefined);
assert.equal(parseKycText("ID NO: 80315642790","nid_old").nid_number,undefined);
assert.equal(parseKycText("ID NO: 80315642S9","nid_old").nid_number,undefined);

const printedBack="Blood Group: O+\nঠিকানাঃ নমুনা রোড,\nডাকঘর: নমুনা - ১২০০\nপ্রদানের তারিখ: 2020";
assert.equal(readNidBackAddress(printedBack),"নমুনা রোড, ডাকঘর: নমুনা - 1200");
assert.equal(readNidBackAddress("Address: some unlabeled photo"),"");
assert.deepEqual(parseRegistrationPhoto("Customer Registration Form\nName: DEMO APPLICANT\nRegistration Form No: FORM-123"),{name:"DEMO APPLICANT",registration_form_no:"FORM-123"});
assert.deepEqual(parseRegistrationPhoto("Name: DEMO APPLICANT\nRegistration Form No: FORM-123"),{});
// Execute the actual component's handlers with isolated hook, canvas and OCR
// adapters. These fixtures do not send an image, read a client or require OCR assets.
const adapterKey="__JUPITER_KYC_COMPONENT_TEST__";
const dataUrl=code=>"data:text/javascript;base64,"+Buffer.from(code).toString("base64");
const parserUrl=dataUrl(js);
const reactUrl=dataUrl("export const useState=(...args)=>globalThis."+adapterKey+".instance.useState(...args);export const useEffect=(callback)=>globalThis."+adapterKey+".instance.effects.push(callback);export const useRef=(...args)=>globalThis."+adapterKey+".instance.useRef(...args);");
const jsxUrl=dataUrl("export const jsx=(type,props,key)=>({type,props:props||{},key});export const jsxs=jsx;");
const ocrUrl=dataUrl("export const PSM={SINGLE_BLOCK:'6',AUTO:'3'};export const createWorker=(...args)=>globalThis."+adapterKey+".createWorker(...args);");
const componentSource=readFileSync("app/components/CustomerKycOcr.tsx","utf8");
const compiled=ts.transpileModule(componentSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
assert.equal(compiled.diagnostics?.length||0,0,"KYC component must transpile");
const componentJs=compiled.outputText
 .replaceAll('"react/jsx-runtime"',JSON.stringify(jsxUrl))
 .replaceAll('"react"',JSON.stringify(reactUrl))
 .replaceAll('"../lib/use-ui-language"',JSON.stringify(dataUrl('export const useUiLanguage=()=>({language:"en",t:s=>s});')))
 .replaceAll('"./CustomerFieldIssues"',JSON.stringify(dataUrl('export const CustomerFieldMessage=()=>null;')))
 .replaceAll('"../lib/kyc-ocr.client"',JSON.stringify(parserUrl))
 .replaceAll('"tesseract.js"',JSON.stringify(ocrUrl));

class Field {
 constructor(){this._value="";this.files=[];this.events=[];}
 get value(){return this._value;}
 set value(value){this._value=value;if(value==="")this.files=[];}
 dispatchEvent(event){this.events.push(event.type);return true;}
 closest(){return this.form;}
 click(){}
}
class TextArea extends Field {}
function elements(tree,predicate){
 if(Array.isArray(tree))return tree.flatMap(child=>elements(child,predicate));
 if(!tree||typeof tree!=="object")return [];
 return [...(predicate(tree)?[tree]:[]),...elements(tree.props?.children,predicate)];
}
const adapter={
 instance:null,results:[],recognitions:0,unavailable:false,portrait:false,angles:[],sizes:[],encodeBytes:[],
 async createWorker(){
  if(this.unavailable)throw Error("Fixture OCR unavailable");
  return {setParameters:async()=>{},recognize:async()=>{
   adapter.recognitions++;
   const result=adapter.results.shift();
   if(result instanceof Error)throw result;
   if(!result)return {data:{text:"",confidence:0}};
   return {data:result};
  },terminate:async()=>{}};
 },
};
const replacements={
 [adapterKey]:adapter,HTMLInputElement:Field,HTMLTextAreaElement:TextArea,
 DataTransfer:class {constructor(){this.files=[];this.items={add:file=>this.files.push(file)};}},
 createImageBitmap:async()=>({width:600,height:adapter.portrait?740:400,close(){}}),
 document:{createElement(tag){
  assert.equal(tag,"canvas");
  return {width:0,height:0,getContext:()=>({fillRect(){},drawImage(){},translate(){},rotate(angle){adapter.angles.push(angle);},save(){},restore(){}}),toBlob(callback){
    adapter.sizes.push({width:this.width,height:this.height});
    const size=adapter.encodeBytes.shift()??24;
    callback(new Blob([new Uint8Array(size)],{type:"image/webp"}));
   }};
 }},
};
const savedGlobals=new Map(Object.keys(replacements).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
try{
 for(const [key,value] of Object.entries(replacements))Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
 const {default:CustomerKycOcr}=await import(dataUrl(componentJs));
 class Component {
  constructor(){
   this.hooks=[];this.cursor=0;this.complete=null;this.effects=[];this.cleanups=[];
   this.profile=new Map(["name","name_bn","date_of_birth","nid_number","father_name","mother_name","permanent_address","registration_form_no"].map(name=>[name,new Field()]));
   // React installs an instance setter which tracks direct assignments. Its
   // onChange sees an external update only when the native prototype setter is
   // used before dispatch, as confirmed separately against actual React DOM.
   const dob=this.profile.get("date_of_birth");
   dob.trackedValue="";dob.reactValue="";
   Object.defineProperty(dob,"value",{
    get(){return this._value;},
    set(value){this.trackedValue=value;Object.getOwnPropertyDescriptor(Field.prototype,"value").set.call(this,value);},
   });
   dob.dispatchEvent=function(event){
    this.events.push(event.type);
    if(this._value!==this.trackedValue){this.reactValue=this._value;this.trackedValue=this._value;}
    return true;
   };
   this.listeners={change:new Set(),input:new Set()};
   const named=[...this.profile.values()];
   named.namedItem=name=>this.profile.get(name);
   this.form={elements:named,addEventListener:(type,fn)=>this.listeners[type].add(fn),removeEventListener:(type,fn)=>this.listeners[type].delete(fn)};
   for(const name of ["nid_photo","nid_back_photo","registration_form_photo","customer_photo"]){
    const picker=new Field();picker.type="file";picker.name=name;picker.form=this.form;this.profile.set(name,picker);named.push(picker);
   }
   this.render();
  }
  useState(initial){
   const index=this.cursor++;
   if(!this.hooks[index])this.hooks[index]={value:initial};
   return [this.hooks[index].value,value=>{this.hooks[index].value=typeof value==="function"?value(this.hooks[index].value):value;}];
  }
  useRef(initial){
   const index=this.cursor++;
   if(!this.hooks[index])this.hooks[index]={current:initial};
   return this.hooks[index];
  }
  render(){
   for(const cleanup of this.cleanups)cleanup?.();
   this.cleanups=[];this.effects=[];
   this.cursor=0;adapter.instance=this;
   this.tree=CustomerKycOcr({onBusyChange:busy=>{if(!busy)this.complete?.();},allowUpdatingExisting:true});
   for(const element of elements(this.tree,node=>Boolean(node.props?.ref))){
    if(!element.props.ref.current){element.props.ref.current=new Field();element.props.ref.current.form=this.form;}
   }
   this.cleanups=this.effects.map(effect=>effect());
  }
  named(name){return elements(this.tree,node=>node.props?.name===name)[0];}
  typeSelect(){return elements(this.tree,node=>node.type==="select"&&node.props["aria-label"]==="Review KYC document type")[0];}
  async scan(results,{unavailable=false,portrait=false,sideCount=1,encodeBytes=[],append=false}={}){
   adapter.results=[...results];adapter.recognitions=0;adapter.unavailable=unavailable;adapter.portrait=portrait;adapter.angles=[];adapter.sizes=[];adapter.encodeBytes=[...encodeBytes];
   const done=new Promise(resolve=>{this.complete=resolve;});
   const upload=elements(this.tree,node=>node.props?.["aria-label"]===(append?"Add second side of KYC document":"Upload KYC document from gallery or files"))[0];
   upload.props.onChange({target:{files:Array.from({length:sideCount},(_,index)=>new File(["fixture original"],"scan-"+index+".jpg",{type:"image/jpeg"})),value:"selected"}});
   await done;this.complete=null;this.render();
  }
  async standalone(name,result){
   adapter.results=[result];adapter.portrait=false;adapter.unavailable=false;
   const field=this.profile.get(name);
   field.files=[new File(["fixture"],name+".jpg",{type:"image/jpeg"})];
   const done=new Promise(resolve=>{this.complete=resolve;});
   for(const fn of this.listeners.change)fn({target:field});
   await done;this.complete=null;this.render();
  }
  changeType(value){this.typeSelect().props.onChange({target:{value}});this.render();}
  number(){return this.named("kyc_document_number")?.props.value;}
 }
 const upgradedSmart=new Component();
 upgradedSmart.profile.get("name").value="EXISTING CUSTOMER";
 await upgradedSmart.scan([{text:smartSample,confidence:85}]);
 assert.equal(upgradedSmart.named("kyc_document_type").props.value,"nid_smart");
 assert.equal(upgradedSmart.profile.get("name").value,"EXISTING CUSTOMER","Review must not replace an existing client's name automatically");
 const useName=elements(upgradedSmart.tree,node=>node.type==="button"&&node.props.children==="Use this name")[0];
 assert.ok(useName,"An extracted name has a targeted review action");
 useName.props.onClick();
 assert.equal(upgradedSmart.profile.get("name").value,"SAMPLE PERSON");
 const unknownNid=new Component();
 await unknownNid.scan([{text:smartSample.replace(/\nI<BGD.*$/,""),confidence:85}]);
 assert.equal(unknownNid.named("kyc_document_type").props.value,"","There must be no guessed Old type when only generic ID labels are readable");
 assert.equal(unknownNid.profile.get("name").value,"SAMPLE PERSON","Subtype ambiguity must not discard confident printed fields");
 assert.match(componentSource,/Scanning document.*scanStep/,"Scanner must show the stage in progress");
 assert.match(componentSource,/<progress aria-label=/,"Ongoing scans must have an obvious visual progress indicator");
 const component=new Component();
 await component.scan([
  {text:"Unclassified text with high confidence",confidence:98},
  {text:"Passport\nPassport No: A12345678\nName: JOHN DOE\nDate of Birth: 01/02/2000",confidence:75},
 ]);
 assert.equal(adapter.recognitions,2,"A recognized fallback outranks an unclassified original even at lower confidence");
 assert.equal(component.named("kyc_document_type").props.value,"passport");
 assert.equal(component.number(),"A12345678");
 assert.equal(component.profile.get("name").value,"JOHN DOE");
 const dob=component.profile.get("date_of_birth");
 assert.equal(dob.reactValue,"2000-02-01","OCR must reach controlled DOB state instead of only changing the DOM");
 dob.value=dob.reactValue;
 assert.equal(dob.value,"2000-02-01","A controlled rerender must retain the scanned DOB");
 assert.deepEqual(dob.events,["input","change"],"Controlled text/date inputs receive native change notifications");
 assert.equal(component.named("kyc_document_image").props.ref.current.files.length,1);

 await component.scan([{text:"Passport\nName: SECOND PERSON",confidence:95}]);
 assert.equal(component.number(),"","Replacing a document without an OCR number must clear the previous number");
 assert.equal(component.profile.get("name").value,"SECOND PERSON","An untouched draft suggestion belongs to the old document, not the profile");
 assert.equal(dob.reactValue,"","Replacing the image clears an untouched controlled DOB if the new image has none");

 component.named("kyc_document_number").props.onChange({target:{value:"MANUAL-OLD"}});
 component.render();
 component.profile.get("name").value="";
 await component.scan(Array.from({length:5},()=>({text:"Passport\nPassport No: B98765432\nName: UNCERTAIN",confidence:40})));
 assert.equal(component.number(),"","Low confidence must not retain or refill an earlier document number");
 assert.equal(component.profile.get("name").value,"","Low-confidence text must not populate profile fields");
 assert.equal(elements(component.tree,node=>node.type==="button"&&String(node.props.children).includes("Apply Reviewed")).length,0,"Low-confidence candidates cannot be applied through the review button");

 component.named("kyc_document_number").props.onChange({target:{value:"OLD-BEFORE-FAILURE"}});
 component.render();
 await component.scan([],{unavailable:true});
 assert.equal(component.named("kyc_document_type").props.value,"");
 assert.ok(component.typeSelect().props.required,"An image with no detected type requires a manual choice");
 assert.equal(component.typeSelect().props.disabled,false);
 assert.equal(component.named("kyc_document_image").props.ref.current.files.length,1,"OCR outage must keep the compressed image available for manual review");
 component.changeType("passport");
 assert.equal(component.named("kyc_document_type").props.value,"passport","Manual fallback must submit the selected type");
 assert.equal(component.number(),"","Manual fallback cannot inherit a stale document number");
 component.named("kyc_document_number").props.onChange({target:{value:"REVIEWED-123"}});
 component.render();
 assert.equal(component.number(),"REVIEWED-123","Manual review must permit entering the document number");
 component.changeType("tin_certificate");
 assert.equal(component.number(),"","Changing the reviewed type must clear the previous type's number");

 await component.scan(Array.from({length:5},()=>({text:"Still unclassified",confidence:85})));
 assert.equal(component.named("kyc_document_type").props.value,"");
 assert.equal(component.named("kyc_document_image").props.ref.current.files.length,1,"Unclassified OCR must allow manual review without re-uploading");
 component.changeType("nid_old");
 assert.equal(component.named("kyc_document_type").props.value,"nid_old");
 assert.equal(component.named("kyc_document_number"),undefined,"NID continues using the existing form's NID field");

 const imageFallback=new Component();
 await imageFallback.scan([
   {text:"",confidence:0},
   {text:laminated,confidence:42},
   {text:laminated,confidence:82},
   {text:printedBack,confidence:78},
 ],{portrait:true});
 assert.equal(adapter.recognitions,4,"The cropped front plus back address check outranks a low-confidence whole image without requiring rotations");
 assert.equal(imageFallback.named("kyc_document_type").props.value,"nid_old");
 assert.equal(imageFallback.profile.get("nid_number").value,"8031564279");
 assert.equal(imageFallback.profile.get("date_of_birth").reactValue,"1990-08-14");
 assert.equal(imageFallback.profile.get("father_name").value,"নমুনা পিতা");
 assert.equal(imageFallback.profile.get("mother_name").value,"নমুনা মাতা");
 assert.equal(imageFallback.profile.get("permanent_address").value,"নমুনা রোড, ডাকঘর: নমুনা - 1200");
 const twoSides=new Component();
 await twoSides.scan([
   ...Array.from({length:2},()=>({text:printedBack,confidence:80})),
   {text:laminated,confidence:82},
 ],{sideCount:2,encodeBytes:[180000,95000]});
 assert.ok(adapter.sizes[0].height>adapter.sizes[0].width,"Saved output keeps both complete sides in one vertical image");
 assert.equal(twoSides.named("kyc_document_image").props.ref.current.files[0].size,95000,"An oversized first encoding is recompressed under the existing storage limit");
 assert.equal(twoSides.named("kyc_document_image").props.ref.current.files.length,1,"Two sides produce one private upload");
 assert.equal(twoSides.named("kyc_document_type").props.value,"nid_old");
 assert.equal(twoSides.profile.get("nid_number").value,"8031564279");
 assert.equal(twoSides.profile.get("permanent_address").value,"নমুনা রোড, ডাকঘর: নমুনা - 1200");
 const upsideDown=new Component();
 await upsideDown.scan([{text:"",confidence:0},{text:"",confidence:0},{text:laminated,confidence:82}]);
 assert.equal(upsideDown.named("kyc_document_type").props.value,"nid_old");
 assert.ok(adapter.angles.includes(Math.PI),"A confidently read upside-down image is rotated in its saved copy");
 assert.equal(adapter.angles.at(-1),Math.PI,"Saved rotation matches the confident scan, not a less-readable input angle");
 const limitedRepeat=new Component();
 const clearCore=laminated.replace(/^.*(?:পিতা|মাতা).*\n/gm,"");
 await limitedRepeat.scan([{text:clearCore,confidence:93},{text:clearCore,confidence:92}]);
 assert.equal(adapter.recognitions,2,"Once the core ID and orientation are clear, do not scan three more full orientations for absent labels");
 assert.equal(limitedRepeat.profile.get("nid_number").value,"8031564279");
 const wrongParentSource=new Component();
 const clean=laminated.replace(/^.*(?:পিতা|মাতা).*\n/gm,"");
 await wrongParentSource.scan([
   {text:clean,confidence:93},
   {text:laminated.replace("8031564279","7402936185"),confidence:56},
 ]);
 assert.equal(wrongParentSource.profile.get("father_name").value,"","A parent name from a conflicting ID read must not be applied");
 const wrongSides=new Component();
 await wrongSides.scan([
   {text:laminated,confidence:82},
   {text:laminated.replace("8031564279","7402936185"),confidence:82},
 ],{sideCount:2});
 assert.equal(wrongSides.named("kyc_document_type").props.value,"","Conflicting scans require manual review");
 assert.equal(wrongSides.profile.get("nid_number").value,"","Conflicting photos cannot fill the profile");
 const overBudget=new Component();
 await overBudget.scan([{text:laminated,confidence:82}],{encodeBytes:Array(20).fill(110000)});
 assert.equal(overBudget.named("kyc_document_image").props.ref.current.files.length,0,"Unacceptable compression must not submit an oversized or stale write");
 const replacementName=new Component();
 const firstName="Name: FIRST EXAMPLE\nনাম: নমুনা এক\nNational ID Card\nDate of Birth: 14 Aug 1990\nID NO: 8031564279";
 const secondName=firstName.replace("নমুনা এক","নমুনা দুই");
 await replacementName.scan([{text:firstName,confidence:85}]);
 assert.equal(replacementName.profile.get("name_bn").value,"নমুনা এক");
 await replacementName.scan([{text:secondName,confidence:85}]);
 assert.equal(replacementName.profile.get("name_bn").value,"নমুনা দুই");
 await replacementName.scan([],{unavailable:true});
 assert.equal(replacementName.profile.get("name_bn").value,"","Replacing a document cannot leave its untouched generated Bangla name ready to save");
 await replacementName.scan([{text:firstName,confidence:85}]);
 replacementName.profile.get("name_bn").value="নিজে লেখা নাম";
 await replacementName.scan([{text:secondName,confidence:85}]);
 assert.equal(replacementName.profile.get("name_bn").value,"নিজে লেখা নাম","A typed correction or prefilled name must survive a replacement scan");
 const priorIdentity=new Component();
 const otherIdentity=firstName.replace("FIRST EXAMPLE","SECOND EXAMPLE").replace("নমুনা এক","নমুনা দুই").replace("8031564279","7402936185").replace("14 Aug 1990","13 Jan 1991");
 priorIdentity.profile.get("father_name").value="Saved fixture parent";
 await priorIdentity.scan([{text:firstName,confidence:85}]);
 await priorIdentity.scan([{text:otherIdentity,confidence:85}]);
 assert.equal(priorIdentity.profile.get("name").value,"SECOND EXAMPLE");
 assert.equal(priorIdentity.profile.get("nid_number").value,"7402936185");
 assert.equal(priorIdentity.profile.get("date_of_birth").reactValue,"1991-01-13");
 assert.equal(priorIdentity.profile.get("father_name").value,"Saved fixture parent");
 await priorIdentity.scan([],{unavailable:true});
 assert.equal(priorIdentity.profile.get("name").value,"");
 assert.equal(priorIdentity.profile.get("nid_number").value,"");
 assert.equal(priorIdentity.profile.get("date_of_birth").reactValue,"");
 assert.equal(priorIdentity.profile.get("father_name").value,"Saved fixture parent");
 const staffOwned=new Component();
 await staffOwned.scan([{text:firstName,confidence:85}]);
 const typed=staffOwned.profile.get("name_bn");
 for(const listener of staffOwned.listeners.input)listener({target:typed,isTrusted:true});
 const staffUseName=elements(staffOwned.tree,node=>node.type==="button"&&node.props.children==="Use this name")[0];
 staffUseName.props.onClick();
 await staffOwned.scan([{text:otherIdentity,confidence:85}]);
 assert.equal(staffOwned.profile.get("name_bn").value,"নমুনা এক","A staff edit returning to the same text still owns it");
 assert.equal(staffOwned.profile.get("name").value,"FIRST EXAMPLE","Explicit review adopts the same suggested text");
 assert.equal(staffOwned.profile.get("nid_number").value,"7402936185","Other automatic fields still change with the document");
 const appended=new Component();
 await appended.scan([{text:laminated,confidence:85}]);
 await appended.scan([
   {text:laminated,confidence:85},
   ...Array.from({length:2},()=>({text:printedBack,confidence:85})),
 ],{append:true});
 assert.equal(appended.profile.get("nid_number").value,"8031564279","Rescanning the same front with its back keeps the verified NID");
 assert.equal(appended.profile.get("date_of_birth").reactValue,"1990-08-14");
 assert.equal(appended.profile.get("permanent_address").value,"নমুনা রোড, ডাকঘর: নমুনা - 1200");
 assert.equal(appended.named("kyc_document_image").props.ref.current.files.length,1);
 await appended.standalone("nid_back_photo",{text:printedBack,confidence:85});
 assert.equal(appended.profile.get("nid_number").value,"8031564279","Resizing a separate upload does not discard the authoritative Smart scan");
 const existingPicker=new Component();
 await existingPicker.standalone("nid_back_photo",{text:printedBack,confidence:81});
 assert.equal(existingPicker.profile.get("permanent_address").value,"নমুনা রোড, ডাকঘর: নমুনা - 1200");
 assert.equal(existingPicker.profile.get("nid_back_photo").files.length,1,"Standalone NID image stays in its original private field");
 assert.equal(existingPicker.profile.get("nid_back_photo").files[0].type,"image/webp","Standalone NID photo is automatically resized");
 assert.equal(existingPicker.named("kyc_document_image").props.ref.current.files.length,0,"No duplicate Smart KYC document");
 const registration=new Component();
 await registration.standalone("registration_form_photo",{text:"Customer Registration Form\nName: DEMO APPLICANT\nRegistration Form No: FORM-123",confidence:84});
 assert.equal(registration.profile.get("name").value,"DEMO APPLICANT");
 assert.equal(registration.profile.get("registration_form_no").value,"FORM-123");
 assert.equal(registration.profile.get("registration_form_photo").files.length,1);
 assert.equal(registration.named("kyc_document_image").props.ref.current.files.length,0);
 const misplacedId=new Component();
 await misplacedId.standalone("customer_photo",{text:laminated,confidence:84});
 assert.equal(misplacedId.profile.get("customer_photo").files.length,0,"An identified ID is never submitted as a portrait");
 assert.equal(misplacedId.named("kyc_document_image").props.ref.current.files.length,1,"A recognized misplaced document is routed privately");
 const actualPortrait=new Component();
 await actualPortrait.standalone("customer_photo",{text:"",confidence:0});
 assert.equal(actualPortrait.profile.get("customer_photo").files.length,1,"An ordinary portrait is not moved to KYC");
 assert.equal(actualPortrait.profile.get("customer_photo").files[0].type,"image/webp","Portrait photo is resized in its original field");
 const keepExplicit=new Component();
 await keepExplicit.scan([{text:laminated,confidence:84}]);
 const priorFile=keepExplicit.named("kyc_document_image").props.ref.current.files[0];
 await keepExplicit.standalone("customer_photo",{text:laminated,confidence:84});
 assert.equal(keepExplicit.profile.get("customer_photo").files.length,0);
 assert.equal(keepExplicit.named("kyc_document_image").props.ref.current.files[0],priorFile,"Misplaced ID never overwrites a different explicitly selected private document");
 const invalidConfidence=new Component();
 await invalidConfidence.scan(Array.from({length:5},()=>({text:"Passport\nName: NOT TRUSTWORTHY\nPassport No: C12345678",confidence:NaN})));
 assert.equal(invalidConfidence.profile.get("name").value,"");
 assert.equal(invalidConfidence.number(),"","Non-finite confidence must fail the auto-fill confidence gate");
}finally{
 for(const [key,descriptor] of savedGlobals){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
}
console.log("PASS: KYC dates and bilingual names, recognized rotations, replacement state, confidence gates and manual OCR fallback");

