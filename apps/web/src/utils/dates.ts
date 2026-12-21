/** "02 Jun" — the short date on stream and thread rows. */
export const shortDate = (d: Date) => d.toLocaleDateString('en-AU', { day: '2-digit', month: 'short' });

/** The span a set of entries covers: "Jun 2026", "Apr–Jun 2026" or "2025–2026". */
export function dateRange(entries: { publishDate: Date }[]): string {
  if (!entries.length) return '';
  const times = entries.map((e) => e.publishDate.getTime());
  const min = new Date(Math.min(...times));
  const max = new Date(Math.max(...times));
  const mo = (d: Date) => d.toLocaleDateString('en-AU', { month: 'short' });
  if (min.getFullYear() !== max.getFullYear()) return `${min.getFullYear()}–${max.getFullYear()}`;
  return min.getMonth() === max.getMonth()
    ? `${mo(max)} ${max.getFullYear()}`
    : `${mo(min)}–${mo(max)} ${max.getFullYear()}`;
}
