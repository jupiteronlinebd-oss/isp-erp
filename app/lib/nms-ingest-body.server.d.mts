export type NmsIngestBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; reason: "malformed" | "too_large" };

export function readNmsIngestBody(
  request: Request,
  maxBytes?: number,
): Promise<NmsIngestBodyResult>;
