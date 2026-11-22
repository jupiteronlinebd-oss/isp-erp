// Split JSON strings before writing cells so that Excel preserves long values.
export async function downloadSettings(value:unknown,format:"json"|"xlsx",name="jupiter-settings"){
 const raw=JSON.stringify(value,null,2);
 let blob:Blob;
 if(format==="xlsx"){
  const {Workbook}=await import("exceljs");const book=new Workbook(),sheet=book.addWorksheet("ERP");
  sheet.addRow(["Jupiter ERP",1]);for(let i=0;i<raw.length;){let end=Math.min(i+16000,raw.length);if(end<raw.length&&raw.charCodeAt(end-1)>=0xd800&&raw.charCodeAt(end-1)<=0xdbff)end--;sheet.addRow([i,raw.slice(i,end)]);i=end;}
  const bytes=await book.xlsx.writeBuffer();blob=new Blob([new Uint8Array(bytes)],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
 }else blob=new Blob([raw],{type:"application/json"});
 const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=name+"."+format;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function readSettings(file:File){
 if(file.size>8000000)throw Error("File exceeds 8 MB");
 if(!file.name.toLowerCase().endsWith(".xlsx"))return JSON.parse(await file.text());
 const {Workbook}=await import("exceljs");const book=new Workbook();await book.xlsx.load(await file.arrayBuffer());
 const sheet=book.getWorksheet("ERP");if(!sheet||sheet.getCell("A1").value!=="Jupiter ERP"||sheet.getCell("B1").value!==1)throw Error("Unknown workbook format");
 let raw="";for(let n=2;n<=sheet.rowCount;n++){const row=sheet.getRow(n),part=row.getCell(2).value;if(row.getCell(1).value!==raw.length||typeof part!=="string"||raw.length>16000000)throw Error("Invalid workbook");raw+=part;}
 return JSON.parse(raw);
}
