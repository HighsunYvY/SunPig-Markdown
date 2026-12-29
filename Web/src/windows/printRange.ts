// UI page numbers are physical sheets. Roman and decimal labels can repeat.
export function requestedPages(spec: string, total: number) {
  if (!Number.isSafeInteger(total) || total < 1) return [];
  if (!spec.trim()) return Array.from({length: total}, (_, i) => i);
  const pages = new Set<number>();
  const normalized = spec.replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10));
  for (const term of normalized.split(/[,，、]/)) {
    const match = /^\s*(\d+)\s*(?:[-－–—至]\s*(\d+)\s*)?$/.exec(term);
    if (!match) return [];
    const first = Number(match[1]), last = Number(match[2] ?? match[1]);
    if (first < 1 || last < first || last > total) return [];
    for (let n = first; n <= last; n++) pages.add(n - 1);
  }
  return [...pages].sort((a, b) => a - b);
}
