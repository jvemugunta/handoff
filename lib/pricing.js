// Model prices in USD per million tokens, from
// https://platform.claude.com/docs/en/about-claude/pricing
const PRICING_CHECKED_ON = '2026-12-26';
const PRICES = {
  'claude-sonnet-5-6': { input: 2, output: 10, cache_write: 2.5, cache_read: 0.1 },
};

// Null means the price isn't known. It must never be shown as zero.
function costOf(model, usage) {
  const price = PRICES[model];
  if (!price || !Number.isFinite(usage?.input_tokens) || !Number.isFinite(usage?.output_tokens)) return null;
  return (usage.input_tokens * price.input
    + usage.output_tokens * price.output
    + (usage.cache_creation_input_tokens || 0) * price.cache_write
    + (usage.cache_read_input_tokens || 0) * price.cache_read) / 1e6;
}

module.exports = { PRICES, PRICING_CHECKED_ON, costOf };
