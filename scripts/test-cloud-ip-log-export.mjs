import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {logXlsx,logPrintHtml} from "../app/lib/cloud-ip-log-export.ts";
const row={id:1,event_time:"2026-10-31T22:36:30.000Z",router_id:1,router_name:"Test",router_ip:"192.0.2.1",username:"=1+1 <script>alert(1)</script> বাংলা",protocol:"tcp",mac:"AA:BB:CC:DD:EE:FF",source_ip:"10.0.0.1",source_port:0,destination_ip:"198.51.100.1",destination_port:443,nat_ip:"203.0.113.1",nat_port:60000};
const bytes=logXlsx([row,row]);assert.equal(new DataView(bytes.buffer).getUint32(0,true),0x04034b50);
const wb=new ExcelJS.Workbook();await wb.xlsx.load(bytes.buffer);const sheet=wb.getWorksheet("IP Log");assert.equal(sheet.rowCount,3);assert.equal(sheet.getRow(1).cellCount,11);assert.equal(sheet.getCell("C2").value,row.username);assert.equal(sheet.getCell("G2").value,0);assert.equal(sheet.getCell("K3").value,60000);assert.equal(sheet.getCell("A2").value,"2026-11-01 04:36:30");
const html=logPrintHtml([row],"2026-11-01T04:36:28","2026-11-01T04:36:33","flows");assert.match(html,/A4 landscape/);assert.match(html,/table-header-group/);assert.match(html,/&lt;script&gt;/);assert.ok(!html.includes("<script>"));assert.ok(html.includes("বাংলা"));assert.ok(html.includes("<td>0</td>"));assert.match(html,/Save as PDF/);
const empty=new ExcelJS.Workbook();await empty.xlsx.load(logXlsx([]).buffer);assert.equal(empty.getWorksheet("IP Log").rowCount,1);
console.log("PASS: real XLSX round-trip, 11 fields, UTF-8, port zero, non-executable string, repeated record and safe printable PDF view.");
