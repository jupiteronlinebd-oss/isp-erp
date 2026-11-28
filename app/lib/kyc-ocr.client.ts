export type KycDocType="nid_smart"|"nid_old"|"birth_certificate"|"passport"|"driving_license"|"student_id"|"trade_license"|"tin_certificate";
export type KycFields={name?:string;name_bn?:string;nid_number?:string;kyc_document_number?:string;date_of_birth?:string;father_name?:string;mother_name?:string;present_address?:string;permanent_address?:string;registration_form_no?:string};
const digits:Record<string,string>={"০":"0","১":"1","২":"2","৩":"3","৪":"4","৫":"5","৬":"6","৭":"7","৮":"8","৯":"9"};
export const latinDigits=(s:string)=>s.replace(/[০-৯]/g,c=>digits[c]||c);
/** Resolve NID subtype from printed evidence only. The generic National ID
 * heading appears on both designs and is not enough to label it as old. */
export function readNidSubtype(raw:string):"nid_smart"|"nid_old"|null {
 const text=latinDigits(raw.normalize("NFC")).replace(/[\u200b\u200c\u200d\ufeff]/g,"");
 // A TD1-style Bangladesh MRZ first row needs a document number and repeated
 // filler; an arbitrary barcode, the letters BGD, or a bare ID number is not evidence.
 const mrz=text.split(/\r?\n/).some(line=>/^[I1]\s*[<«]\s*BGD\s*[0-9]{8,13}(?:\s*[0-9<«]){2,18}(?:\s*[<«]){3,}\s*$/i.test(line.trim()));
 if(mrz||/\bsmart\s+(?:national\s+id|nid|card)\b|স্মার্ট\s*জাতী[য়য়]\s*পরিচ[য়য়]\s*পত্র/iu.test(text))return "nid_smart";
 if(/\bold\s+(?:national\s+id|nid)\b|পুরোনো\s*(?:জাতী[য়য়]\s*পরিচ[য়য়]\s*পত্র|এনআইডি)/iu.test(text))return "nid_old";
 if(/national\s+(?:id|identity)|republic\s+of\s+bangladesh|জাতী[য়য়]\s*পরিচ[য়য়]\s*পত্র/iu.test(text)
   && /^\s*[•·]?\s*ID\s+N[O0]\.?\s*[:：-]\s*[\d -]{10,24}\s*[;.,]?\s*$/im.test(text))return "nid_old";
 return null;
}

export function detectKycDocumentType(raw:string):KycDocType|null {
 const text=latinDigits(raw.normalize("NFC")).toLowerCase().replace(/[\u200b\u200c\u200d\ufeff]/g,"").replace(/\s+/g," ");
 const rules:[KycDocType,RegExp][]=[
  ["birth_certificate",/birth (?:registration|certificate)|জন্ম\s*নিবন্ধন/],
  ["passport",/passport|পাসপোর্ট/],
  ["driving_license",/driving licen[cs]e|ড্রাইভিং লাইসেন্স/],
  ["trade_license",/trade licen[cs]e|ট্রেড লাইসেন্স/],
  ["tin_certificate",/taxpayer identification|e-?tin|টিআইএন|টিন সার্টিফিকেট/],
  ["student_id",/student id|student card|শিক্ষার্থী পরিচয়পত্র|ছাত্র পরিচয়পত্র/],
  ["nid_smart",/smart national id|smart card|স্মার্ট জাতীয় পরিচয়পত্র/],
  ["nid_old",/national id|national identity|জাতীয় পরিচয়\s*পত্র|জাতীয় পরিচয়\s*পত্র|nid\s*(?:no\.?|number)/]
 ];
 const labeled=rules.find(([,pattern])=>pattern.test(text))?.[0];
 // An explicit, structured Smart NID marker is stronger than a generic
 // National ID heading, but cannot replace an independently detected other type.
 const confirmed=readNidSubtype(raw);
 if(confirmed&&(!labeled||labeled==="nid_old"||labeled==="nid_smart"))return confirmed;
 if(labeled)return labeled;
 // A noisy title can disappear. Only use the plain NID fallback when
 // the national authority AND two independent printed labels are present.
 return /(?:republic of bangladesh|বাংলাদেশ সরকার)/u.test(text)
   && /\bid\s+n[o0]\.?\s*[:：-]?\s*\d/u.test(text)
   && /(?:date\s+of\s+birth|জন্ম\s*তারিখ)/u.test(text) ? "nid_old" : null;
}
const plainOcrLine=(line:string)=>latinDigits(line.normalize("NFC")).replace(/[\u200b\u200c\u200d\ufeff]/g,"").replace(/[|]+/g," ").trim();
const addressLabel=/^(?:permanent\s+address|স্থায়ী\s*ঠিকানা|স্থায়ী\s*ঠিকানা|(?:address|ঠিকানা))\s*[:：ঃ-]\s*(.*)$/iu;
const boundary=/^(?:name|father|mother|sex|gender|blood|issue|birth|signature|nid|id\s+no|present\s+address|current\s+address|নাম|পিতা|মাতা|লিঙ্গ|রক্তের|জন্ম|প্রদানের|স্বাক্ষর|বর্তমান\s*ঠিকানা)\b|^(?:নাম|পিতা|মাতা|লিঙ্গ|রক্তের|জন্ম|প্রদানের|স্বাক্ষর|বর্তমান\s*ঠিকানা)/iu;
/** Only printed address lines. No inference from a barcode, portrait or location. */
export function readKycPermanentAddress(raw:string):string{
 const lines=raw.split(/\r?\n/).map(plainOcrLine);
 for(let i=0;i<lines.length;i++){
  const match=addressLabel.exec(lines[i]);
  if(!match)continue;
  let value=match[1].trim();
  for(let j=i+1;j<=i+2&&j<lines.length;j++){
   const line=lines[j];
   if(!line||boundary.test(line)||/(?:blood\s*group|printed|রক্তের\s*গ্রুপ|জন্মস্থান|প্রদানের\s*তারিখ|স্বাক্ষর)/iu.test(line))break;
   const continued=/(?:,|[০-৯0-9]{4}|\b(?:road|village|district|post\s*office|city|ward|block|upazila)\b|গ্রাম|রোড|জেলা|থানা|উপজেলা|ডাকঘর|সিটি|কর্পোরেশন|ওয়ার্ড|ওয়ার্ড)/iu.test(line);
   if(!continued)break;
   value=[value,line].filter(Boolean).join(" ");
  }
  if(value.length>=5&&value.length<=500&&/\p{L}/u.test(value))return value;
 }
 return "";
}
export function readNidBackAddress(raw:string):string{
 // Require explicit NID reverse-side labels before accepting supplemental details.
 const cleaned=raw.normalize("NFC");
 return /(?:blood\s*group|রক্তের\s*গ্রুপ)/iu.test(cleaned)
   && /(?:issue\s*date|date\s*of\s*issue|issuing\s*authority|প্রদানের\s*তারিখ|কর্তৃপক্ষের\s*স্বাক্ষর|জন্মস্থান)/iu.test(cleaned)
   ? readKycPermanentAddress(cleaned) : "";
}
export function parseKycText(raw:string,type:KycDocType):KycFields{
 const lines=raw.split(/\r?\n/).map(plainOcrLine).filter(Boolean);
 const matchLine=(pats:RegExp[],maxLen=190,accept:(value:string)=>boolean=()=>true)=>{
  for(const line of lines){
   for(const p of pats){
    const m=line.match(p);
    if(m?.[1]){
     const v=m[1].replace(/^[\s:：\-–]+/,"").trim();
     if(v&&v.length<=maxLen&&accept(v))return v;
    }
   }
  }
  return "";
 };
 // Dates are invalid person names, but are valid DOBs, addresses and some IDs.
 // Select each language independently so a Bangla-first card keeps its English name.
 const personName=(value:string)=>!/^\d{1,2}[\/\-.]\d{1,2}/.test(value);
 const personLatin=(v:string)=>/^[\p{Script=Latin}.'’\-]+(?:\s+[\p{Script=Latin}\p{M}.'’\-]+){0,8}$/u.test(v)
   && /\p{Script=Latin}{2}/u.test(v)
   && !/\b(?:name|gender|nationality|passport|birth|sex|address|national\s+id|father|mother|government)\b/i.test(v);
 const labelThen=(label:RegExp,accept:(v:string)=>boolean)=>{
   const matches=lines.flatMap((line,i)=>label.test(line)&&lines[i+1]&&lines[i+1].length<=190&&accept(lines[i+1])?[lines[i+1]]:[]);
   const unique=[...new Set(matches)];return unique.length===1?unique[0]:"";
 };
 // Collect all explicit English labels together; one layout must not
 // outrank conflicting evidence in another. Keep Bangla independent.
 const englishLabel=String.raw`(?:name(?:\s+in\s+english)?|full\s+name|given\s+names?|নাম\s*\(ইংরেজি\))`;
 const separator=String.raw`[:：ঃ;–—-]`;
 const inlineEnglish=new RegExp("^"+englishLabel+"(?:\\s*"+separator+"+\\s*|\\s+)(.+)$","iu");
 const standaloneEnglish=new RegExp("^"+englishLabel+"\\s*"+separator+"*$","iu");
 const distinctEnglish=new Map<string,string>();
 for(let i=0;i<lines.length;i++){
  const value=(standaloneEnglish.test(lines[i])?lines[i+1]:inlineEnglish.exec(lines[i])?.[1])?.trim();
  if(value&&value.length<=190&&personName(value)&&personLatin(value)){
   const normalized=value.replace(/\s+/gu," ");
   const key=normalized.toLowerCase();
   if(!distinctEnglish.has(key))distinctEnglish.set(key,normalized);
  }
 }
 const name=distinctEnglish.size===1?[...distinctEnglish.values()][0]:"";
 const bnName=(v:string)=>personName(v)&&/[\u0985-\u09b9]{2}/u.test(v)&&!/[\d@<>]|^(?:জন্ম\s*তারিখ|পিতার\s*নাম|মাতার\s*নাম|পিতা$|মাতা$|ঠিকানা|পরিচ[য়য়]পত্র|নম্বর)/u.test(v);
 const banglaName=matchLine([/^(?:নাম(?:\s*\(বাংলা\))?|বাংলা নাম|name|full name)\s*[:：ঃ-]\s*(.+)$/i],190,bnName)
   ||labelThen(/^(?:নাম(?:\s*\(বাংলা\))?|বাংলা নাম)\s*[:：ঃ-]?$/iu,bnName);
 const parentName=(value:string)=>personName(value)&&/\p{L}{2}/u.test(value)&&!/[\d@<>]|(?:date of birth|জন্ম\s*তারিখ|blood group|ঠিকানা)/iu.test(value);
 const father=matchLine([/^(?:father(?:['’]s)?(?:\s+name)?|পিতার\s*নাম|পিতা)\s*[:：ঃ;–-]+\s*(.+)$/iu,/^(?:father['’]s\s+name|পিতার\s*নাম|পিতা)\s+(.+)$/iu],190,parentName) || labelThen(/^(?:father(?:[’']s)?(?: name)?|পিতার\s*নাম|পিতা)\s*[:：ঃ-]?$/iu,v=>parentName(v)&&(personLatin(v)||bnName(v)));
 const mother=matchLine([/^(?:mother(?:['’]s)?(?:\s+name)?|মাতার\s*নাম|মাতা)\s*[:：ঃ;–-]+\s*(.+)$/iu,/^(?:mother['’]s\s+name|মাতার\s*নাম|মাতা)\s+(.+)$/iu],190,parentName) || labelThen(/^(?:mother(?:[’']s)?(?: name)?|মাতার\s*নাম|মাতা)\s*[:：ঃ-]?$/iu,v=>parentName(v)&&(personLatin(v)||bnName(v)));
 // Explicit present/current address is distinct. NID address is permanent.
 const presentAddress=matchLine([/^(?:present address|current address|বর্তমান ঠিকানা)\s*[:：ঃ-]\s*(.+)$/i],500);
 const permanentAddress=readKycPermanentAddress(raw);
 const numPatterns=type==="passport"?
  [/^(?:passport(?: no\.?| number)?|পাসপোর্ট নম্বর|document no\.?)\s*[:：-]\s*([a-z0-9 -]{5,35})$/i]:
  type==="birth_certificate"?
  [/^(?:birth registration (?:no\.?|number)|registration (?:no\.?|number)|জন্ম নিবন্ধন নম্বর|নিবন্ধন নম্বর)\s*[:：-]\s*([0-9 -]{10,30})$/i]:
  type==="driving_license"?
  [/^(?:driving licen[cs]e (?:no\.?|number)|license no\.?|লাইসেন্স নম্বর)\s*[:：-]\s*([a-z0-9/-]{6,35})$/i]:
  type==="student_id"?
  [/^(?:student id(?: no\.?| number)?|student (?:number|no\.?)|student registration (?:no\.?|number)|id card no\.?|শিক্ষার্থী আইডি|ছাত্র আইডি|শিক্ষার্থী পরিচয়পত্র নম্বর|শিক্ষার্থী রেজিস্ট্রেশন নম্বর)\s*[:：-]\s*([a-z0-9/-]{5,35})$/i]:
  type==="trade_license"?
  [/^(?:trade licen[cs]e(?: no\.?| number)?|licen[cs]e no\.?)\s*[:：-]\s*([a-z0-9/-]{5,35})$/i,/^ট্রেড লাইসেন্স(?: নং| নম্বর)?\s*[:：-]\s*([a-z0-9/-]{5,35})$/i]:
  type==="tin_certificate"?
  [/^(?:e-?tin(?: no\.?| number)?|tin(?: no\.?| number)?|taxpayer identification (?:no\.?|number)|ই[- ]?টিআইএন(?: নম্বর)?|ই[- ]?টিন(?: নম্বর)?|টিআইএন(?: নম্বর)?|টিন(?: নম্বর)?)\s*[:：-]\s*([0-9 -]{10,18})$/i]:
  [/\bID\s+N[O0]\.?\s*[:：ঃ-]?\s*((?:\d[ -]*){10,17})[\s;:.,]*$/i,/^(?:nid(?: no\.?| number)?|national id(?: no\.?| number)?|পরিচয়পত্র নম্বর|জাতীয় পরিচয়পত্র নম্বর|আইডি নম্বর)\s*[:：ঃ-]?\s*((?:\d[ -]*){10,17})[\s;:.,]*$/i];
 const num=matchLine(numPatterns,45,value=>!/^\d[\d -]*$/.test(value)||type!=="nid_smart"&&type!=="nid_old"||[10,13,17].includes(value.replace(/[ -]/g,"").length)).replace(/[\s-]/g,"");
 const dateRaw=matchLine([/\b(?:date\s+of\s+birth|dob)\s*[:：ঃ-]?\s*(\d.+)$/i,/(?:জন্ম\s*তারিখ)\s*[:：ঃ-]?\s*(\d.+)$/u],55);
 const numericDate=latinDigits(dateRaw).replace(/[,.]/g,"/").trim();
 const months=["january","february","march","april","may","june","july","august","september","october","november","december"];
 const textual=dateRaw.match(/^(\d{1,2})[\s/-]+([a-z]{3,9})\.?[\s/-]+(\d{4})$/i);
 const monthText=textual?.[2].toLowerCase();
 const monthIndex=monthText?months.findIndex(month=>month===monthText||month.slice(0,3)===monthText):-1;
 const normalizedDate=textual&&monthIndex>=0?textual[1]+"/"+(monthIndex+1)+"/"+textual[3]:numericDate;
 let dob="";
 const m=normalizedDate.match(/^(\d{1,4})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
 if(m){
   let y:number,mo:number,d:number;
   if(m[1].length===4){y=+m[1];mo=+m[2];d=+m[3];}
   else{d=+m[1];mo=+m[2];y=+m[3];if(y<100)y+=y>30?1900:2000;}
   const value=new Date(Date.UTC(y,mo-1,d));
   if(y>=1900&&value.getUTCFullYear()===y&&value.getUTCMonth()===mo-1&&value.getUTCDate()===d&&value.getTime()<=Date.now())dob=String(y).padStart(4,"0")+"-"+String(mo).padStart(2,"0")+"-"+String(d).padStart(2,"0");
 }
 const out:KycFields={};
 if(name)out.name=name;
 if(banglaName)out.name_bn=banglaName;
 if(father)out.father_name=father;
 if(mother)out.mother_name=mother;
 if(presentAddress)out.present_address=presentAddress;
 if(permanentAddress)out.permanent_address=permanentAddress;
 if(dob)out.date_of_birth=dob;
 if(num){
  if(type==="nid_smart"||type==="nid_old")out.nid_number=num;
  else out.kyc_document_number=num;
 }
 return out;
}


/** Suggestions only. Read explicit standalone KYC labels, never a portrait,
    personal name, title, or generic words in a business document. */
export function suggestKycProfile(raw:string,type:KycDocType,confidence:number):{gender?:"male"|"female";profile?:"corporate"}{
 if(!Number.isFinite(confidence)||confidence<70)return {};
 const lines=raw.normalize("NFC").split(/\r?\n/).map(line=>line.trim());
 const personal=["nid_smart","nid_old","passport","driving_license","birth_certificate","student_id"].includes(type);
 const genderCandidates=new Set<string>();
 let unresolvedGender=false;
 let explicitCorporate=false, conflictingBusiness=false;
 for(const line of lines){
  if(personal){
   const m=line.match(/^(?:sex|gender|লিঙ্গ)\s*[:：ঃ-]?\s+(male|female|m|f|পুরুষ|মহিলা|নারী)$/iu)
     ??line.match(/^(?:sex|gender|লিঙ্গ)\s*[:：ঃ-]\s*(male|female|m|f|পুরুষ|মহিলা|নারী)$/iu);
   if(m)genderCandidates.add(/^(?:male|m|পুরুষ)$/iu.test(m[1])?"male":"female");
   else if(/^(?:sex|gender|লিঙ্গ)(?:\s*[:：ঃ-]|\s+\S)/iu.test(line))unresolvedGender=true;
  }else{
   const m=line.match(/^(?:entity type|business type|organization type|legal structure|প্রতিষ্ঠানের ধরন|ব্যবসার ধরন)\s*[:：ঃ-]\s*(\S.*)$/iu);
   if(m){
    if(/^(?:corporation|corporate|private limited company|public limited company|প্রাইভেট লিমিটেড কোম্পানি|পাবলিক লিমিটেড কোম্পানি)$/iu.test(m[1]))explicitCorporate=true;
    else conflictingBusiness=true;
   }
  }
 }
 const gender=!unresolvedGender&&genderCandidates.size===1?[...genderCandidates][0] as "male"|"female":undefined;
 return {...(gender?{gender}:{}),...(!personal&&explicitCorporate&&!conflictingBusiness?{profile:"corporate" as const}:{})};
}

/** Standalone registration photo only; do not infer a new private document type. */
export function parseRegistrationPhoto(raw:string):KycFields {
 if(!/^(?:(?:client|customer|subscriber)\s+)?(?:registration|application)\s+form[ \t]*$|^(?:গ্রাহক\s*)?(?:নিবন্ধন|আবেদন)\s*ফ[রর্ম]+[ \t]*$/imu.test(raw.normalize("NFC")))return {};
 const parsed=parseKycText(raw,"nid_old");
 const number=raw.split(/\r?\n/).map(plainOcrLine).map(line=>line.match(/^(?:registration\s+form\s+(?:no\.?|number)|form\s+(?:no\.?|number)|নিবন্ধন\s*ফরম\s*(?:নং|নম্বর))\s*[:：ঃ-]\s*([A-Z0-9/-]{2,60})$/iu)?.[1]).find(Boolean);
 if(number)parsed.registration_form_no=number;
 return parsed;
}

export type ContactCardFields={name?:string;company?:string;title?:string;phone?:string;email?:string};

export function readContactCardText(raw:string):ContactCardFields {
 const text=raw.slice(0,6000).normalize("NFKC").replace(/[০-৯]/g,d=>String(d.charCodeAt(0)-0x09E6));
 const lines=text.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
 const value=(pattern:RegExp,max:number)=>lines.map(line=>line.match(pattern)?.[1]?.trim())
   .find(v=>v&&v.length<=max&&/\p{L}/u.test(v));
 const email=[...new Set((text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)??[]).map(v=>v.toLowerCase()))];
 const phone=[...new Set((text.match(/(?<!\d)(?:\+?88[ .-]?)?01[3-9](?:[ .-]?\d){8}(?!\d)/g)??[])
   .map(v=>v.replace(/[ .-]/g,"").replace(/^\+?88/,"")))];
 const company=value(/^(?:company|organisation|organization|employer|কোম্পানি|প্রতিষ্ঠান)\s*[:：-]\s*(.+)$/iu,150)
  ??lines.find(v=>v.length<=150&&/^\p{L}.*(?:\b(?:Ltd|Limited|LLC|Inc)\b\.?|লিমিটেড|লিঃ)$/iu.test(v));
 const title=value(/^(?:designation|position|job title|পদবি|পদবী)\s*[:：-]\s*(.+)$/iu,100)
  ??lines.find(v=>v.length<=100&&/^(?:(?:Senior|Assistant|General|Managing|Deputy) )?(?:Director|Executive|Manager|Engineer|Consultant|Accountant|Founder|CEO|CTO)(?:[, -][\p{L} &-]+)?$/iu.test(v));
 const nearTitle=title?lines[lines.indexOf(title)-1]:undefined;
 const name=value(/^(?:full name|employee name|name|নাম)\s*[:：-]\s*(.+)$/iu,100)
  ??(nearTitle&&nearTitle!==company&&nearTitle.length<=100&&/^\p{L}[\p{L}\p{Mark}.'’-]*(?: +\p{L}[\p{L}\p{Mark}.'’-]*){1,4}$/u.test(nearTitle)
     && !/\b(?:company|group|limited|services|solutions|office|corporation)\b/i.test(nearTitle)?nearTitle:undefined);
 const listedPhone=lines.map(line=>line.match(/^(?:telephone|phone|tel|ফোন)\s*[:：-]\s*([\d+() .-]{7,28})$/iu)?.[1]?.replace(/[() .-]/g,""))
   .filter((v):v is string=>Boolean(v&&/^\+?\d{7,15}$/.test(v)));
 return {name,company,title,phone:phone.length===1?phone[0]:phone.length===0&&new Set(listedPhone).size===1?listedPhone[0]:undefined,email:email.length===1?email[0]:undefined};
}
