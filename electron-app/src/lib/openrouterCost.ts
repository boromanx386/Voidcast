/** The price fields of an OpenRouter `usage` object (OpenRouter credits, priced in USD). */
export type OpenRouterCostFields = {
  cost?: unknown
  is_byok?: unknown
  cost_details?: { upstream_inference_cost?: unknown }
}

/**
 * What one OpenRouter request cost in USD, from `usage.cost`. With a user's own provider key
 * `cost` is only OpenRouter's fee, so the provider's price is added. Undefined when the
 * response has no cost: the UI then shows none rather than a guess.
 */
export function openRouterCost(usage: OpenRouterCostFields | undefined): number | undefined {
  const cost = usage?.cost
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) return undefined
  const upstream = usage?.cost_details?.upstream_inference_cost
  return usage?.is_byok === true && typeof upstream === 'number' && Number.isFinite(upstream)
    ? cost + upstream
    : cost
}

/** "$1.24" | "$0.0123" | "<$0.0001": four decimals below a dollar, where most turns land. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.0001) return '<$0.0001'
  return `$${usd.toFixed(usd >= 1 ? 2 : 4)}`
}
