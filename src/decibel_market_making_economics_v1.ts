export const DECIBEL_MARKET_MAKING_ECONOMICS_V1 = 'DECIBEL_MARKET_MAKING_ECONOMICS_V1' as const;

export type decibel_bbo_observation_v1 = Readonly<{
  timestamp: number;
  bestBid: number;
  bestAsk: number;
}>;

export function getDecibelPercentileV1(values: readonly number[], quantile: number): number {
  if (values.length === 0 || !(quantile >= 0 && quantile <= 1))
    throw new Error('DECIBEL_PERCENTILE_INPUT_INVALID');
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(quantile * sorted.length) - 1)]!;
}
