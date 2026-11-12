/** CSV-only legacy staff roster parsing. Input is private and never committed to git. */
export const LEGACY_EMPLOYEE_HEADERS=[
 "employee_code","name","mobile","office_phone","comment","department","designation","position_name","original_profile_url"
] as const;
export type LegacyEmployeeImport={
 employee_code:string;name:string;mobile:string;office_phone:string;comment:string;
 department:string;designation:string;position_name:string;original_profile_url:string;
};
export function splitPrivateCsv(text:string):string[][]{
 const source=text.replace(/^\uFEFF/,""),out:string[][]=[];
 let row:string[]=[],part="",quoted=false,atStart=true;
 for(let i=0;i<source.length;i++){
  const ch=source[i];
  if(ch==='"'){
   if(quoted&&source[i+1]==='"'){part+='"';i++;continue;}
   if(quoted){quoted=false;continue;}
   if(!atStart)throw Error("Invalid CSV quotation at row "+(out.length+1));
   quoted=true;atStart=false;continue;
  }
  if(!quoted&&(ch===","||ch==="\r"||ch==="\n")){
   row.push(part);part="";atStart=true;
   if(ch!==","){
    if(row.some(v=>v!==""))out.push(row);
    row=[];
    if(ch==="\r"&&source[i+1]==="\n")i++;
    if(out.length>501)throw Error("Maximum 500 employees per import");
   }
   continue;
  }
  part+=ch;atStart=false;
 }
 if(quoted)throw Error("Unterminated quoted CSV field");
 row.push(part);
 if(row.some(v=>v!==""))out.push(row);
 return out;
}
export function validatePrivateEmployeeCsv(text:string):LegacyEmployeeImport[]{
 const matrix=splitPrivateCsv(text);
 if(matrix.length<2)throw Error("The employee import CSV is empty");
 const header=matrix[0].map(x=>x.trim().toLowerCase());
 if(header.length!==LEGACY_EMPLOYEE_HEADERS.length||
    LEGACY_EMPLOYEE_HEADERS.some((name,i)=>header[i]!==name))
  throw Error("CSV header must be: "+LEGACY_EMPLOYEE_HEADERS.join(","));
 const seen=new Set<string>(),out:LegacyEmployeeImport[]=[];
 for(let i=1;i<matrix.length;i++){
  const cells=matrix[i];
  if(cells.length!==header.length)throw Error("CSV row "+(i+1)+" has an incorrect number of columns");
  const data=Object.fromEntries(header.map((key,index)=>[key,cells[index].trim()])) as LegacyEmployeeImport;
  const row=i+1;
  if(!/^E[0-9]{4,6}$/.test(data.employee_code))throw Error("Invalid Employee ID on row "+row);
  if(!data.name||data.name.length>150||!data.department||data.department.length>100)
   throw Error("Employee name or department is missing/too long on row "+row);
  if(!/^01[3-9][0-9]{8}$/.test(data.mobile))throw Error("Invalid Bangladesh mobile number on row "+row);
  if(data.office_phone&&!/^01[3-9][0-9]{8}$/.test(data.office_phone))throw Error("Invalid office phone on row "+row);
  if(data.comment.length>500||data.designation.length>100||data.position_name.length>150)
   throw Error("Comment, designation or position is too long on row "+row);
  if(data.original_profile_url){
   try{
    const url=new URL(data.original_profile_url);
    if(url.protocol!=="https:"||url.hostname!=="portal.jupiterbd.net"||!/^\/employee\/details\/[0-9]+\/?$/.test(url.pathname))
     throw Error();
   }catch{throw Error("Invalid legacy profile URL on row "+row);}
  }
  if(seen.has(data.employee_code))throw Error("Duplicate Employee ID in import CSV: "+data.employee_code);
  seen.add(data.employee_code);
  // Preserve original Bangladeshi telephone leading zeros. No spreadsheet formulas in private fields.
  if([data.name,data.comment,data.department,data.designation,data.position_name].some(v=>/^[=+@-]/.test(v)))
   throw Error("Spreadsheet-formula-looking values are not supported on row "+row);
  out.push(data);
 }
 if(!out.length||out.length>500)throw Error("Provide 1–500 employees");
 return out;
}
