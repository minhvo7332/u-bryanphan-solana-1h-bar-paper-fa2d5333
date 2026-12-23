// Parameter sweep for the dip-ladder: coarse grid, ranked by WORST
// walk-forward margin (the gate's number), with full-dev PnL beside it.
// The final window is unseen; prefer flat, robust optima over knife-edges.
import { runWindows, WALK_FORWARD, fmtUsd } from './sim.ts';
import { loadDataset } from './dataset.ts';
import { createStrategy, DEFAULT_PARAMS, type DipParams } from '../strategy.ts';

const kitDir = process.argv[2];
if (!kitDir) {
  console.error('usage: node --experimental-strip-types research/sweep.ts <kit-dir>');
  process.exit(1);
}
const series = loadDataset(kitDir);

interface Row {
  label: string;
  params: DipParams;
  full: bigint;
  fullMargin: bigint;
  worst: bigint;
  median: bigint;
  profitable: number;
  zeroFill: number;
  trades: number;
}

function evaluate(label: string, patch: Partial<DipParams>): Row {
  const params: DipParams = { ...DEFAULT_PARAMS, ...patch };
  const make = () => createStrategy(params);
  const full = runWindows(series, make, [[0, 136]])[0];
  const wf = runWindows(series, make, WALK_FORWARD);
  const margins = wf.map((w) => w.margin).sort((a, b) => (a < b ? -1 : 1));
  const median = margins[Math.floor(margins.length / 2)];
  return {
    label,
    params,
    full: full.pnl,
    fullMargin: full.margin,
    worst: margins[0],
    median,
    profitable: wf.filter((w) => w.margin > 0n).length,
    zeroFill: wf.filter((w) => w.fills === 0).length,
    trades: full.trades,
  };
}

const rows: Row[] = [];
// Round 4: refine around rungSigma 0.5 (round-3 winner on full-dev).
const base = { lookback: 12, stopSigma: 4, stopMinBps: 600, spacingBars: 1, rungSigma: 0.5 };
rows.push(evaluate('R rung0.5', { ...base }));
rows.push(evaluate('R+tp1.5/3/5', { ...base, tpSigmas: [1.5, 3, 5], tpFloorBps: 50 }));
rows.push(evaluate('R+dipMin300', { ...base, dipMinBps: 300 }));
rows.push(evaluate('R+minHist6', { ...base, minHistory: 6 }));
rows.push(evaluate('R+spacing2', { ...base, spacingBars: 2 }));
rows.push(evaluate('R+rung0.75', { ...base, rungSigma: 0.75 }));
rows.push(evaluate('R+rung0.25', { ...base, rungSigma: 0.25 }));
rows.push(evaluate('R+tp1.5/3/5+dip300', { ...base, tpSigmas: [1.5, 3, 5], tpFloorBps: 50, dipMinBps: 300 }));
rows.push(evaluate('R+tp1.5/3/5+minHist6', { ...base, tpSigmas: [1.5, 3, 5], tpFloorBps: 50, minHistory: 6 }));
rows.push(evaluate('R+alloc1500', { ...base, allocBps: 1500 }));
rows.push(evaluate('R+slices6', { ...base, slices: 6 }));
rows.push(evaluate('R+redBarF', { ...base, redBarOnly: false }));

rows.sort((a, b) => (a.worst < b.worst ? 1 : -1));
console.log('label               fullPnL   fullMargin worstMargin medianMarg prof 0fill trades');
for (const r of rows) {
  console.log(
    `${r.label.padEnd(20)} ${fmtUsd(r.full).padStart(9)} ${fmtUsd(r.fullMargin).padStart(10)} ${fmtUsd(r.worst).padStart(10)} ${fmtUsd(r.median).padStart(10)} ${String(r.profitable).padStart(4)}/5 ${String(r.zeroFill).padStart(5)} ${String(r.trades).padStart(6)}`,
  );
}
const best = rows[0];
console.log(`\nbest-by-worst: ${best.label} ${JSON.stringify(best.params, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
