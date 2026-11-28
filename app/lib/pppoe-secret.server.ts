const encoder = new TextEncoder();
const decoder = new TextDecoder();

function decodeKey(value: string): Uint8Array<ArrayBuffer> {
  let raw: string;
  try { raw = atob(value); } catch { throw new Error("PPPOE_ENCRYPTION_KEY must be base64-encoded 32-byte key"); }
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (bytes.length !== 32) throw new Error("PPPOE_ENCRYPTION_KEY must decode to exactly 32 bytes");
  return bytes;
}

async function getKey(value?: string): Promise<CryptoKey> {
  if (!value) throw new Error("PPPOE_ENCRYPTION_KEY is not configured; PPPoE Secret was not saved");
  return crypto.subtle.importKey("raw", decodeKey(value), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function encryptPppoeSecret(secret: string, keyValue?: string): Promise<string> {
  const key = await getKey(keyValue);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(secret)));
  return "v1." + toBase64(iv) + "." + toBase64(encrypted);
}

export async function decryptPppoeSecret(payload: string, keyValue?: string): Promise<string> {
  const [version, ivText, dataText] = payload.split(".");
  if (version !== "v1" || !ivText || !dataText) throw new Error("Unsupported PPPoE Secret ciphertext");
  const key = await getKey(keyValue);
  const iv = Uint8Array.from(atob(ivText), c => c.charCodeAt(0));
  const data = Uint8Array.from(atob(dataText), c => c.charCodeAt(0));
  if (iv.length !== 12) throw new Error("Invalid PPPoE Secret IV");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return decoder.decode(plain);
}
