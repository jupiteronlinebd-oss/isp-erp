export type AuthEnv = {
  DB: D1Database;
  CACHE: KVNamespace;
  ADMIN_SETUP_TOKEN?: string;
};

export type AdminSession = {
  staffId: number;
  name: string;
  email: string;
  role: "admin";
};

const COOKIE_NAME = "jupiter_session";
export const SESSION_TTL_SECONDS = 8 * 60 * 60;
// Cloudflare Workers currently rejects PBKDF2 derivations above 100,000 iterations.
const PASSWORD_ITERATIONS = 100_000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid encoded value");
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function safeSecretEqual(a: string, b: string): boolean {
  return constantTimeEqual(a, b);
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function digestHex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export async function hashPassword(password: string): Promise<{
  passwordHash: string;
  passwordSalt: string;
  iterations: number;
}> {
  let salt: Uint8Array;
  try {
    salt = crypto.getRandomValues(new Uint8Array(16));
  } catch {
    const failure = new Error("Secure salt generation failed");
    failure.name = "PasswordSaltGenerationError";
    throw failure;
  }

  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      { name: "PBKDF2" },
      false,
      ["deriveBits"]
    );
  } catch (error) {
    const failure = new Error("PBKDF2 key import failed");
    failure.name = "PBKDF2Import_" + (error instanceof Error ? error.name : "UnknownError");
    throw failure;
  }

  try {
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: PASSWORD_ITERATIONS },
      key,
      256
    );
    return {
      passwordHash: bytesToHex(new Uint8Array(bits)),
      passwordSalt: bytesToHex(salt),
      iterations: PASSWORD_ITERATIONS,
    };
  } catch (error) {
    const failure = new Error("PBKDF2 derivation failed");
    failure.name = "PBKDF2Derive_" + (error instanceof Error ? error.name : "UnknownError");
    throw failure;
  }
}

export async function verifyPassword(
  password: string,
  expectedHash: string,
  saltHex: string,
  iterationsValue: number
): Promise<boolean> {
  try {
    const iterations = Number(iterationsValue);
    // Reject malformed or weaker/unsupported stored parameters instead of silently
    // reducing the work factor and accepting a potentially downgraded hash.
    if (iterations !== PASSWORD_ITERATIONS) return false;
    if (!/^[0-9a-f]{64}$/i.test(expectedHash) || !/^[0-9a-f]{32}$/i.test(saltHex)) return false;

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      { name: "PBKDF2" },
      false,
      ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(saltHex), iterations },
      key,
      256
    );
    return constantTimeEqual(bytesToHex(new Uint8Array(bits)), expectedHash);
  } catch {
    return false;
  }
}

function readSessionToken(request: Request): string | null {
  const cookie = request.headers.get("Cookie") || "";
  const entry = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(COOKIE_NAME + "="));
  const token = entry?.slice(COOKIE_NAME.length + 1);
  return token && /^[0-9a-f]{64}$/i.test(token) ? token : null;
}

export function sessionCookie(token: string): string {
  return COOKIE_NAME + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + SESSION_TTL_SECONDS;
}

export function expiredSessionCookie(): string {
  return COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
}

export async function createAdminSession(env: AuthEnv, staffId: number): Promise<string> {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = bytesToHex(tokenBytes);
  await env.CACHE.put("auth:session:" + token, JSON.stringify({ staffId }), {
    expirationTtl: SESSION_TTL_SECONDS,
  });
  return token;
}

export async function destroyAdminSession(env: AuthEnv, request: Request): Promise<void> {
  const token = readSessionToken(request);
  if (token) await env.CACHE.delete("auth:session:" + token);
}

export async function getAdminSession(env: AuthEnv, request: Request): Promise<AdminSession | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  try {
    const stored = await env.CACHE.get("auth:session:" + token);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as { staffId?: number };
    const staffId = Number(parsed.staffId);
    if (!Number.isSafeInteger(staffId) || staffId <= 0) {
      await env.CACHE.delete("auth:session:" + token);
      return null;
    }
    const staff = await env.DB.prepare(
      "SELECT id, name, email, role, is_active FROM staff WHERE id = ?"
    ).bind(staffId).first<{ id: number; name: string; email: string; role: string; is_active: number }>();
    if (!staff || Number(staff.is_active) !== 1 || staff.role !== "admin") {
      await env.CACHE.delete("auth:session:" + token);
      return null;
    }
    return { staffId: Number(staff.id), name: staff.name, email: staff.email, role: "admin" };
  } catch {
    return null;
  }
}
