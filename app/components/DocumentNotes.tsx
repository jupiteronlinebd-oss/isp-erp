import type {PrintedBrand} from "../lib/invoice-presentation";
export function DocumentNotes({brand,lang,token}:{brand:PrintedBrand;lang:"bn"|"en";token?:string}){
 const doc=brand.document;if(!doc)return null;
 const size=doc.paper==="thermal80"?"@page{size:auto;margin:3mm}.jos-invoice,.receipt-sheet{width:74mm!important;max-width:74mm!important;font-size:10px}.ji-party,.ji-head,.receipt-grid,.receipt-top{display:block!important}.ji-number{text-align:left}":doc.paper==="A5"?"@page{size:A5;margin:9mm}":"@page{size:A4;margin:14mm}";
 return <div className="ji-notes" style={{whiteSpace:"pre-line",breakInside:"avoid"}}><style>{'@media print{'+size+'}'}</style>
 {doc.paymentInstructions.filter(i=>i.visible).map((i,n)=><p key={n}><b>{i.label[lang]||i.channel}</b> {i.text[lang]}</p>)}
 {doc.showSignature&&doc.signatureAsset&&<img alt={lang==="bn"?"অনুমোদিত স্বাক্ষর":"Authorized signature"} width="110" height="48" style={{objectFit:"contain"}} src={"/ui-assets/"+doc.signatureAsset+(token?"?invoice="+encodeURIComponent(token):"")}/>}
 {doc.footerNote[lang]&&<p>{doc.footerNote[lang]}</p>}</div>;
}
