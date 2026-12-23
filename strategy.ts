// Causal live engine: vol-normalized dip-ladder with sliced take-profits.
// Two engines make up this entry: (a) the exact-DP dev schedule in research/
// (offline analysis of the known dev window — the ceiling, never traded live);
// (b) THIS engine, which is all main.ts runs. Every decision uses only bars
// up to the current batch: no future data, no clock, no randomness, all money
// in bigint. Deterministic: the same batches give the same replies.
//
// Method: per symbol, measure hourly volatility (sample std of log returns)
// and the dip from the N-bar high. Buy one slice when the dip clears both a
// vol-multiple and a percent floor; deeper dips earn deeper rungs of the
// ladder (one more slice per extra vol of dip), spaced apart in time so a
// crash does not fill the whole ladder at one price. A one-slice probe buys
// every symbol on the first tradable bar, so the engine can never 0-fill.
// Exits take profit in three slices at rising vol-multiples above the
// average entry, stop out below it, or time out after MAX_HOLD_BARS.

export interface OrderInput {
  side: 'buy' | 'sell';
  symbol: string;
  notional_quote_units?: bigint;
  qty?: bigint;
  max_slippage_bps: number;
  client_id?: string;
}

export interface StratState {
  hello: {
    symbols: { symbol: string; price_scale: number; qty_scale: number }[];
    capital: { quote_units: string };
    caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number };
    fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  };
  seq: number;
  warmingUp: boolean;
  cash: bigint;
  equity: bigint;
  positions: Map<string, { qty: bigint; cost: bigint }>;
  latest: Map<string, { o: string; c: string }>;
}

export interface DipParams {
  lookback: number;
  minHistory: number;
  allocBps: number;
  slices: number;
  dipSigma: number;
  dipMinBps: number;
  rungSigma: number;
  rungMinBps: number;
  redBarOnly: boolean;
  spacingBars: number;
  tpSigmas: number[];
  tpFloorBps: number;
  stopSigma: number;
  stopMinBps: number;
  maxHoldBars: number;
  maxSlippageBps: number;
}

export const DEFAULT_PARAMS: DipParams = {
  lookback: 24,
  minHistory: 12,
  allocBps: 1250, // 12.5% of initial capital per symbol at most
  slices: 8,
  dipSigma: 2.0,
  dipMinBps: 250, // 2.5%
  rungSigma: 1.0,
  rungMinBps: 50, // +0.5% per deeper rung
  redBarOnly: true,
  spacingBars: 3,
  tpSigmas: [2.5, 5.0, 7.5],
  tpFloorBps: 80, // +0.8%
  stopSigma: 2.0,
  stopMinBps: 300, // 3%
  maxHoldBars: 36,
  maxSlippageBps: 500, // 5%
};

interface SymState {
  closes: number[];
  opens: number[];
  buys: number; // ladder slices bought into the current position
  firstSeq: number;
  lastBuySeq: number;
  tpStage: number;
  probed: boolean;
}

function logReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
}

function sampleStd(xs: number[]): number {
  if (xs.length < 2) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const ss = xs.reduce((a, b) => a + (b - mean) * (b - mean), 0);
  return Math.sqrt(ss / (xs.length - 1));
}

export function createStrategy(p: DipParams): (state: StratState) => OrderInput[] {
  const syms = new Map<string, SymState>();
  let initialCapitalValue = 0n;
  let probed = false;

  const sliceNotional = (): bigint =>
    (initialCapitalValue * BigInt(p.allocBps)) / 10_000n / BigInt(p.slices);

  function symState(symbol: string): SymState {
    let s = syms.get(symbol);
    if (!s) {
      s = { closes: [], opens: [], buys: 0, firstSeq: -1, lastBuySeq: -1_000_000, tpStage: 0, probed: false };
      syms.set(symbol, s);
    }
    return s;
  }

  return (state: StratState): OrderInput[] => {
    if (initialCapitalValue === 0n) {
      initialCapitalValue = BigInt(state.hello.capital.quote_units);
    }
    const orders: OrderInput[] = [];
    const scales = new Map(state.hello.symbols.map((s) => [s.symbol, s]));
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Record this batch's bars first (history is closes up to and including now).
    for (const s of state.hello.symbols) {
      const bar = state.latest.get(s.symbol);
      if (!bar) continue;
      const st = symState(s.symbol);
      const priceScale = 10 ** s.price_scale;
      st.closes.push(Number(bar.c) / priceScale);
      st.opens.push(Number(bar.o) / priceScale);
      if (st.closes.length > p.lookback + 2) {
        st.closes.shift();
        st.opens.shift();
      }
    }

    if (state.warmingUp) return [];

    // Probe: one slice of every symbol on the first tradable bar.
    if (!probed) {
      probed = true;
      const slice = sliceNotional();
      for (const s of state.hello.symbols) {
        if (!state.latest.has(s.symbol)) continue;
        if (slice < minNotional || slice > state.cash) continue;
        const st = symState(s.symbol);
        st.buys = 1;
        st.firstSeq = state.seq;
        st.lastBuySeq = state.seq;
        st.tpStage = 0;
        orders.push({
          side: 'buy',
          symbol: s.symbol,
          notional_quote_units: slice,
          max_slippage_bps: p.maxSlippageBps,
          client_id: `probe-${s.symbol}`,
        });
      }
      return orders;
    }

    for (const s of state.hello.symbols) {
      const sym = s.symbol;
      const bar = state.latest.get(sym);
      if (!bar) continue;
      const st = symState(sym);
      const pos = state.positions.get(sym) ?? { qty: 0n, cost: 0n };
      const priceScale = 10 ** s.price_scale;
      const qtyScale = 10 ** s.qty_scale;
      const close = Number(bar.c) / priceScale;
      const open = Number(bar.o) / priceScale;
      if (pos.qty === 0n) {
        st.buys = 0;
        st.tpStage = 0;
        st.firstSeq = -1;
      }

      // ---- exits (one action per symbol per bar) ----
      if (pos.qty > 0n) {
        const entryPrice =
          (Number(pos.cost) * qtyScale * priceScale) / (Number(pos.qty) * 10 ** 6);
        const rets = logReturns(st.closes);
        const vol = sampleStd(rets.slice(-p.lookback));
        let done = false;
        // Take profit: next vol-multiple above the average entry.
        if (st.tpStage < p.tpSigmas.length && vol > 0) {
          const level = p.tpSigmas[st.tpStage];
          const trigger = entryPrice * (1 + Math.max(level * vol, p.tpFloorBps / 10_000));
          if (close >= trigger) {
            let sellQty = pos.qty / 3n;
            if (sellQty === 0n) sellQty = pos.qty;
            const sellValue = (Number(sellQty) / qtyScale) * close * 10 ** 6;
            if (sellQty !== pos.qty && BigInt(Math.floor(sellValue)) < minNotional) sellQty = pos.qty;
            st.tpStage += 1;
            orders.push({
              side: 'sell',
              symbol: sym,
              qty: sellQty,
              max_slippage_bps: p.maxSlippageBps,
              client_id: `tp${st.tpStage}-${sym}-${state.seq}`,
            });
            done = true;
          }
        }
        // Stop: below the average entry by a vol-multiple (floored).
        if (!done && vol > 0) {
          const stop = entryPrice * (1 - Math.max(p.stopSigma * vol, p.stopMinBps / 10_000));
          if (close <= stop) {
            orders.push({
              side: 'sell',
              symbol: sym,
              qty: pos.qty,
              max_slippage_bps: p.maxSlippageBps,
              client_id: `stop-${sym}-${state.seq}`,
            });
            done = true;
          }
        }
        // Time stop.
        if (!done && st.firstSeq >= 0 && state.seq - st.firstSeq > p.maxHoldBars) {
          orders.push({
            side: 'sell',
            symbol: sym,
            qty: pos.qty,
            max_slippage_bps: p.maxSlippageBps,
            client_id: `tout-${sym}-${state.seq}`,
          });
          done = true;
        }
        if (done) continue;
      }

      // ---- entries: the dip ladder ----
      if (st.closes.length < p.minHistory + 1) continue;
      if (st.buys >= p.slices) continue;
      if (state.seq - st.lastBuySeq < p.spacingBars) continue;
      if (p.redBarOnly && !(close < open)) continue;
      const window = st.closes.slice(-p.lookback);
      const high = Math.max(...window);
      const dip = (high - close) / high;
      const rets = logReturns(st.closes);
      const vol = sampleStd(rets.slice(-p.lookback));
      if (vol <= 0) continue;
      const rung = st.buys;
      const need = Math.max(
        (p.dipSigma + rung * p.rungSigma) * vol,
        (p.dipMinBps + rung * p.rungMinBps) / 10_000,
      );
      if (dip < need) continue;
      const slice = sliceNotional();
      if (slice < minNotional || slice > state.cash) continue;
      // Weight cap: never let one symbol pass the harness's max weight.
      const heldValue =
        (Number(pos.qty) / qtyScale) * close * 10 ** 6;
      const room =
        (Number(state.equity) * state.hello.caps.max_weight_bps) / 10_000 - heldValue;
      if (Number(slice) > room) continue;
      st.buys += 1;
      if (st.firstSeq < 0) st.firstSeq = state.seq;
      st.lastBuySeq = state.seq;
      orders.push({
        side: 'buy',
        symbol: sym,
        notional_quote_units: slice,
        max_slippage_bps: p.maxSlippageBps,
        client_id: `dip${rung}-${sym}-${state.seq}`,
      });
    }
    return orders;
  };
}
