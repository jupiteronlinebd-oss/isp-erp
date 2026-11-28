export const entrySections = {
  identity: "Personal Information",
  contact: "Contact Information",
  network: "Network & Product Information",
  service: "Service Information",
};
type DefaultSection = keyof typeof entrySections;
export type EntrySection = DefaultSection | `section_${string}`;
export type SectionDefinition = { id: EntrySection; label: string };
export const initialSections: SectionDefinition[] = Object.entries(
  entrySections,
).map(([id, label]) => ({ id: id as DefaultSection, label }));
export function validSections(
  sections: unknown,
): sections is SectionDefinition[] {
  if (!Array.isArray(sections) || !sections.length || sections.length > 200)
    return false;
  const ids = new Set<string>(),
    labels = new Set<string>();
  for (const item of sections) {
    if (!item || typeof item.id !== "string" || typeof item.label !== "string")
      return false;
    const name = item.label.trim().toLowerCase();
    if (!name || item.label.length > 80 || labels.has(name) || ids.has(item.id))
      return false;
    if (
      !Object.hasOwn(entrySections, item.id) &&
      !/^section_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id)
    )
      return false;
    labels.add(name);
    ids.add(item.id);
  }
  return true;
}
export type EntryRule = "optional" | "required" | "when";
export type EntryKind = "standard" | "text" | "number" | "date" | "textarea";
export type EntryField = {
  id: string;
  label: string;
  section: EntrySection;
  kind: EntryKind;
  hidden: boolean;
  rule: EntryRule;
  source: string;
  equals: string;
};
export type EntryLayout = {
  revision: number;
  sections: SectionDefinition[];
  fields: EntryField[];
};
export const conditionSources = [
  "protocol_type",
  "connection_type",
  "client_type",
  "billing_status",
];
export const customKinds = ["text", "textarea", "number", "date"] as const;
const catalog: Record<DefaultSection, Record<string, string>> = {
  identity: {
    name: "Full Name (English)",
    name_bn: "নাম (বাংলা)",
    father_name: "Father’s Name",
    mother_name: "Mother’s Name",
    gender: "Gender",
    date_of_birth: "Date of Birth",
    occupation: "Occupation",
    nid_number: "NID / Passport / Birth Cert No.",
    registration_form_no: "Registration Form No.",
    customer_photo: "Profile Photo",
    registration_form_photo: "Registration Form Photo",
    nid_photo: "NID Front",
    nid_back_photo: "NID Back",
    special_note: "Remarks / Special Note",
  },
  contact: {
    mobile_number: "Mobile Number",
    phone: "Phone Number",
    email: "Email Address",
    district: "District",
    upazila: "Upazila / Thana",
    road_number: "Road Number",
    house_number: "House Number",
    present_address: "Present Address",
    permanent_address: "Permanent Address",
    facebook_url: "Facebook URL",
    linkedin_url: "LinkedIn URL",
    twitter_url: "Twitter URL",
    ekyc: "Smart KYC",
    location: "Customer Location",
  },
  network: {
    package_server: "Server",
    protocol_type: "Protocol Type",
    zone: "Zone",
    sub_zone: "Sub Zone",
    box_id: "Box",
    connection_type: "Connection Type",
    cable_requirement_m: "Cable Requirement (Meter)",
    fiber_code: "Fiber Code",
    core_number: "Number of Core",
    core_color: "Core Color",
    device_type: "Device",
    device_serial: "Device MAC / Serial No.",
    vendor: "Vendor",
    purchase_date: "Purchase Date",
  },
  service: {
    client_code: "Client Code",
    package_id: "Package",
    monthly_bill_override: "Monthly Bill",
    mikrotik_profile: "MikroTik / RADIUS Profile",
    client_type: "Client Type",
    billing_status: "Billing Status",
    username: "Username / IP",
    pppoe_secret: "PPPoE Password",
    connection_date: "Joining Date",
    billing_start_month: "Billing Start Month",
    expire_date: "Expire Date",
    billing_day: "Monthly Billing Day",
    reference_by: "Reference By",
    connected_by: "Connected By",
    assigned_to: "Assign To",
    affiliate_id: "Affiliator (ID)",
    is_vip: "VIP Client",
    greeting: "Greeting SMS",
  },
};
const defaults = new Set(
  "name mobile_number protocol_type zone connection_type client_code package_id monthly_bill_override client_type billing_status connection_date billing_start_month expire_date".split(
    " ",
  ),
);
const pppoeDefaults = new Set([
  "mikrotik_profile",
  "package_server",
  "username",
  "pppoe_secret",
]);
export const essential = new Set(["name", "mobile_number", "package_id"]);
export const displayOnly = new Set([
  "location",
  "ekyc",
  "greeting",
  "monthly_bill_override",
]);
export const initialFields: EntryField[] = Object.entries(catalog).flatMap(
  ([section, items]) =>
    Object.entries(items).map(([id, label]) => ({
      id,
      label,
      section: section as EntrySection,
      kind: "standard" as const,
      hidden: false,
      rule: defaults.has(id)
        ? "required"
        : pppoeDefaults.has(id)
          ? "when"
          : "optional",
      source: pppoeDefaults.has(id) ? "protocol_type" : "",
      equals: pppoeDefaults.has(id) ? "pppoe" : "",
    })),
);
// Display only: retain the approved KYC block placement, then put Remarks
// directly after Registration Form No. without changing any saved layout.
export function visibleEntryFields(fields: readonly EntryField[], section: EntrySection): EntryField[] {
  const visible = fields.filter(f => f.section === section && !f.hidden);
  const note = fields.find(f => f.id === "special_note" && !f.hidden);
  if (!note) return visible;
  const kyc = fields.find(f => f.id === "ekyc" && !f.hidden);
  const ordered = kyc ? visible.filter(f => f.id !== "ekyc") : visible;
  if (kyc && note.section === section) ordered.splice(ordered.indexOf(note), 0, kyc);
  const registration = fields.find(f => f.id === "registration_form_no" && !f.hidden);
  if (!registration) return ordered;
  const paired = ordered.filter(f => f.id !== "special_note");
  if (registration.section === section) paired.splice(paired.indexOf(registration) + 1, 0, note);
  return paired;
}

export function entryRequired(
  field: EntryField,
  values: Record<string, string>,
) {
  if (field.hidden) return false;
  if (
    ["username", "pppoe_secret"].includes(field.id) &&
    values.protocol_type === "pppoe"
  )
    return true;
  return (
    field.rule === "required" ||
    (field.rule === "when" && values[field.source] === field.equals)
  );
}
export function validateLayout(
  value: unknown,
  sections: SectionDefinition[] = initialSections,
): value is EntryField[] {
  if (!validSections(sections)) return false;
  const sectionIds = new Set(sections.map((s) => s.id));
  if (!Array.isArray(value) || value.length > 200) return false;
  const ids = new Set<string>();
  for (const f of value) {
    if (
      !f ||
      typeof f.id !== "string" ||
      ids.has(f.id) ||
      typeof f.label !== "string" ||
      !f.label.trim() ||
      f.label.length > 80 ||
      !sectionIds.has(f.section) ||
      typeof f.hidden !== "boolean" ||
      !["required", "optional", "when"].includes(f.rule) ||
      typeof f.source !== "string" ||
      typeof f.equals !== "string"
    )
      return false;
    const standard = initialFields.find((x) => x.id === f.id);
    if (
      standard
        ? f.kind !== "standard"
        : !/^custom_[0-9a-f-]{36}$/.test(f.id) || !customKinds.includes(f.kind)
    )
      return false;
    if (essential.has(f.id) && (f.hidden || f.rule !== "required"))
      return false;
    if (displayOnly.has(f.id) && f.rule !== standard?.rule) return false;
    if (
      f.rule === "when" &&
      (!conditionSources.includes(f.source) ||
        f.source === f.id ||
        !f.equals.trim() ||
        f.equals.length > 100)
    )
      return false;
    ids.add(f.id);
  }
  if (!initialFields.every((f) => ids.has(f.id))) return false;
  const visible = new Set(value.filter((f) => !f.hidden).map((f) => f.id));
  if (
    value.some((f) => !f.hidden && f.rule === "when" && !visible.has(f.source))
  )
    return false;
  if (
    visible.has("protocol_type") &&
    (!visible.has("username") || !visible.has("pppoe_secret"))
  )
    return false;
  if (
    (visible.has("box_id") && !visible.has("sub_zone")) ||
    (visible.has("sub_zone") && !visible.has("zone"))
  )
    return false;
  return true;
}
export function customValueError(field: EntryField, value: string) {
  if (value.length > (field.kind === "textarea" ? 4000 : 400))
    return "This value is too long.";
  if (
    value &&
    field.kind === "number" &&
    (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) ||
      !Number.isFinite(Number(value)))
  )
    return "Enter a valid number.";
  if (
    value &&
    field.kind === "date" &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value)
  )
    return "Enter a valid date.";
  return "";
}
