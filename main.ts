// SOL Hourly DP + Causal Dip-Ladder v1 — the live engine is strategy.ts;
// this file only speaks the bars-replay/v1 wire through the kit SDK.
import { runBars, type BarsState } from './vendor/makefun-bars.ts';
import { createStrategy, DEFAULT_PARAMS, type StratState } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBars({
  onBatch(state: BarsState) {
    // BarsState carries every field the strategy reads (hello, seq,
    // warmingUp, cash, equity, positions, latest); pass it through as-is.
    return strategy(state as unknown as StratState);
  },
});
