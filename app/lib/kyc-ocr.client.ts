export type KycDocType="nid_smart"|"nid_old"|"birth_certificate"|"passport"|"driving_license"|"student_id"|"trade_license"|"tin_certificate";
export type KycFields={name?:string;name_bn?:string;nid_number?:string;kyc_document_number?:string;date_of_birth?:string;father_name?:string;mother_name?:string;present_address?:string;permanent_address?:string};
const digits:Record<string,string>={"০":"0","১":"1","২":"2","৩":"3","৪":"4","৫":"5","৬":"6","৭":"7","৮":"8","৯":"9"};
export const latinDigits=(s:string)=>s.replace(/[০-৯]/g,c=>digits[c]||c);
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
 if(labeled)return labeled;
 // A noisy title can disappear. Only use the plain NID fallback when
 // the national authority AND two independent printed labels are present.
 return /(?:republic of bangladesh|বাংলাদেশ সরকার)/u.test(text)
   && /\bid\s+n[o0]\.?\s*[:：-]?\s*\d/u.test(text)
   && /(?:date\s+of\s+birth|জন্ম\s*তারিখ)/u.test(text) ? "nid_old" : null;
}
export function parseKycText(raw:string,type:KycDocType):KycFields{
 const lines=raw.split(/\r?\n/).map(v=>latinDigits(v).replace(/[|]+/g," ").trim()).filter(Boolean);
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
 const name=matchLine([/^(?:name(?: in english)?|full name|নাম\s*\(ইংরেজি\))\s*[:：ঃ-]\s*(.+)$/i,/^given names?\s*[:：-]\s*(.+)$/i],190,value=>personName(value)&&!/[ঀ-৿]/.test(value));
 const banglaName=matchLine([/^(?:নাম(?:\s*\(বাংলা\))?|বাংলা নাম|name|full name)\s*[:：ঃ-]\s*(.+)$/i],190,value=>personName(value)&&/[ঀ-৿]/.test(value));
 const father=matchLine([/^(?:father'?s? name|father|পিতার নাম|পিতা)\s*[:：-]\s*(.+)$/i],190,personName);
 const mother=matchLine([/^(?:mother'?s? name|mother|মাতার নাম|মাতা)\s*[:：-]\s*(.+)$/i],190,personName);
 // Explicit present/current address is distinct. The generic address printed on
 // identity documents (e.g. NID "ঠিকানা") belongs in Permanent Address.
 const presentAddress=matchLine([/^(?:present address|current address|বর্তমান ঠিকানা)\s*[:：ঃ-]\s*(.+)$/i],500);
 const permanentAddress=matchLine([
  /^(?:permanent address|স্থায়ী ঠিকানা|স্থায়ী ঠিকানা)\s*[:：ঃ-]\s*(.+)$/i,
  /^(?:address|ঠিকানা)\s*[:：ঃ-]\s*(.+)$/i
 ],500);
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
  [/\bID\s+N[O0]\.?\s*[:：ঃ-]?\s*((?:\d[ -]*){10,17})[\s;:.,]*$/i,/^(?:nid(?: no\.?| number)?|national id(?: no\.?| number)?|পরিচয়পত্র নম্বর|জাতীয় পরিচয়পত্র নম্বর|আইডি নম্বর)\s*[:：-]\s*([0-9 -]{8,30})$/i];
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
