import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";

const source=readFileSync("app/lib/kyc-ocr.client.ts","utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {detectKycDocumentType,parseKycText}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));

assert.equal(detectKycDocumentType("Smart National ID"),"nid_smart");
assert.equal(detectKycDocumentType("Birth Registration Number"),"birth_certificate");
assert.equal(detectKycDocumentType("Passport No: A12345678"),"passport");
assert.equal(detectKycDocumentType("unreadable text"),null);
const data=parseKycText("Name: JOHN DOE\nনাম (বাংলা): জন ডো\nDate of Birth: 01/02/2000\nFather's Name: TEST FATHER","nid_old");
assert.equal(data.name,"JOHN DOE");
assert.equal(data.name_bn,"জন ডো");
assert.equal(data.date_of_birth,"2000-02-01");
assert.equal(data.father_name,"TEST FATHER");
assert.equal(parseKycText("Date of Birth: 31/02/2000","nid_old").date_of_birth,undefined);
console.log("PASS: KYC type detection, bilingual names, and strict date parsing");
