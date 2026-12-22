// The leaderboard behind "Decision Models as Single-Call RAG Rerankers", for the chart in the
// article and on the homepage. test/reranker-chart.test.ts holds it to the article's table.

export interface RerankerArm {
  /** The model exactly as the article's table names it. */
  model: string;
  kind: 'decision' | 'rerank';
  /** Macro nDCG@10 over the four corpora, in percent. */
  ndcg: number;
  /** Average US dollars per 1,000 queries. */
  cost: number;
  /** Set on the arms worth naming on the plot; the rest are named on hover and in the table. */
  label?: { text: string; side: 'right' | 'above' | 'below' | 'below-end'; minor?: boolean };
}

/** Plain hybrid RRF, no second stage: the line every reranker has to beat. */
export const BASELINE = { model: 'none (RRF k=15)', ndcg: 53.36 };

export const ARMS: RerankerArm[] = [
  {
    model: 'typesafe/jev-1.16 (batched)',
    kind: 'decision',
    ndcg: 60.72,
    cost: 0.109,
    label: { text: 'jev-1.16', side: 'above' },
  },
  {
    model: 'mongodb/rerank-3',
    kind: 'rerank',
    ndcg: 60.17,
    cost: 0.194,
    label: { text: 'rerank-3, $0.194', side: 'right' },
  },
  {
    model: 'perplexity/pplx-decider-v1.3:free',
    kind: 'decision',
    ndcg: 60.11,
    cost: 0,
    label: { text: 'pplx-decider', side: 'above' },
  },
  {
    model: 'celeris/celeris-1.1-decision',
    kind: 'decision',
    ndcg: 59.59,
    cost: 0.018,
    label: { text: 'celeris-1.1, $0.018', side: 'below' },
  },
  { model: 'liquid/d1.3', kind: 'decision', ndcg: 59.36, cost: 0.094 },
  { model: 'cohere/rerank-5-pro', kind: 'rerank', ndcg: 59.05, cost: 0.185 },
  { model: 'openai/gpt-6-luna-decisions', kind: 'decision', ndcg: 58.83, cost: 0.593 },
  { model: 'qwen/qwen3-reranker-8b', kind: 'rerank', ndcg: 58.68, cost: 1.072 },
  {
    model: '@cf/cloudflare/clef-2 (CF)',
    kind: 'decision',
    ndcg: 58.59,
    cost: 1.4,
    label: { text: 'clef-2, $1.40', side: 'below-end' },
  },
  { model: 'typesafe/jev-1.16 (pointwise 20x)', kind: 'decision', ndcg: 58.43, cost: 0.226 },
  { model: 'cohere/rerank-5-fast', kind: 'rerank', ndcg: 58.39, cost: 0.079 },
  { model: 'microsoft-decision-1.1 (pointwise 20x)', kind: 'decision', ndcg: 58.01, cost: 0.222 },
  {
    model: 'cloudflare/clef-flash (OR)',
    kind: 'decision',
    ndcg: 54.52,
    cost: 0.221,
    label: { text: 'clef-flash', side: 'right', minor: true },
  },
  {
    model: '@cf/baai/bge-reranker-base',
    kind: 'rerank',
    ndcg: 51.43,
    cost: 0.046,
    label: { text: 'bge-reranker-base', side: 'below' },
  },
  {
    model: 'microsoft-decision-1.1 (batched)',
    kind: 'decision',
    ndcg: 48.05,
    cost: 0.19,
    label: { text: 'microsoft-decision-1.1', side: 'above', minor: true },
  },
];
