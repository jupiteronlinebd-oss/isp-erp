export const staffDocumentTypes=[
 "photo","cv","certificate","national_id","appointment_letter","employment_contract",
 "training","experience","educational","identity","other"
] as const;
export type StaffDocumentType=typeof staffDocumentTypes[number];
export const STAFF_DOCUMENT_MAX_BYTES=8*1024*1024;
export const staffDocumentFormats={
 "image/jpeg":".jpg","image/png":".png","image/webp":".webp","application/pdf":".pdf",
 "application/vnd.openxmlformats-officedocument.wordprocessingml.document":".docx"
} as const;
export function privateDocMime(mime:string):mime is keyof typeof staffDocumentFormats{
 return Object.prototype.hasOwnProperty.call(staffDocumentFormats,mime);
}
export function validateDocMagic(content:Uint8Array,mime:keyof typeof staffDocumentFormats):boolean{
 if(content.length<12)return false;
 if(mime==="image/jpeg")return content[0]===255&&content[1]===216&&content[2]===255&&content[content.length-2]===255&&content[content.length-1]===217;
 if(mime==="image/png")return [137,80,78,71,13,10,26,10].every((v,i)=>content[i]===v);
 if(mime==="image/webp")return String.fromCharCode(...content.slice(0,4))==="RIFF"&&String.fromCharCode(...content.slice(8,12))==="WEBP";
 if(mime==="application/pdf")return String.fromCharCode(...content.slice(0,5))==="%PDF-";
 return content[0]===80&&content[1]===75&&content[2]===3&&content[3]===4;
}
export const cleanDocFileName=(name:string)=>name.replace(/[\\\/\x00-\x1F\x7F<>:"|?*]/g,"_").replace(/^[. ]+|[. ]+$/g,"").slice(0,100)||"staff-document";
export const validDocumentDate=(x:string)=>/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(x)&&new Date(x+"T00:00:00Z").toISOString().slice(0,10)===x;
export function isIdentityDoc(type:string):boolean{return type==="national_id"||type==="identity";}
