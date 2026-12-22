import RerankerCostChart from './RerankerCostChart.astro';

/** An article's key chart, by slug. The homepage shows it while that article is the latest;
 *  an article without one leads with its words alone. */
export const LEAD_FIGURES: Partial<Record<string, typeof RerankerCostChart>> = {
  'decision-model-rerankers': RerankerCostChart,
};
