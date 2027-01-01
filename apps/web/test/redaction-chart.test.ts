import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import benchmarks from '../src/data/redaction-benchmarks.json';

const article = new URL('../../../packages/content/articles/context-redaction-on-cpu.mdx', import.meta.url);

function parseTable(headerPrefix: string): string[][] {
  const text = readFileSync(article, 'utf8');
  const start = text.indexOf(headerPrefix);
  if (start === -1) throw new Error(`Missing table header: ${headerPrefix}`);
  const lines = text.slice(start).split('\n');
  const rows: string[][] = [];
  for (let i = 2; i < lines.length; i += 1) {
    if (!lines[i].startsWith('|')) break;
    rows.push(
      lines[i]
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.replace(/[`*,]/g, '').trim()),
    );
  }
  return rows;
}

const pct = (value: string) => (value === '—' ? null : Number(value.replace('%', '')));

describe('redaction chart data', () => {
  it('matches the Track B recall table row for row', () => {
    const rows = parseTable('| Track B model (`<32-char` spans, M5 Max 1-thread) |');
    const byName = new Map(rows.map((cells) => [cells[0], cells]));
    for (const model of benchmarks.trackBShortSpan.models) {
      const match = [...byName.entries()].find(([name]) => name.startsWith(model.model.split(' (')[0]));
      expect(match, `row for ${model.model}`).toBeDefined();
      const cells = match![1];
      expect(pct(cells[2])).toBe(model.sameGenUnseenRecall);
      expect(pct(cells[3])).toBe(model.foreignRecall);
      expect(pct(cells[4])).toBe(model.foreignUnseenRecall);
      expect(pct(cells[5])).toBe(model.foreignExactMatch);
      expect(pct(cells[6])).toBe(model.foreignBenignFp);
    }
  });

  it('matches the Arm vs x86 parity table row for row', () => {
    const rows = parseTable('| `tract-onnx` Arm vs x86 (`1,020` windows / `219,812` tokens) |');
    expect(rows).toHaveLength(benchmarks.productionEttin32m.crossArchParity.arms.length);
    for (let i = 0; i < rows.length; i += 1) {
      const cells = rows[i];
      const arm = benchmarks.productionEttin32m.crossArchParity.arms[i];
      expect(Number(cells[1])).toBeCloseTo(arm.medianDiff, 15);
      expect(Number(cells[2])).toBeCloseTo(arm.p999Diff, 10);
      expect(Number(cells[3])).toBeCloseTo(arm.maxDiff, 10);
      expect(Number(cells[4])).toBe(arm.flips005);
      expect(Number(cells[5])).toBe(arm.flips02);
      expect(Number(cells[6])).toBe(arm.flips03);
    }
  });
});
