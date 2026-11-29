// Planning only. Frozen source in AI_RULES.md has not passed RouterOS acceptance.
// Callers must obtain branding/enrollment/inventory via authorized server reads;
// the slug is neither a tenant identifier nor proof of device ownership.

const safeSlug = /^[a-z][a-z0-9-]{0,31}$/;
const acceptable = (value: string) =>
  safeSlug.test(value) && !value.endsWith("-") && !value.includes("--");

export type RouterBranding = Readonly<{
  customPrefix?: string | null;
  brandShortName?: string | null;
  organizationName?: string | null;
}>;

export function resolveFrozenRouterSlug(branding: RouterBranding): string {
  // Empty means unset. An explicitly supplied, nonempty invalid input is an
  // error, not permission to silently choose a different device name.
  if (branding.customPrefix != null && branding.customPrefix !== "") {
    const prefix = branding.customPrefix.toLowerCase();
    if (!/^[A-Za-z0-9-]+$/.test(branding.customPrefix) || !acceptable(prefix)) {
      throw new Error("INVALID_ROUTER_SCRIPT_PREFIX");
    }
    return prefix;
  }
  for (const name of [branding.brandShortName, branding.organizationName]) {
    for (const word of (name ?? "").trim().split(/\s+/)) {
      if (!/^[A-Za-z0-9-]+$/.test(word)) continue;
      const value = word.toLowerCase();
      if (acceptable(value)) return value;
    }
  }
  return "isp";
}

function namesForSlug(slug: string) {
  return {
    pppoeSync: `${slug}-erp-pppoe-sync`,
    monitorReadonly: `${slug}-erp-monitor-readonly`,
  } as const;
}

type FrozenNames = ReturnType<typeof namesForSlug>;

export type FrozenNamingPlan =
  | { state: "UNSUPPORTED_MODE"; installable: false }
  | { state: "IDENTITY_UNVERIFIED"; installable: false }
  | { state: "INVENTORY_UNVERIFIED"; installable: false }
  | { state: "PRESERVE_EXISTING"; installable: false; names?: FrozenNames }
  | { state: "NAME_COLLISION"; installable: false }
  | { state: "REVIEW_ONLY"; installable: false; names: FrozenNames };

export function planFrozenRouterNames(input: Readonly<{
  routerOsMajor: number;
  mode: "agent" | "hybrid" | "direct-api" | "api-ssl" | "snmp";
  identityVerified: boolean;
  branding: RouterBranding;
  pinnedSlug?: string | null;
  inventory: Readonly<{
    // Set to true only after a complete inventory from verified transport.
    verifiedComplete: boolean;
    existingErpInstallation: boolean;
    scripts: readonly string[];
    schedulers: readonly string[];
  }> | null;
}>): FrozenNamingPlan {
  if (input.routerOsMajor !== 7 || !["agent", "hybrid"].includes(input.mode)) {
    return { state: "UNSUPPORTED_MODE", installable: false };
  }
  if (!input.identityVerified) return { state: "IDENTITY_UNVERIFIED", installable: false };
  if (input.pinnedSlug != null) {
    if (!acceptable(input.pinnedSlug)) return { state: "IDENTITY_UNVERIFIED", installable: false };
    return { state: "PRESERVE_EXISTING", installable: false, names: namesForSlug(input.pinnedSlug) };
  }
  if (!input.inventory?.verifiedComplete) return { state: "INVENTORY_UNVERIFIED", installable: false };
  if (input.inventory.existingErpInstallation) return { state: "PRESERVE_EXISTING", installable: false };
  const names = namesForSlug(resolveFrozenRouterSlug(input.branding));
  const occupied = new Set([...input.inventory.scripts, ...input.inventory.schedulers].map(n => n.toLowerCase()));
  if (Object.values(names).some(name => occupied.has(name))) return { state: "NAME_COLLISION", installable: false };

  // Deliberately no source/command/template rendering. A name reservation is
  // not authorization to mutate a router or to persist an enrollment.
  return { state: "REVIEW_ONLY", installable: false, names };
}
