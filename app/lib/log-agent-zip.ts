// Minimal ZIP STORE writer: no dependency, stream, runtime filesystem or broad source packaging.
export function buildLogAgentZip(entries: ReadonlyArray<readonly [string, string]>): ArrayBuffer {
  const encoder = new TextEncoder();
  const seen = new Set<string>();
  if (entries.length < 1 || entries.length > 32) throw new Error("Invalid log kit manifest");
  const files = entries.map(([path, content]) => {
    if (!/^[a-zA-Z0-9._/-]{1,100}$/.test(path) || path.split("/").some(part => !part || part === "." || part === "..") || seen.has(path)) {
      throw new Error("Invalid log kit path");
    }
    seen.add(path);
    const name = encoder.encode(path), data = encoder.encode(content);
    if (data.length > 512 * 1024) throw new Error("Log kit file too large");
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return {name,data,crc:(crc ^ 0xffffffff) >>> 0,offset:0};
  });
  const localSize = files.reduce((n,f)=>n+30+f.name.length+f.data.length,0);
  const directorySize = files.reduce((n,f)=>n+46+f.name.length,0);
  if (localSize + directorySize > 1024 * 1024) throw new Error("Log kit too large");
  const archive = new ArrayBuffer(localSize+directorySize+22);
  const bytes = new Uint8Array(archive), view = new DataView(archive);
  const u16 = (offset:number, value:number) => view.setUint16(offset,value,true);
  const u32 = (offset:number, value:number) => view.setUint32(offset,value,true);
  let cursor = 0;
  for (const file of files) {
    file.offset = cursor;
    u32(cursor,0x04034b50); u16(cursor+4,20); u16(cursor+12,33);
    u32(cursor+14,file.crc); u32(cursor+18,file.data.length); u32(cursor+22,file.data.length);
    u16(cursor+26,file.name.length);
    bytes.set(file.name,cursor+30);
    bytes.set(file.data,cursor+30+file.name.length);
    cursor+=30+file.name.length+file.data.length;
  }
  for (const file of files) {
    u32(cursor,0x02014b50); u16(cursor+4,20); u16(cursor+6,20); u16(cursor+14,33);
    u32(cursor+16,file.crc); u32(cursor+20,file.data.length); u32(cursor+24,file.data.length);
    u16(cursor+28,file.name.length); u32(cursor+42,file.offset);
    bytes.set(file.name,cursor+46);
    cursor+=46+file.name.length;
  }
  u32(cursor,0x06054b50); u16(cursor+8,files.length); u16(cursor+10,files.length);
  u32(cursor+12,directorySize); u32(cursor+16,localSize);
  return archive;
}
