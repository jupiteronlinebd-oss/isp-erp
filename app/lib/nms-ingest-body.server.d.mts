export type NmsIngestBodyResult =
  | { ok: true; body: unknown; payloadHash?: string }
  | { ok: false; reason: "malformed" | "too_large" };

export function readNmsIngestBody(
  request: Request,
  maxBytes?: number,
  includeDigest?: boolean,
): Promise<NmsIngestBodyResult>;
