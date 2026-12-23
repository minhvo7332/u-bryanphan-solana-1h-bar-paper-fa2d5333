// Debug: count order decisions by client_id prefix over the full dev window.
import { loadDataset, SYMBOLS } from './dataset.ts';
import { replay } from './fill.ts';
import { createStrategy, DEFAULT_PARAMS } from '../strategy.ts';

const kitDir = process.argv[2];
const paramsJson = process.argv[3];
const series = loadDataset(kitDir);
const counts: Record<string, number> = {};
const strat = createStrategy(paramsJson ? { ...DEFAULT_PARAMS, ...(JSON.parse(paramsJson) as Partial<typeof DEFAULT_PARAMS>) } : DEFAULT_PARAMS);
const wrapped = (state: Parameters<typeof strat>[0]) => {
  const orders = strat(state);
  for (const o of orders) {
    const k = (o.client_id ?? '').split('-')[0];
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return orders;
};
let decided = 0;
const counting = (state: Parameters<typeof strat>[0]) => {
  const o = wrapped(state);
  decided += o.length;
  return o;
};
const r = replay(series, SYMBOLS, counting, 0, 136);
console.log('total decisions:', decided);
console.log('order decisions by prefix:', counts);
console.log('fills:', r.fills, 'trades:', r.trades, 'pnl $:', Number(r.pnl) / 1e6);
console.log('per-symbol pnl $:', [...r.perSymbolPnl.entries()].map(([s, v]) => `${s}:${(Number(v) / 1e6).toFixed(2)}`).join(' '));
console.log('per-symbol trades:', [...r.perSymbolTrades.entries()].map(([s, v]) => `${s}:${v}`).join(' '));
