export const DISPLAY_LOCALES = ['en', 'bn'] as const;
export type DisplayLocale = typeof DISPLAY_LOCALES[number];

// Presentation labels only. IDs, routes, brand assets, status values and commands never come from here.
export const DISPLAY_DEFAULTS = {
  clientsMenu: { en: 'Clients', bn: 'গ্রাহক' },
  billingMenu: { en: 'Billing & collections', bn: 'বিলিং ও আদায়' },
  monitoringMenu: { en: 'Online Client Monitoring', bn: 'অনলাইন গ্রাহক পর্যবেক্ষণ' },
  recordSearchLabel: { en: 'Search these records', bn: 'এই রেকর্ডগুলো খুঁজুন' },
  homeTitle: { en: 'Good morning', bn: 'শুভ সকাল' },
  homeSubtitle: { en: 'Find your billing and network shortcuts.', bn: 'বিলিং ও নেটওয়ার্কের শর্টকাট দেখুন।' },
  clientsTitle: { en: 'Client List', bn: 'গ্রাহক তালিকা' },
  clientsSubtitle: { en: 'Customer details and connection controls.', bn: 'গ্রাহকের তথ্য ও সংযোগ নিয়ন্ত্রণ।' },
  billingTitle: { en: 'Billing List', bn: 'বিলিং তালিকা' },
  billingSubtitle: { en: 'Tap Receive Bill to open collection.', bn: 'বিল সংগ্রহ করতে বিল গ্রহণ চাপুন।' },
  monitoringTitle: { en: 'Client Monitoring', bn: 'গ্রাহক মনিটরিং' },
  monitoringSubtitle: { en: 'Observed sessions and measured traffic.', bn: 'সেশন ও পরিমাপ করা ট্রাফিক।' },
  loginTitle: { en: 'Sign in', bn: 'সাইন ইন' },
  loginSubtitle: { en: 'Sign in to JupiterBD ERP.', bn: 'JupiterBD ERP-তে সাইন ইন করুন।' },
  recoveryTitle: { en: 'Forgot password?', bn: 'পাসওয়ার্ড ভুলে গেছেন?' },
  recoverySubtitle: { en: 'Recover access to your account.', bn: 'আপনার অ্যাকাউন্ট পুনরুদ্ধার করুন।' },
} as const;
export type CopyKey = keyof typeof DISPLAY_DEFAULTS;
export type CopyOverrides = Partial<Record<CopyKey, Partial<Record<DisplayLocale, string>>>>;
export const COPY_KEYS = Object.keys(DISPLAY_DEFAULTS) as CopyKey[];
const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
export function verifyDisplayCopy(input: unknown): CopyOverrides {
  if (!record(input)) throw new Error('Expected app display text');
  const output: CopyOverrides = {};
  for (const key of Object.keys(input)) {
    if (!own(DISPLAY_DEFAULTS, key)) throw new Error('Unsupported text key');
    const locales = input[key];
    if (!record(locales)) throw new Error('Expected localized text');
    const clean: Partial<Record<DisplayLocale, string>> = {};
    for (const locale of Object.keys(locales)) {
      if (locale !== 'en' && locale !== 'bn') throw new Error('Unsupported language');
      const raw = locales[locale];
      if (typeof raw !== 'string' || /[<>\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(raw)) throw new Error('Use plain text only');
      const value = raw.trim().normalize('NFC');
      if (Array.from(value).length > (key.endsWith('Subtitle') ? 96 : 36)) throw new Error('Text is too long');
      if (value) clean[locale] = value;
    }
    if (Object.keys(clean).length) output[key as CopyKey] = clean;
  }
  return output;
}
export function displayLabel(copy: CopyOverrides, key: CopyKey, locale: DisplayLocale): string {
  return copy[key]?.[locale] || DISPLAY_DEFAULTS[key][locale];
}
export type CopySnapshot = { revision: string; copy: CopyOverrides };
export type CopyDraft = { revision: string; baseRevision: string; copy: CopyOverrides };
export const EMPTY_PUBLISHED: CopySnapshot = { revision: '', copy: {} };
export function readPublished(value: unknown): CopySnapshot {
  if (!record(value) || typeof value.revision !== 'string') throw new Error('Invalid copy response');
  return { revision: value.revision, copy: verifyDisplayCopy(value.copy) };
}
export function readDraft(value: unknown): CopyDraft | null {
  if (value === null) return null;
  const parsed = readPublished(value);
  if (!record(value) || typeof value.baseRevision !== 'string') throw new Error('Invalid draft response');
  return { ...parsed, baseRevision: value.baseRevision };
}
