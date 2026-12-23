// Exact-DP dev schedule: the hindsight-optimal trade schedule over the known
// 136-bar dev window, computed with the harness's EXACT fill math (fees,
// slippage, constant-product impact, sequential pool, max-slippage rejects).
// It is the ceiling the causal live engine is calibrated against — never
// traded live (it sees the future). Per symbol, independent $1,428 budget
// (7 x $1,428 = $9,996 of the $10,000 capital); position state is the
// position's value at the current close on a $5 grid; trades are capped at
// $150/bar/symbol, the same discipline the live engine uses (one $156 slice).
import { writeFileSync } from 'node:fs';
import { loadDataset, SYMBOLS } from './dataset.ts';
import { buyFill, sellFill, valueOf, type Bar, type Scales } from './fill.ts';
import { fmtUsd } from './sim.ts';

const FEE_BPS = 10n;
const SLIP_BPS = 5n;
const BUDGET = 1_428_000_000n; // $1,428 per symbol
const GRID = 5_000_000n; // $5 value grid
const MAX_SLICES = 400; // $2,000 max position after a buy (20% of capital, under the 25% cap)
const HARD_MAX = 800; // $4,000: a held position may appreciate past the buy cap; it is never topped up there
const MAX_TRADE_SLICES = 30; // $150 per bar per symbol
const MAX_SLIP = 500n; // the live engine's max_slippage_bps
const MIN_NOTIONAL = 1_000_000n;

interface Choice {
  from: number;
  d: number; // intended slice delta (+ buy, - sell)
  notional: bigint; // buy notional, or sell proceeds are recorded separately
  qtyDelta: bigint;
  price: bigint;
  cash: bigint;
}

function qtyFromValue(valueMicro: bigint, close: bigint, s: Scales): bigint {
  // qty with value(qty, close) == valueMicro, rounded to nearest (error < 1 qty unit).
  const num = 2n * valueMicro * 10n ** BigInt(s.qty_scale + s.price_scale);
  const den = 2n * close * 10n ** BigInt(s.quote_scale);
  return (num + den / 2n) / den;
}

function dpSymbol(bars: Bar[], s: Scales): { ceiling: bigint; schedule: unknown[]; trades: number } {
  const n = bars.length;
  const closes = bars.map((b) => b.c);
  const opens = bars.map((b) => b.o);
  const bps = { fee_bps: FEE_BPS, slippage_bps: SLIP_BPS };
  // V[k][state] = max cash at bar k holding `state` $5-slices of value at close_k.
  let V: (bigint | null)[] = new Array(HARD_MAX + 1).fill(null);
  V[0] = BUDGET;
  const choices: Map<number, Choice>[] = [];
  for (let k = 0; k < n - 1; k++) {
    const next: (bigint | null)[] = new Array(HARD_MAX + 1).fill(null);
    const choiceK = new Map<number, Choice>();
    const closeK = closes[k];
    const openNext = opens[k + 1];
    const depthNext = bars[k + 1].o_depth;
    const closeNext = closes[k + 1];
    for (let st = 0; st <= HARD_MAX; st++) {
      const cash = V[st];
      if (cash === null) continue;
      const qtyHeld = qtyFromValue(BigInt(st) * GRID, closeK, s);
      const maxSell = Math.min(st, MAX_TRADE_SLICES);
      for (let d = -maxSell; d <= MAX_TRADE_SLICES; d++) {
        if (d === 0) {
          // Hold: no trade; value re-marks at the next close.
          const v2 = valueOf(qtyHeld, closeNext, s);
          const st2 = Number((v2 + GRID / 2n) / GRID);
          if (st2 > HARD_MAX) continue; // unreachable on this window
          if (next[st2] === null || cash > next[st2]!) {
            next[st2] = cash;
            choiceK.set(st2, { from: st, d: 0, notional: 0n, qtyDelta: 0n, price: 0n, cash });
          }
          continue;
        }
        if (d > 0) {
          const notional = BigInt(d) * GRID;
          if (notional < MIN_NOTIONAL || notional > cash) continue;
          const fill = buyFill(notional, openNext, depthNext, bps, s);
          if (fill.price * 10_000n > closeK * (10_000n + MAX_SLIP)) continue; // max_slippage
          if (fill.qty === 0n) continue;
          const qty2 = qtyHeld + fill.qty;
          const v2 = valueOf(qty2, closeNext, s);
          const st2 = Number((v2 + GRID / 2n) / GRID);
          if (st2 > MAX_SLICES) continue;
          const cash2 = cash - notional;
          if (next[st2] === null || cash2 > next[st2]!) {
            next[st2] = cash2;
            choiceK.set(st2, { from: st, d, notional, qtyDelta: fill.qty, price: fill.price, cash: cash2 });
          }
        } else {
          const sellQty = qtyFromValue(BigInt(-d) * GRID, closeK, s);
          if (sellQty === 0n || sellQty > qtyHeld) continue;
          const fill = sellFill(sellQty, openNext, depthNext, bps, s);
          if (fill.price * 10_000n < closeK * (10_000n - MAX_SLIP)) continue; // max_slippage
          const qty2 = qtyHeld - sellQty;
          const v2 = valueOf(qty2, closeNext, s);
          const st2 = Number((v2 + GRID / 2n) / GRID);
          if (st2 > HARD_MAX) continue;
          const cash2 = cash + fill.proceeds;
          if (next[st2] === null || cash2 > next[st2]!) {
            next[st2] = cash2;
            choiceK.set(st2, { from: st, d, notional: fill.proceeds, qtyDelta: sellQty, price: fill.price, cash: cash2 });
          }
        }
      }
    }
    choices.push(choiceK);
    V = next;
  }
  // Flatten at the last close against c_depth.
  const lastBar = bars[n - 1];
  let best = -1n;
  let bestState = -1;
  for (let st = 0; st <= HARD_MAX; st++) {
    const cash = V[st];
    if (cash === null) continue;
    const qty = qtyFromValue(BigInt(st) * GRID, closes[n - 1], s);
    let total = cash;
    if (qty > 0n) {
      const flat = sellFill(qty, closes[n - 1], lastBar.c_depth, bps, s);
      total = cash + flat.proceeds;
    }
    if (total > best) {
      best = total;
      bestState = st;
    }
  }
  // Backtrack the schedule.
  const schedule: unknown[] = [];
  let st = bestState;
  for (let k = n - 2; k >= 0; k--) {
    const ch = choices[k].get(st);
    if (!ch) break;
    if (ch.d !== 0) {
      schedule.unshift({
        bar: k + 1,
        side: ch.d > 0 ? 'buy' : 'sell',
        notional_quote_units: ch.notional.toString(),
        qty: ch.qtyDelta.toString(),
        price: ch.price.toString(),
      });
    }
    st = ch.from;
  }
  return { ceiling: best - BUDGET, schedule, trades: schedule.length };
}

function main(): void {
  const kitDir = process.argv[2];
  if (!kitDir) {
    console.error('usage: node --experimental-strip-types research/dp.ts <kit-dir>');
    process.exit(1);
  }
  const series = loadDataset(kitDir);
  const out: Record<string, unknown> = {};
  let total = 0n;
  for (const sym of SYMBOLS) {
    const s: Scales = { quote_scale: 6, price_scale: sym.price_scale, qty_scale: sym.qty_scale };
    const r = dpSymbol(series.get(sym.symbol)!, s);
    out[sym.symbol] = { ceiling_micro_usdc: r.ceiling.toString(), trades: r.trades, schedule: r.schedule };
    total += r.ceiling;
    console.log(`${sym.symbol}  ceiling=${fmtUsd(r.ceiling)} trades=${r.trades}`);
  }
  console.log(`TOTAL DP ceiling=${fmtUsd(total)} (7 x $1,428 budgets, $150/bar/symbol cap, $5 value grid)`);
  out['_total'] = { ceiling_micro_usdc: total.toString(), budget_per_symbol_micro_usdc: BUDGET.toString() };
  writeFileSync('research/dp_schedule.json', JSON.stringify(out, null, 1));
  console.log('wrote research/dp_schedule.json');
}

main();
