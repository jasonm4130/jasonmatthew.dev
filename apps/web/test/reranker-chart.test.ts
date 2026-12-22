import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ARMS, BASELINE } from '@data/reranker-benchmark';

const article = new URL('../../../packages/content/articles/decision-model-rerankers.mdx', import.meta.url);

/** The macro-average leaderboard, as [model, kind, nDCG, cost] per row. */
function leaderboard() {
  const section = readFileSync(article, 'utf8').split('### Macro-average leaderboard')[1].split('\n###')[0];
  return section
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .map((line) =>
      line
        .replace(/[`*%$]/g, '')
        .split('|')
        .slice(1, -1),
    )
    .map((cells) => cells.map((cell) => cell.trim()))
    .map((cells) => [cells[0], cells[1], Number(cells[2]), Number(cells.at(-1))]);
}

describe('reranker chart data', () => {
  it("matches the article's leaderboard row for row", () => {
    const rows = leaderboard();
    expect(rows).toHaveLength(16);
    expect(ARMS.map((arm) => [arm.model, arm.kind, arm.ndcg, arm.cost])).toEqual(
      rows.filter(([, kind]) => kind !== 'baseline'),
    );
    expect(rows.find(([, kind]) => kind === 'baseline')?.slice(0, 3)).toEqual([
      BASELINE.model,
      'baseline',
      BASELINE.ndcg,
    ]);
  });
});
