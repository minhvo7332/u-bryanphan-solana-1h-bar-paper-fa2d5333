// Exact port of the bars-replay/v1 fill math, implemented from the market-model
// formulas documented in the kit (buy/sell price, constant-product pool hops,
// fee/slippage, decision checks, end flatten). All money is bigint; every
// division truncates toward zero (non-negative values, so floor == truncate).
// Used ONLY for offline research (walk-forward + DP ceiling). The entry itself
// (main.ts) runs the same strategy through the kit SDK and is graded by the
// real harness; this file must reproduce the harness's full-dev score exactly.

export const BPS = 10_000n;

export function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export interface Scales {
  quote_scale: number;
  price_scale: number;
  qty_scale: number;
}

/** Value of qty at price: qty * price * 10^quote / 10^(qty+price). */
export function valueOf(qty: bigint, price: bigint, s: Scales): bigint {
  return (qty * price * 10n ** BigInt(s.quote_scale)) / 10n ** BigInt(s.qty_scale + s.price_scale);
}

/**
 * One symbol's constant-product pool at one open (or a flatten's close).
 * yn/yd is the equivalent single-pool depth D; kn/kd is D^2, kept across
 * fills (the pool walks its curve; D itself moves via yn).
 */
export class Pool {
  readonly yn: bigint;
  readonly yd: bigint;
  readonly kn: bigint;
  readonly kd: bigint;
  readonly unit: bigint;

  private constructor(yn: bigint, yd: bigint, kn: bigint, kd: bigint, unit: bigint) {
    const g = gcd(yn, yd);
    this.yn = yn / g;
    this.yd = yd / g;
    this.kn = kn;
    this.kd = kd;
    this.unit = unit;
  }

  /** A pool no fill has touched: hops in series with these depths (USDC raw units). */
  static of(depth: readonly bigint[], quoteScale: number): Pool {
    const d = depth.map((x) => x * 10n ** BigInt(quoteScale));
    const prod = d.reduce((p, x) => p * x, 1n);
    const sum = d
      .map((_, i) => d.reduce((p, x, j) => (j === i ? p : p * x), 1n))
      .reduce((s, x) => s + x, 0n);
    const g = gcd(prod, sum);
    return new Pool(prod / g, sum / g, (prod / g) ** 2n, (sum / g) ** 2n, 10n ** 6n);
  }

  /** A buy spending `spend` quote units: factor num/den over the reference, pool after. */
  buy(spend: bigint): { num: bigint; den: bigint; after: Pool } {
    const yn2 = this.yn + spend * this.unit * this.yd;
    return {
      num: this.yn * yn2 * this.kd,
      den: this.yd * this.yd * this.kn,
      after: new Pool(yn2, this.yd, this.kn, this.kd, this.unit),
    };
  }

  /** A sell of asset worth `value` quote units at the reference: factor, pool after. */
  sell(value: bigint): { num: bigint; den: bigint; after: Pool } {
    const t = this.kn * this.yd + value * this.unit * this.yn * this.kd;
    return {
      num: t * this.yd,
      den: this.kd * this.yn * this.yn,
      after: new Pool(this.kn * this.yn, t, this.kn, this.kd, this.unit),
    };
  }
}

export interface FillBps {
  fee_bps: bigint;
  slippage_bps: bigint;
}

/** A buy of `notional` at `open` on `pool`: price, fee, qty received, pool after. */
export function buyFill(
  notional: bigint,
  open: bigint,
  pool: Pool | readonly bigint[],
  bps: FillBps,
  s: Scales,
): { price: bigint; spend: bigint; fee: bigint; qty: bigint; after: Pool } {
  const spend = (notional * (BPS - bps.fee_bps)) / BPS;
  const p = pool instanceof Pool ? pool : Pool.of(pool, s.quote_scale);
  const m = p.buy(spend);
  const price = (open * (BPS + bps.slippage_bps) * m.num) / (BPS * m.den);
  const qty =
    (spend * 10n ** BigInt(s.qty_scale + s.price_scale)) /
    (price * 10n ** BigInt(s.quote_scale));
  return { price, spend, fee: notional - spend, qty, after: m.after };
}

/** A sell of `qty` at `open` (or a close) on `pool`: price, gross, fee, proceeds, pool after. */
export function sellFill(
  qty: bigint,
  open: bigint,
  pool: Pool | readonly bigint[],
  bps: FillBps,
  s: Scales,
): { price: bigint; gross: bigint; fee: bigint; proceeds: bigint; after: Pool } {
  const p = pool instanceof Pool ? pool : Pool.of(pool, s.quote_scale);
  const m = p.sell(valueOf(qty, open, s));
  const slipped = (open * (BPS - bps.slippage_bps) * m.den) / (BPS * m.num);
  const price = slipped < 1n ? 1n : slipped;
  const gross = valueOf(qty, price, s);
  const proceeds = (gross * (BPS - bps.fee_bps)) / BPS;
  return { price, gross, fee: gross - proceeds, proceeds, after: m.after };
}

// ------------------------------------------------------------------ dataset

export interface Bar {
  symbol: string;
  t: number;
  o: bigint;
  h: bigint;
  l: bigint;
  c: bigint;
  o_depth: bigint[];
  c_depth: bigint[];
}

export interface SymbolInfo {
  symbol: string;
  price_scale: number;
  qty_scale: number;
}

export interface OrderInput {
  side: 'buy' | 'sell';
  symbol: string;
  notional_quote_units?: bigint;
  qty?: bigint;
  max_slippage_bps: number;
  client_id?: string;
}

/** Minimal state surface the strategy reads (mirrors the kit SDK's BarsState). */
export interface StratState {
  hello: {
    symbols: SymbolInfo[];
    capital: { quote_units: string };
    caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number };
    fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  };
  seq: number;
  warmingUp: boolean;
  cash: bigint;
  equity: bigint;
  positions: Map<string, { qty: bigint; cost: bigint }>;
  latest: Map<string, Bar>;
}

export type Strategy = (state: StratState) => OrderInput[];

export interface RunResult {
  pnl: bigint; // micro-USDC vs starting capital
  trades: number; // filled bot orders (flatten excluded)
  fills: number;
  rejects: Record<string, number>;
  maxDrawdown: number; // fraction of peak equity
  finalCash: bigint;
  perSymbolPnl: Map<string, bigint>;
  perSymbolTrades: Map<string, number>;
  equityCurve: bigint[];
}

export interface ReplayOptions {
  feeBps?: number;
  slippageBps?: number;
  minNotional?: bigint;
  maxWeightBps?: number;
  maxOpenPositions?: number;
  maxOrdersPerBar?: number;
  capital?: bigint;
}

/**
 * Replay a strategy over bars[startBar, endBar) of the loaded series.
 * Decisions on batch k fill at bar k+1's open; the last batch's orders are
 * rejected; every position is flattened at the last close against c_depth.
 */
export function replay(
  series: Map<string, Bar[]>,
  symbols: SymbolInfo[],
  strategy: Strategy,
  startBar: number,
  endBar: number,
  opts: ReplayOptions = {},
): RunResult {
  const feeBps = BigInt(opts.feeBps ?? 10);
  const slipBps = BigInt(opts.slippageBps ?? 5);
  const minNotional = opts.minNotional ?? 1_000_000n;
  const maxWeightBps = opts.maxWeightBps ?? 2500;
  const maxOpen = opts.maxOpenPositions ?? 10;
  const maxOrders = opts.maxOrdersPerBar ?? 16;
  const capital = opts.capital ?? 10_000_000_000n;
  const quoteScale = 6;

  const scales = new Map<string, Scales>();
  for (const s of symbols) {
    scales.set(s.symbol, { quote_scale: quoteScale, price_scale: s.price_scale, qty_scale: s.qty_scale });
  }

  let cash = capital;
  const qty = new Map<string, bigint>();
  const cost = new Map<string, bigint>();
  const pnl = new Map<string, bigint>();
  const trades = new Map<string, number>();
  for (const s of symbols) {
    qty.set(s.symbol, 0n);
    cost.set(s.symbol, 0n);
    pnl.set(s.symbol, 0n);
    trades.set(s.symbol, 0);
  }
  const equityCurve: bigint[] = [];
  const rejects: Record<string, number> = {};
  let filledOrders = 0;
  const usedIds = new Set<string>();

  const equityNow = (closes: Map<string, bigint>): bigint => {
    let e = cash;
    for (const s of symbols) {
      const q = qty.get(s.symbol)!;
      if (q > 0n) e += valueOf(q, closes.get(s.symbol)!, scales.get(s.symbol)!);
    }
    return e;
  };

  // pending orders decided on batch k, resolved at bar k+1's open
  interface Pending {
    order: OrderInput;
    index: number;
    amount: bigint;
    close: bigint | null;
    reject: string | null;
  }
  let pending: Pending[] = [];

  const nBars = endBar - startBar;
  for (let k = 0; k < nBars; k++) {
    const barIdx = startBar + k;
    const closes = new Map<string, bigint>();
    const latest = new Map<string, Bar>();
    for (const s of symbols) {
      const b = series.get(s.symbol)![barIdx];
      closes.set(s.symbol, b.c);
      latest.set(s.symbol, b);
    }

    // Resolve pending orders at this bar's open (except on the first batch,
    // where there is nothing pending).
    if (pending.length > 0) {
      const pools = new Map<string, Pool>();
      for (const p of pending) {
        if (p.reject !== null) {
          rejects[p.reject] = (rejects[p.reject] ?? 0) + 1;
          continue;
        }
        const s = scales.get(p.order.symbol)!;
        const bar = series.get(p.order.symbol)![barIdx];
        let pool = pools.get(p.order.symbol);
        if (!pool) {
          pool = Pool.of(bar.o_depth, quoteScale);
          pools.set(p.order.symbol, pool);
        }
        const maxSlip = BigInt(p.order.max_slippage_bps);
        const close = p.close!;
        if (p.order.side === 'buy') {
          const fill = buyFill(p.amount, bar.o, pool, { fee_bps: feeBps, slippage_bps: slipBps }, s);
          if (fill.price * BPS > close * (BPS + maxSlip)) {
            rejects['max_slippage'] = (rejects['max_slippage'] ?? 0) + 1;
            continue;
          }
          if (fill.qty === 0n) {
            rejects['zero_amount'] = (rejects['zero_amount'] ?? 0) + 1;
            continue;
          }
          pools.set(p.order.symbol, fill.after);
          cash -= p.amount;
          const q0 = qty.get(p.order.symbol)!;
          if (q0 === 0n) {
            // new round trip opens; nothing to record
          }
          qty.set(p.order.symbol, q0 + fill.qty);
          cost.set(p.order.symbol, cost.get(p.order.symbol)! + p.amount);
          trades.set(p.order.symbol, trades.get(p.order.symbol)! + 1);
          filledOrders++;
          pnl.set(p.order.symbol, pnl.get(p.order.symbol)! - p.amount);
        } else {
          const fill = sellFill(p.amount, bar.o, pool, { fee_bps: feeBps, slippage_bps: slipBps }, s);
          if (fill.price * BPS < close * (BPS - maxSlip)) {
            rejects['max_slippage'] = (rejects['max_slippage'] ?? 0) + 1;
            continue;
          }
          pools.set(p.order.symbol, fill.after);
          cash += fill.proceeds;
          const q0 = qty.get(p.order.symbol)!;
          cost.set(
            p.order.symbol,
            (cost.get(p.order.symbol)! * (q0 - p.amount)) / q0,
          );
          qty.set(p.order.symbol, q0 - p.amount);
          trades.set(p.order.symbol, trades.get(p.order.symbol)! + 1);
          filledOrders++;
          pnl.set(p.order.symbol, pnl.get(p.order.symbol)! + fill.proceeds);
        }
      }
      pending = [];
    }

    equityCurve.push(equityNow(closes));

    // Ask the strategy for this batch's orders.
    const positions = new Map<string, { qty: bigint; cost: bigint }>();
    for (const s of symbols) {
      positions.set(s.symbol, { qty: qty.get(s.symbol)!, cost: cost.get(s.symbol)! });
    }
    const state: StratState = {
      hello: {
        symbols,
        capital: { quote_units: capital.toString() },
        caps: { max_open_positions: maxOpen, max_orders_per_bar: maxOrders, max_weight_bps: maxWeightBps },
        fees: { fee_bps: Number(feeBps), slippage_bps: Number(slipBps), min_notional_quote_units: minNotional.toString() },
      },
      seq: k,
      warmingUp: false,
      cash,
      equity: equityNow(closes),
      positions,
      latest,
    };
    const orders = strategy(state) ?? [];
    const isLast = k === nBars - 1;
    const equity = equityNow(closes);
    let buys = 0n;
    const boughtBy = new Map<string, bigint>();
    const soldBy = new Map<string, bigint>();
    const open = new Set(symbols.filter((s) => qty.get(s.symbol)! > 0n).map((s) => s.symbol));
    orders.forEach((order, index) => {
      const written = order.side === 'buy' ? order.notional_quote_units! : order.qty!;
      let amount = written;
      let reject: string | null = null;
      const cid = order.client_id ?? `o${k}-${index}`;
      if (index >= maxOrders) reject = 'max_orders_per_bar';
      else if (usedIds.has(cid)) reject = 'duplicate_client_id';
      else if (!scales.has(order.symbol)) reject = 'not_in_universe';
      else if (written === 0n) reject = 'zero_amount';
      else if (isLast) reject = 'after_end';
      else if (!latest.has(order.symbol)) reject = 'no_bar';
      else if (order.side === 'buy') {
        const cashLeft = cash - buys;
        const heldValue = valueOf(qty.get(order.symbol)!, closes.get(order.symbol)!, scales.get(order.symbol)!);
        const bought = boughtBy.get(order.symbol) ?? 0n;
        if (amount === 0n) reject = cashLeft <= 0n ? 'insufficient_cash' : 'max_weight';
        else if (amount < minNotional) reject = 'below_min_notional';
        else if (amount > cashLeft) reject = 'insufficient_cash';
        else if (!open.has(order.symbol) && open.size >= maxOpen) reject = 'max_open_positions';
        else if ((heldValue + bought + amount) * BPS > BigInt(maxWeightBps) * equity) reject = 'max_weight';
        if (reject === null) {
          buys += amount;
          boughtBy.set(order.symbol, bought + amount);
          open.add(order.symbol);
        }
      } else {
        const sold = soldBy.get(order.symbol) ?? 0n;
        const available = qty.get(order.symbol)! - sold;
        if (amount === 0n || amount > available) reject = 'insufficient_position';
        else if (amount !== available && valueOf(amount, closes.get(order.symbol)!, scales.get(order.symbol)!) < minNotional)
          reject = 'below_min_notional';
        if (reject === null) soldBy.set(order.symbol, sold + amount);
      }
      usedIds.add(cid);
      pending.push({ order: { ...order, client_id: cid }, index, amount, close: closes.get(order.symbol) ?? null, reject });
    });
  }

  // Flatten every position at the last close against c_depth.
  const lastIdx = endBar - 1;
  for (const s of symbols) {
    const q = qty.get(s.symbol)!;
    if (q === 0n) continue;
    const bar = series.get(s.symbol)![lastIdx];
    const fill = sellFill(q, bar.c, bar.c_depth, { fee_bps: feeBps, slippage_bps: slipBps }, scales.get(s.symbol)!);
    cash += fill.proceeds;
    qty.set(s.symbol, 0n);
    cost.set(s.symbol, 0n);
    pnl.set(s.symbol, pnl.get(s.symbol)! + fill.proceeds);
  }

  let peak = capital;
  let maxDD = 0;
  for (const e of equityCurve) {
    if (e > peak) peak = e;
    const dd = Number(peak - e) / Number(peak);
    if (dd > maxDD) maxDD = dd;
  }
  let totalTrades = 0;
  for (const t of trades.values()) totalTrades += t;
  return {
    pnl: cash - capital,
    trades: totalTrades,
    fills: filledOrders,
    rejects,
    maxDrawdown: maxDD,
    finalCash: cash,
    perSymbolPnl: pnl,
    perSymbolTrades: trades,
    equityCurve,
  };
}

/** Buy-and-hold baseline (the kit's own): equal notional slice of every symbol on bar 0. */
export function buyAndHold(symbols: SymbolInfo[]): Strategy {
  let decided = false;
  return (state) => {
    if (decided || state.warmingUp) return [];
    const priced = state.hello.symbols.map((s) => s.symbol).filter((sym) => state.latest.has(sym));
    if (priced.length === 0) return [];
    decided = true;
    const n = Math.min(priced.length, state.hello.caps.max_open_positions, state.hello.caps.max_orders_per_bar);
    const even = state.cash / BigInt(n);
    const byWeight = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
    const slice = even < byWeight ? even : byWeight;
    if (slice === 0n || slice < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    return priced.slice(0, n).map((symbol) => ({
      side: 'buy' as const,
      symbol,
      notional_quote_units: slice,
      max_slippage_bps: 10_000,
    }));
  };
}
