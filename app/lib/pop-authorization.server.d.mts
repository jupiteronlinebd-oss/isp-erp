import type { StaffSession } from "./auth.server";

export function canAccessPopSection(
  session: StaffSession | null | undefined,
  section: string,
): boolean;
