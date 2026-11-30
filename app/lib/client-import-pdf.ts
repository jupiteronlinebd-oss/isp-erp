import {
  clean,
  detectField,
  headerKey,
  scannedPdfError,
  toTable,
  type Table,
} from "./client-import";
export type Word = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
type Cell = { text: string; x: number; end: number };
function cells(words: Word[]): Cell[] {
  const out: Cell[] = [];
  for (const w of words.slice().sort((a, b) => a.x - b.x)) {
    const prev = out.at(-1);
    if (prev && w.x - prev.end < Math.max(2, w.height * 0.52)) {
      const gap = w.x - prev.end;
      prev.text += (gap > w.height * 0.12 ? " " : "") + w.text;
      prev.end = Math.max(prev.end, w.x + w.width);
    } else out.push({ text: w.text, x: w.x, end: w.x + w.width });
  }
  return out;
}
function lines(words: Word[]) {
  const groups: { y: number; height: number; words: Word[] }[] = [];
  for (const w of words
    .filter((v) => v.text.trim())
    .sort((a, b) => a.y - b.y || a.x - b.x)) {
    const g = groups.at(-1);
    if (
      g &&
      Math.abs(g.y - w.y) <= Math.max(1, Math.min(w.height, g.height) * 0.38)
    )
      g.words.push(w);
    else groups.push({ y: w.y, height: w.height, words: [w] });
  }
  return groups.map((g) => cells(g.words));
}
export function pdfTable(pages: Word[][], limit: number): Table {
  if (!pages.some((p) => p.some((w) => w.text.trim())))
    throw Error(scannedPdfError);
  const records: string[][] = [];
  let headers: string[] = [],
    starts: number[] = [];
  for (const page of pages) {
    const rows = lines(page);
    const headerIndex = headers.length
      ? rows.findIndex(
          (r) =>
            r.length === headers.length &&
            r.every((c, j) => headerKey(c.text) === headerKey(headers[j])),
        )
      : rows.findIndex(
          (r) =>
            r.filter((c) => detectField(c.text)).length >= 2 ||
            (r.length === 1 && !!detectField(r[0].text)),
        );
    const start = headers.length
      ? 0
      : headerIndex >= 0
        ? headerIndex
        : rows.findIndex((r) => r.length >= 2);
    if (start < 0) continue;
    for (let i = start; i < rows.length; i++) {
      const row = rows[i],
        names = row.map((c) => clean(c.text));
      if (!headers.length) {
        headers = names;
        starts = row.map((c) => c.x);
        continue;
      }
      if (
        names.length === headers.length &&
        names.every((n, j) => headerKey(n) === headerKey(headers[j]))
      ) {
        starts = row.map((c) => c.x);
        continue;
      }
      if (headerIndex >= 0 && i < headerIndex) continue;
      if (
        names.length === 1 &&
        /^(?:page\s+\d+(?:\s*(?:of|\/)\s*\d+)?|\d+\s*\/\s*\d+)$/i.test(names[0])
      )
        continue;
      const values = Array<string>(headers.length).fill("");
      for (const c of row) {
        let column = 0;
        // Use header starts as column boundaries. A right-aligned amount may start
        // left of its header but its right edge still falls in the correct column.
        for (let j = 1; j < starts.length; j++)
          if (
            c.x >= starts[j] - 2 ||
            (c.end >= starts[j] && c.x > (starts[j - 1] + starts[j]) / 2)
          )
            column = j;
        values[column] += (values[column] ? " " : "") + c.text;
      }
      records.push(values);
      if (records.length > limit)
        throw Error("This file exceeds the configured row limit.");
    }
  }
  return toTable([headers, ...records], limit);
}
