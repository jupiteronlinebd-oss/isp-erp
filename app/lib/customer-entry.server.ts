import {
  initialFields,
  initialSections,
  validSections,
  validateLayout,
  type EntryLayout,
} from "./customer-entry";

export async function readEntryLayout(db: D1Database): Promise<EntryLayout> {
  const row = await db
    .prepare(
      "SELECT revision,fields,sections FROM customer_entry_layout WHERE id=1",
    )
    .first<{ revision: number; fields: string; sections: string | null }>();
  if (!row) throw new Error("Customer form settings unavailable");
  const sections =
    row.sections === null ? initialSections : JSON.parse(row.sections);
  if (!validSections(sections))
    throw new Error("Invalid saved customer form sections");
  if (row.revision === 0 && row.fields === "[]")
    return { revision: 0, sections, fields: initialFields };
  const fields: unknown = JSON.parse(row.fields);
  if (!validateLayout(fields, sections))
    throw new Error("Invalid saved customer form settings");
  return { revision: row.revision, sections, fields };
}
export async function saveEntryLayout(db: D1Database, raw: string) {
  let change;
  try {
    change = JSON.parse(raw);
  } catch {
    return { error: "Invalid form settings." };
  }
  if (
    !change ||
    !Number.isSafeInteger(change.revision) ||
    !validSections(change.sections) ||
    !validateLayout(change.fields, change.sections)
  )
    return {
      error:
        "Check field rules and dependencies. A visible field must have its prerequisite fields available.",
    };
  try {
    const result = await db
      .prepare(
        "UPDATE customer_entry_layout SET fields=?,sections=?,revision=revision+1 WHERE id=1 AND revision=?",
      )
      .bind(
        JSON.stringify(change.fields),
        JSON.stringify(change.sections),
        change.revision,
      )
      .run();
    if (!result.meta.changes)
      return {
        error:
          "Another administrator updated the form. Reopen settings to load the latest version.",
      };
    return { saved: true, revision: change.revision + 1 };
  } catch (error) {
    if (String(error).includes("field_has_data"))
      return {
        error:
          "This field contains customer data. Clear its values on the corresponding customer profiles before removing it.",
      };
    throw error;
  }
}
