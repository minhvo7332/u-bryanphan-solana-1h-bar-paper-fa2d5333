// Round 5 (experiment): aggressive variants to lift full-dev PnL above the
// live dev-board paid line (~$172 at 84 entries) WITHOUT hurting live
// robustness. Acceptance: dev > $175 AND WF worst margin >= +$16.49 AND
// WF absolute profit >= 3/5 AND WF median margin >= +$494.35.
// Otherwise keep v3 params.
import { runWindows, WALK_FORWARD, fmtUsd } from './sim.ts';
import { loadDataset } from './dataset.ts';
import { createStrategy, DEFAULT_PARAMS, type DipParams } from '../strategy.ts';

const kitDir = process.argv[2];
if (!kitDir) {
  console.error('usage: node --experimental-strip-types research/sweep5.ts <kit-dir>');
  process.exit(1);
}
const series = loadDataset(kitDir);

function evaluate(label: string, patch: Partial<DipParams>): void {
  const params: DipParams = { ...DEFAULT_PARAMS, ...patch };
  const make = () => createStrategy(params);
  const full = runWindows(series, make, [[0, 136]])[0];
  const wf = runWindows(series, make, WALK_FORWARD);
  const margins = wf.map((w) => w.margin).sort((a, b) => (a < b ? -1 : 1));
  const median = margins[Math.floor(margins.length / 2)];
  const absProfit = wf.filter((w) => w.pnl > 0n).length;
  const worstAbs = wf.map((w) => w.pnl).sort((a, b) => (a < b ? -1 : 1))[0];
  console.log(
    `${label.padEnd(28)} dev=${fmtUsd(full.pnl).padStart(9)} trades=${String(full.trades).padStart(4)} ` +
      `worstMarg=${fmtUsd(margins[0]).padStart(9)} medMarg=${fmtUsd(median).padStart(9)} ` +
      `absProf=${absProfit}/5 worstAbs=${fmtUsd(worstAbs)} wfPnL=[${wf.map((w) => fmtUsd(w.pnl)).join(',')}]`,
  );
}

const base = { lookback: 12, stopSigma: 4, stopMinBps: 600, spacingBars: 1, rungSigma: 0.5, tpSigmas: [1.5, 3, 5], tpFloorBps: 50, dipMinBps: 300 };
evaluate('v3 current', { ...base });
evaluate('alloc2500', { ...base, allocBps: 2500 });
evaluate('alloc2000', { ...base, allocBps: 2000 });
evaluate('dip250', { ...base, dipMinBps: 250 });
evaluate('dipSigma1.5', { ...base, dipSigma: 1.5 });
evaluate('tp123', { ...base, tpSigmas: [1, 2, 3] });
evaluate('rung0.25', { ...base, rungSigma: 0.25 });
evaluate('redBarF', { ...base, redBarOnly: false });
evaluate('minHist6', { ...base, minHistory: 6 });
evaluate('alloc2500+dip250', { ...base, allocBps: 2500, dipMinBps: 250 });
evaluate('alloc2500+tp123', { ...base, allocBps: 2500, tpSigmas: [1, 2, 3] });
evaluate('alloc2500+dip250+tp123', { ...base, allocBps: 2500, dipMinBps: 250, tpSigmas: [1, 2, 3] });
evaluate('alloc2500+dip250+tp123+rung025', { ...base, allocBps: 2500, dipMinBps: 250, tpSigmas: [1, 2, 3], rungSigma: 0.25 });
evaluate('alloc2500+dip250+tp123+redBarF', { ...base, allocBps: 2500, dipMinBps: 250, tpSigmas: [1, 2, 3], redBarOnly: false });
evaluate('alloc2000+dip250+tp123', { ...base, allocBps: 2000, dipMinBps: 250, tpSigmas: [1, 2, 3] });
evaluate('alloc2500+dip200', { ...base, allocBps: 2500, dipMinBps: 200 });
evaluate('slices4+alloc2500', { ...base, allocBps: 2500, slices: 4 });
