export type LineRange = { before: number; removed: number; after: number; added: number };

// Return line positions only. Exported configuration text can contain credentials.
export function configLineDiff(before: string, after: string) {
  const ranges: LineRange[] = [];
  if (before === after) return { identical: true, ranges, total: 0, detailLimited: false };
  const lineLimit = 32000;
  function lines(text: string) {
    const result: string[] = [];
    let start = 0;
    while (start < text.length) {
      if (result.length === lineLimit) return null;
      const end = text.indexOf("\n", start);
      const next = end < 0 ? text.length : end + 1;
      result.push(text.slice(start, next));
      start = next;
    }
    return result;
  }
  const left = lines(before), right = lines(after);
  if (!left || !right) return { identical: false, ranges, total: null, detailLimited: true };
  const positions = new Map<string, number>();
  right.forEach((line, i) => positions.set(line, positions.has(line) ? -1 : i));
  let i = 0, j = 0, total = 0;
  function changed(endLeft: number, endRight: number) {
    total++;
    if (ranges.length < 100) ranges.push({ before: i + 1, removed: endLeft - i, after: j + 1, added: endRight - j });
    i = endLeft;
    j = endRight;
  }
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { i++; j++; continue; }
    let anchor = i;
    while (anchor < left.length && (positions.get(left[anchor]) ?? -1) < j) anchor++;
    if (anchor === left.length) {
      // Repeated trailing lines still form an unchanged suffix.
      let a = left.length, b = right.length;
      while (a > i && b > j && left[a - 1] === right[b - 1]) { a--; b--; }
      changed(a, b);
      i = left.length; j = right.length;
    } else {
      changed(anchor, positions.get(left[anchor])!);
    }
  }
  if (i < left.length || j < right.length) changed(left.length, right.length);
  return { identical: false, ranges, total, detailLimited: total > ranges.length };
}
