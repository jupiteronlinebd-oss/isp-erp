import { csvTable, toTable, type Table } from "./client-import";
import { pdfTable, type Word } from "./client-import-pdf";
import { routerExportRows } from "./router-export-import";

export async function readImportFile(
  file: File,
  maxRows: number,
  pdfEnabled: boolean,
  wizard: boolean,
): Promise<Table> {
  const ext = file.name.toLowerCase().split(".").pop();
  if (file.size > 32 * 1024 * 1024)
    throw Error("Choose a file smaller than 32 MiB.");
  if (ext === "csv")
    return csvTable((await file.text()).replace(/^\uFEFF/, ""), maxRows);
  if (ext === "rsc" && wizard) {
    const rows = routerExportRows(await file.text(), maxRows),
      keys = Object.keys(rows[0]);
    return toTable(
      [keys, ...rows.map((r) => keys.map((k) => r[k] ?? ""))],
      maxRows,
    );
  }
  if (ext === "pdf" && pdfEnabled) {
    const pdf = await import("pdfjs-dist");
    pdf.GlobalWorkerOptions.workerSrc = (
      await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
    ).default;
    const task = pdf.getDocument({
      data: await file.arrayBuffer(),
      useSystemFonts: false,
    });
    try {
      const doc = await task.promise,
        pages: Word[][] = [];
      let count = 0;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i),
          view = page.getViewport({ scale: 1 }),
          content = await page.getTextContent();
        const words: Word[] = [];
        for (const item of content.items) {
          if (!("str" in item) || !item.str.trim()) continue;
          const [x, y] = view.convertToViewportPoint(
            item.transform[4],
            item.transform[5],
          );
          words.push({
            text: item.str,
            x,
            y,
            width: item.width,
            height:
              item.height || Math.hypot(item.transform[2], item.transform[3]),
          });
        }
        count += words.length;
        if (count > (maxRows + doc.numPages + 1) * 128)
          throw Error("This PDF exceeds the import limit.");
        pages.push(words);
        page.cleanup();
      }
      return pdfTable(pages, maxRows);
    } finally {
      await task.destroy();
    }
  }
  if (ext !== "xls" && ext !== "xlsx")
    throw Error("Choose one of the supported file formats.");
  const XLSX = await import("xlsx");
  const book = XLSX.read(await file.arrayBuffer(), {
    type: "array",
    cellNF: true,
    cellDates: false,
    sheetRows: maxRows + 2,
  });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.["!ref"]) throw Error("The first worksheet is empty.");
  const range = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
  if (range.e.r - range.s.r > maxRows || range.e.c - range.s.c >= 128)
    throw Error("Worksheet exceeds the configured import limits.");
  const data: string[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const cells: string[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell?.f)
        throw Error(
          "Replace spreadsheet formulas with their values before importing.",
        );
      if (cell?.t === "n" && cell.z && XLSX.SSF.is_date(cell.z)) {
        const d = XLSX.SSF.parse_date_code(cell.v, {
          date1904: !!book.Workbook?.WBProps?.date1904,
        });
        cells.push(
          d
            ? [
                d.y,
                String(d.m).padStart(2, "0"),
                String(d.d).padStart(2, "0"),
              ].join("-")
            : "",
        );
      } else cells.push(cell ? XLSX.utils.format_cell(cell) : "");
    }
    if (cells.some((v) => v.trim())) data.push(cells);
  }
  return toTable(data, maxRows);
}
