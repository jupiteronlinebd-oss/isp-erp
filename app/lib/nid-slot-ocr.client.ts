import { detectKycDocumentType, latinDigits, parseKycText, type KycFields } from "./kyc-ocr.client";

export type NidSide = "front" | "back";

// Direct document uploads have no Apply button. Require a clear, labelled
// read; never guess gender, translate names, or manufacture missing values.
export function readNidSlotText(raw: string, confidence: number, side: NidSide): KycFields {
  if (!Number.isFinite(confidence) || confidence < 70) return {};
  const text = latinDigits(raw.normalize("NFC"))
    .replace(/^\s*ID\s*(?:NO\.?|NUMBER)\s*[:：-]?\s*(?=\d)/gim, "NID No: ")
    .replace(/^(\s*(?:date of birth|dob)\s*[:：-]\s*)(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{4})\s*$/gim,
      (_line, label: string, day: string, month: string, year: string) => label + day + "/" +
        (["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(month.slice(0,3).toLowerCase()) + 1) + "/" + year);
  const type = detectKycDocumentType(text);
  const isNid = type === "nid_smart" || type === "nid_old";
  // Some backs do not repeat the card title. Require an explicit NID issuer
  // or the return-to-authority instruction as well as a labelled address.
  const backEvidence = /election commission|নির্বাচন কমিশন|issuing authority|প্রদানকারী কর্তৃপক্ষ|return.{0,70}(?:card|nearest post office)|নিকটস্থ পোস্ট অফিস/i.test(text);
  if (!isNid && (type !== null || side !== "back" || !backEvidence)) return {};
  const fields = parseKycText(text, isNid ? type : "nid_old");
  if (side === "back") {
    return {
      ...(fields.present_address ? {present_address: fields.present_address} : {}),
      ...(fields.permanent_address ? {permanent_address: fields.permanent_address} : {}),
    };
  }
  const result: KycFields = {};
  for (const key of ["name","name_bn","father_name","mother_name"] as const) {
    const value = fields[key];
    if (value && /\p{L}/u.test(value) && !/\d/.test(value)) result[key] = value;
  }
  if (fields.date_of_birth) result.date_of_birth = fields.date_of_birth;
  if (fields.nid_number && /^(?:\d{10}|\d{13}|\d{17})$/.test(fields.nid_number)) result.nid_number = fields.nid_number;
  return result;
}

export async function scanNidSlot(file: File, side: NidSide, current: () => boolean): Promise<KycFields> {
  const {createWorker} = await import("tesseract.js");
  if (!current()) return {};
  const worker = await createWorker("eng+ben", 1, {
    workerPath: "/ocr/worker.min.js", langPath: "/ocr", corePath: "/ocr", workerBlobURL: false,
  });
  try {
    if (!current()) return {};
    const first = await worker.recognize(file);
    const fields = readNidSlotText(first.data.text, first.data.confidence, side);
    if (Object.keys(fields).length || !current()) return fields;
    const bitmap = await createImageBitmap(file);
    try {
      for (const angle of [180, 90, 270]) {
        if (!current()) break;
        const sideways = angle !== 180;
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round((sideways ? bitmap.height : bitmap.width) * scale));
        canvas.height = Math.max(1, Math.round((sideways ? bitmap.width : bitmap.height) * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) break;
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(angle * Math.PI / 180);
        ctx.scale(scale, scale);
        ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
        const rotated = await worker.recognize(canvas);
        const found = readNidSlotText(rotated.data.text, rotated.data.confidence, side);
        if (Object.keys(found).length) return found;
      }
    } finally { bitmap.close(); }
    return {};
  } finally { await worker.terminate(); }
}

export function fillNidSlot(form: HTMLFormElement, values: Readonly<KycFields>, locked: readonly string[] = []) {
  const applied: Record<string,string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!value || locked.includes(key)) continue;
    const field = nidSlotField(form, key);
    if (!field || field.value.trim()) continue;
    writeNidSlotField(field, value);
    if (field.value === value) applied[key] = value;
  }
  return applied;
}

export function nidSlotField(form: HTMLFormElement, key: string) {
  const field = form.elements.namedItem(key);
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
      field.matches(":disabled") || field.readOnly || field.closest("[hidden],[aria-hidden=true]") ||
      (field instanceof HTMLInputElement && !["text","date"].includes(field.type))) return null;
  return field;
}

export function writeNidSlotField(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", {bubbles:true}));
  field.dispatchEvent(new Event("change", {bubbles:true}));
}
