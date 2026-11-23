// Presentation only: no field IDs, constraints, roles, amounts, actions, routes or logo.
export const billReceiveLabels = {
  title: ["Receive Bill", "বিল গ্রহণ"],
  subtitle: ["Review collection details.", "বিল সংগ্রহের তথ্য যাচাই করুন।"],
  customerHeading: ["Customer details", "গ্রাহকের তথ্য"],
  receivedDate: ["Received Date", "গ্রহণের তারিখ"],
  userName: ["User Name", "ইউজার নাম"],
  clientCode: ["Client Code", "গ্রাহক কোড"],
  mobile: ["Mobile No.", "মোবাইল নম্বর"],
  package: ["Package", "প্যাকেজ"],
  receiveFrom: ["Receive From", "যার কাছ থেকে গ্রহণ"],
  monthlyBill: ["Monthly Bill", "মাসিক বিল"],
  dueAmount: ["Due Amount", "বকেয়া টাকা"],
  receivedBy: ["Received By", "গ্রহণকারী"],
  billingMonth: ["Bill Month", "বিলের মাস"],
  monthSelect: ["Select receipt months", "রসিদের মাস নির্বাচন"],
  monthSelectHelp: ["Reference only; allocation is unchanged.", "শুধু রেফারেন্স; বিলের বরাদ্দ বদলাবে না।"],
  amount: ["Received Amount", "গৃহীত টাকা"],
  method: ["Payment Method", "পেমেন্ট পদ্ধতি"],
  reference: ["Receipt / Transaction", "রসিদ / ট্রানজ্যাকশন"],
  remarks: ["Remarks / Note", "মন্তব্য / নোট"],
  amountHelp: ["Enter the amount actually received.", "প্রকৃত গৃহীত টাকা লিখুন।"],
  remarksHelp: ["Add a short note when required.", "প্রয়োজনে সংক্ষিপ্ত মন্তব্য লিখুন।"],
  payableAmount: ["Payable Amount", "পরিশোধযোগ্য টাকা"],
  discount: ["Discount", "ছাড়"],
  vat: ["VAT", "ভ্যাট"],
  totalReceived: ["Total Received Amount", "মোট গৃহীত টাকা"],
  balanceDue: ["Balance Due", "অবশিষ্ট বকেয়া"],
  nextBillingDate: ["Next Billing Date", "পরবর্তী বিলের তারিখ"],
  sms: ["SMS", "এসএমএস"],
  submit: ["Receive Bill", "বিল গ্রহণ"],
  cancel: ["Cancel", "বাতিল"],
} as const;
export type BillReceiveTextKey = keyof typeof billReceiveLabels;
export type BillReceiveLanguage = "en" | "bn";
export type BillReceiveMode = "light" | "dark";
export const billReceiveTokens = ["accent", "accentInk", "surface", "ink", "border"] as const;
type Token = typeof billReceiveTokens[number];
export type BillReceivePalette = Record<Token, string>;
export type BillReceiveDesign = {
  text?: Partial<Record<BillReceiveLanguage, Partial<Record<BillReceiveTextKey, string>>>>;
  palette?: Partial<Record<BillReceiveMode, BillReceivePalette>>;
};
export const billReceiveDefaults: Record<BillReceiveMode, BillReceivePalette> = {
  light: { accent: "#71328b", accentInk: "#ffffff", surface: "#ffffff", ink: "#211634", border: "#8a7497" },
  dark: { accent: "#d8a9ec", accentInk: "#211634", surface: "#211634", ink: "#f7f4fb", border: "#967fa8" },
};
const css = { accent: "accent", accentInk: "accent-ink", surface: "surface", ink: "ink", border: "border" } as const;
const plain = (input: unknown): input is Record<string, unknown> => !!input && typeof input === "object" && !Array.isArray(input) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(input));
const owns = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const isHelp = (key: string) => key.endsWith("Help") || key === "subtitle";
export const billReceiveTextLimit = (key: BillReceiveTextKey) => isHelp(key) ? 120 : 60;
const prohibited = /[<>\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
function luminance(hex: string) {
  const rgb = [1, 3, 5].map(n => parseInt(hex.slice(n, n + 2), 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
}
export function billReceiveContrast(fg: string, bg: string) {
  const a = luminance(fg), b = luminance(bg);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}
export function assertBillReceiveDesign(value: unknown): asserts value is BillReceiveDesign {
  if (!plain(value) || Object.keys(value).some(key => key !== "text" && key !== "palette")) throw Error("Invalid Bill Receive design.");
  if (owns(value, "text")) {
    if (!plain(value.text) || Object.keys(value.text).some(key => key !== "en" && key !== "bn")) throw Error("Select English or Bangla.");
    for (const words of Object.values(value.text)) {
      if (!plain(words)) throw Error("Invalid Bill Receive labels.");
      for (const [key, copy] of Object.entries(words)) {
        if (!owns(billReceiveLabels, key) || typeof copy !== "string" || prohibited.test(copy) ||
          Array.from(copy).length > billReceiveTextLimit(key as BillReceiveTextKey)) throw Error("Use short plain-text labels and help.");
      }
    }
  }
  if (owns(value, "palette")) {
    if (!plain(value.palette) || Object.keys(value.palette).some(key => key !== "light" && key !== "dark")) throw Error("Select Normal or Dark mode.");
    for (const tokens of Object.values(value.palette)) {
      if (!plain(tokens) || Object.keys(tokens).length !== billReceiveTokens.length ||
        billReceiveTokens.some(key => !owns(tokens, key) || typeof tokens[key] !== "string" || !/^#[0-9a-f]{6}$/i.test(tokens[key]))) {
        throw Error("Choose six-digit hex colors for Bill Receive.");
      }
      const p = tokens as BillReceivePalette;
      if (billReceiveContrast(p.ink, p.surface) < 4.5 || billReceiveContrast(p.accentInk, p.accent) < 4.5 ||
        billReceiveContrast(p.accent, p.surface) < 4.5 || billReceiveContrast(p.border, p.surface) < 3) {
        throw Error("Improve Bill Receive contrast: text and accent need 4.5:1; form outlines need 3:1.");
      }
    }
  }
}
export function safeBillReceiveDesign(value: unknown): BillReceiveDesign | undefined {
  try { assertBillReceiveDesign(value); return value; } catch { return undefined; }
}
export function billReceiveVars(palette: BillReceivePalette) {
  return Object.fromEntries(billReceiveTokens.map(key => ["--bill-receive-" + css[key], palette[key]]));
}
export function billReceiveResponsiveVars(design: BillReceiveDesign | undefined) {
  const palettes = (["light", "dark"] as const).map(mode => [mode, design?.palette?.[mode]] as const);
  return Object.fromEntries(palettes.flatMap(([mode, palette]) => palette ? billReceiveTokens.map(key =>
    ["--bill-receive-" + css[key] + "-" + mode, palette[key]]) : []));
}
