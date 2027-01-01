import RerankerCostChart from './RerankerCostChart.astro';
import SmallModelGeneralizationChart from './SmallModelGeneralizationChart.astro';

/** An article's key chart, by slug. The homepage shows it while that article is the latest;
 *  an article without one leads with its words alone. */
export const LEAD_FIGURES: Partial<Record<string, typeof RerankerCostChart | typeof SmallModelGeneralizationChart>> = {
  'decision-model-rerankers': RerankerCostChart,
  'context-redaction-on-cpu': SmallModelGeneralizationChart,
};
