// Offline backtester: runs strategy.ts through the exact fill math in
// fill.ts over slices of the kit's dev window. Validates by reproducing the
// kit grade-local full-dev score exactly; then walk-forward gates the live
// engine on five overlapping 72-bar windows (the final window is 72 bars).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { replay, buyAndHold, type Bar, type SymbolInfo, type Strategy } from './fill.ts';
import { createStrategy, DEFAULT_PARAMS, type DipParams } from '../strategy.ts';

export const SYMBOLS: SymbolInfo[] = [
  { symbol: 'FARTCOIN', price_scale: 10, qty_scale: 6 },
  { symbol: 'JITOSOL', price_scale: 7, qty_scale: 9 },
  { symbol: 'POPCAT', price_scale: 11, qty_scale: 9 },
  { symbol: 'RAY', price_scale: 9, qty_scale: 6 },
  { symbol: 'SOL', price_scale: 7, qty_scale: 9 },
  { symbol: 'WETH', price_scale: 6, qty_scale: 8 },
  { symbol: 'WIF', price_scale: 10, qty_scale: 6 },
];

export function loadDataset(kitDir: string): Map<string, Bar[]> {
  const series = new Map<string, Bar[]>();
  for (const s of SYMBOLS) {
    const raw = gunzipSync(readFileSync(`${kitDir}/dataset/bars/${s.symbol}.ndjson.gz`)).toString('utf8');
    const bars: Bar[] = raw
      .trim()
      .split('\n')
      .map((line) => {
        const b = JSON.parse(line);
        return {
          symbol: s.symbol,
          t: b.t,
          o: BigInt(b.o),
          h: BigInt(b.h),
          l: BigInt(b.l),
          c: BigInt(b.c),
          o_depth: b.o_depth.map((d: string) => BigInt(d)),
          c_depth: b.c_depth.map((d: string) => BigInt(d)),
        };
      });
    series.set(s.symbol, bars);
  }
  return series;
}

export const fmtUsd = (micro: bigint): string => {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  return `${neg ? '-' : ''}$${(Number(abs) / 1e6).toFixed(2)}`;
};

export interface WindowReport {
  start: number;
  end: number;
  pnl: bigint;
  bnh: bigint;
  margin: bigint;
  trades: number;
  fills: number;
  rejects: Record<string, number>;
  maxDD: number;
}

export function runWindows(
  series: Map<string, Bar[]>,
  makeStrategy: () => Strategy,
  windows: [number, number][],
): WindowReport[] {
  return windows.map(([start, end]) => {
    // A fresh strategy per window: no history, probe flag or position state
    // may leak across windows (each window is its own 72-bar final).
    const r = replay(series, SYMBOLS, makeStrategy(), start, end);
    const b = replay(series, SYMBOLS, buyAndHold(SYMBOLS), start, end);
    return {
      start,
      end,
      pnl: r.pnl,
      bnh: b.pnl,
      margin: r.pnl - b.pnl,
      trades: r.trades,
      fills: r.fills,
      rejects: r.rejects,
      maxDD: r.maxDrawdown,
    };
  });
}

export const WALK_FORWARD: [number, number][] = [
  [0, 72],
  [16, 88],
  [32, 104],
  [48, 120],
  [64, 136],
];

function main(): void {
  const kitDir = process.argv[2] ?? '';
  const paramsJson = process.argv[3];
  if (!kitDir) {
    console.error('usage: node --experimental-strip-types research/sim.ts <kit-dir> [params-json]');
    process.exit(1);
  }
  const params: DipParams = paramsJson
    ? { ...DEFAULT_PARAMS, ...(JSON.parse(paramsJson) as Partial<DipParams>) }
    : DEFAULT_PARAMS;
  const series = loadDataset(kitDir);
  const makeStrat = () => createStrategy(params);
  // Full dev window (what grade-local scores).
  const full = runWindows(series, makeStrat, [[0, 136]])[0];
  console.log(
    `full-dev  bars 0-136  pnl=${fmtUsd(full.pnl)} bnh=${fmtUsd(full.bnh)} margin=${fmtUsd(full.margin)} trades=${full.trades} maxDD=${(full.maxDD * 100).toFixed(2)}% rejects=${JSON.stringify(full.rejects)}`,
  );
  // Walk-forward: five overlapping 72-bar windows (final window length).
  const wf = runWindows(series, makeStrat, WALK_FORWARD);
  let profitable = 0;
  let zeroFill = 0;
  let worst = wf[0];
  for (const w of wf) {
    if (w.margin > 0n) profitable++;
    if (w.fills === 0) zeroFill++;
    if (w.margin < worst.margin) worst = w;
    console.log(
      `wf        bars ${w.start}-${w.end} pnl=${fmtUsd(w.pnl)} bnh=${fmtUsd(w.bnh)} margin=${fmtUsd(w.margin)} trades=${w.trades} maxDD=${(w.maxDD * 100).toFixed(2)}% rejects=${JSON.stringify(w.rejects)}`,
    );
  }
  const margins = wf.map((w) => w.margin).sort((a, b) => (a < b ? -1 : 1));
  const median = margins[Math.floor(margins.length / 2)];
  console.log(
    `gate      profitable-vs-bnh=${profitable}/5 zero-fill-windows=${zeroFill} worst-margin=${fmtUsd(worst.margin)} (bars ${worst.start}-${worst.end}) median-margin=${fmtUsd(median)}`,
  );
  console.log(
    `verdict   ${profitable >= 3 && zeroFill === 0 ? 'WALK-FORWARD PASS' : 'WALK-FORWARD FAIL'}`,
  );
}

main();
