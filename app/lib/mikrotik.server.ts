import { connect } from "cloudflare:sockets";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function masterKeyBytes(secret?: string): Uint8Array {
  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error("NID_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.");
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(secret.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function credentialKey(secret?: string, usages: KeyUsage[] = ["encrypt", "decrypt"]): Promise<CryptoKey> {
  const root = await crypto.subtle.importKey("raw", masterKeyBytes(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("jupiterbd:erp:key-derivation:v1"), info: encoder.encode("mikrotik-api-credential:v1") },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

function toHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function fromHex(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid encrypted router credential.");
  const result = new Uint8Array(value.length / 2);
  for (let i = 0; i < result.length; i++) result[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return result;
}

export async function encryptRouterPassword(value: string, secret?: string): Promise<string> {
  if (!value || value.length > 256) throw new Error("Router password is required.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await credentialKey(secret, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode("jupiterbd:mikrotik-api-credential:v1") },
    key,
    encoder.encode(value)
  ));
  return "v1." + toHex(iv) + "." + toHex(ciphertext);
}

async function decryptRouterPassword(value: string, secret?: string): Promise<string> {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Unsupported router credential format.");
  const iv = fromHex(parts[1]);
  if (iv.length !== 12) throw new Error("Invalid router credential IV.");
  const key = await credentialKey(secret, ["decrypt"]);
  const clear = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode("jupiterbd:mikrotik-api-credential:v1") },
    key,
    fromHex(parts[2])
  );
  return decoder.decode(clear);
}

function isPublicHost(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (!value || value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local") || value.includes(":")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const octets = value.split(".").map(Number);
    if (octets.some((octet) => octet < 0 || octet > 255)) return false;
    const [a, b, c] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || b === 0 && c === 0)) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51) || a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  return /^[a-z0-9.-]+$/.test(value) && value.includes(".") && !value.startsWith(".") && !value.endsWith(".");
}

export function validateRouterHost(value: string): string {
  const host = value.trim().toLowerCase();
  if (!isPublicHost(host)) throw new Error("Enter the router's public IP address or DNS name; private/LAN addresses are not reachable from ERP.");
  return host;
}

function encodeLength(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  if (length < 0x4000) return Uint8Array.of((length >> 8) | 0x80, length & 0xff);
  if (length < 0x200000) return Uint8Array.of((length >> 16) | 0xc0, (length >> 8) & 0xff, length & 0xff);
  if (length < 0x10000000) return Uint8Array.of((length >> 24) | 0xe0, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff);
  return Uint8Array.of(0xf0, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
}

function encodeSentence(words: string[]): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 1;
  for (const word of words) {
    const body = encoder.encode(word);
    const length = encodeLength(body.length);
    parts.push(length, body);
    size += length.length + body.length;
  }
  parts.push(Uint8Array.of(0));
  const sentence = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { sentence.set(part, offset); offset += part.length; }
  return sentence;
}

class SentenceReader {
  private buffer = new Uint8Array(0);
  private offset = 0;
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}
  private async byte(): Promise<number> {
    while (this.offset >= this.buffer.length) {
      const next = await this.reader.read();
      if (next.done) throw new Error("Router closed the API connection.");
      this.buffer = next.value;
      this.offset = 0;
    }
    return this.buffer[this.offset++];
  }
  private async exact(size: number): Promise<Uint8Array> {
    const result = new Uint8Array(size);
    let written = 0;
    while (written < size) {
      if (this.offset >= this.buffer.length) {
        const next = await this.reader.read();
        if (next.done) throw new Error("Router closed the API connection.");
        this.buffer = next.value;
        this.offset = 0;
      }
      const amount = Math.min(size - written, this.buffer.length - this.offset);
      result.set(this.buffer.subarray(this.offset, this.offset + amount), written);
      this.offset += amount;
      written += amount;
    }
    return result;
  }
  async sentence(): Promise<string[]> {
    const words: string[] = [];
    while (true) {
      const first = await this.byte();
      let length = first;
      if (first === 0) return words;
      if ((first & 0x80) === 0) continue;
      if ((first & 0xc0) === 0x80) length = ((first & 0x3f) << 8) | await this.byte();
      else if ((first & 0xe0) === 0xc0) length = ((first & 0x1f) << 16) | (await this.byte()) << 8 | await this.byte();
      else if ((first & 0xf0) === 0xe0) length = ((first & 0x0f) << 24) | (await this.byte()) << 16 | (await this.byte()) << 8 | await this.byte();
      else if (first === 0xf0) length = (await this.byte()) * 0x1000000 + (await this.byte()) * 0x10000 + (await this.byte()) * 0x100 + await this.byte();
      else throw new Error("Router sent an unsupported API frame.");
      if (length === 0) return words;
      words.push(decoder.decode(await this.exact(length)));
    }
  }
}

function attributes(words: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const word of words) {
    if (!word.startsWith("=")) continue;
    const split = word.indexOf("=", 1);
    if (split > 1) result[word.slice(1, split)] = word.slice(split + 1);
  }
  return result;
}

async function command(writer: WritableStreamDefaultWriter<Uint8Array>, reader: SentenceReader, words: string[]): Promise<Record<string, string>[]> {
  await writer.write(encodeSentence(words));
  const rows: Record<string, string>[] = [];
  while (true) {
    const reply = await reader.sentence();
    if (reply[0] === "!re") rows.push(attributes(reply.slice(1)));
    else if (reply[0] === "!trap" || reply[0] === "!fatal") throw new Error(attributes(reply.slice(1)).message || "Router API rejected the request.");
    else if (reply[0] === "!done") return rows;
  }
}

export async function testRouterApi(input: {
  host: string;
  port: number;
  username: string;
  password: string;
  timeoutSeconds: number;
}): Promise<{ version: string; boardName: string }> {
  const host = validateRouterHost(input.host);
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error("Router API port must be 1–65535.");
  if (!input.username.trim() || input.username.length > 128) throw new Error("Router API username is required.");
  const timeout = Math.min(30, Math.max(5, Math.floor(input.timeoutSeconds || 10)));
  const socket = connect({ hostname: host, port: input.port }, { secureTransport: "on", allowHalfOpen: false });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout * 1000);
  try {
    const work = async () => {
      const reader = new SentenceReader(socket.readable.getReader());
      const writer = socket.writable.getWriter();
      const login = await command(writer, reader, ["/login", "=name=" + input.username.trim(), "=password=" + input.password]);
      void login;
      const rows = await command(writer, reader, ["/system/resource/print"]);
      const resource = rows[0] || {};
      if (!resource.version) throw new Error("Connected, but RouterOS version was not returned.");
      return { version: resource.version, boardName: resource["board-name"] || "MikroTik" };
    };
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("Connection timed out. Check public API-SSL port and firewall.")), { once: true }))
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/certificate|tls|handshake/i.test(message)) throw new Error("TLS certificate check failed. Configure API-SSL with a trusted certificate.");
    if (/password|login|not permitted|permission/i.test(message)) throw new Error("Router API login failed. Check username and password.");
    if (/timed out|abort/i.test(message)) throw new Error("Connection timed out. Check public API-SSL port and firewall.");
    if (/disallowed address|cannot connect|proxy request/i.test(message)) throw new Error("Router address is unreachable from ERP. Use the router's public API-SSL address.");
    throw new Error("Router API connection failed. Check public IP/DNS, API-SSL port, TLS certificate, and API user permissions.");
  } finally {
    clearTimeout(timer);
    try { socket.close(); } catch {}
  }
}

export async function verifySavedRouter(input: {
  host: string; port: number; username: string; passwordCiphertext: string; timeoutSeconds: number; encryptionKey?: string;
}): Promise<{ version: string; boardName: string }> {
  const password = await decryptRouterPassword(input.passwordCiphertext, input.encryptionKey);
  return testRouterApi({ host: input.host, port: input.port, username: input.username, password, timeoutSeconds: input.timeoutSeconds });
}
