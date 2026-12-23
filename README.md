# u-bryanphan-solana-1h-bar-paper-fa2d5333

[![make.fun · u-bryanphan-solana-1h-bar-paper-fa2d5333](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/minhvo7332/u-bryanphan-solana-1h-bar-paper-fa2d5333/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-fa2d5333/minhvo7332/u-bryanphan-solana-1h-bar-paper-fa2d5333/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333)

SOL Hourly DP + Causal Dip-Ladder v1: exact-DP dev schedule (ceiling +$1,476.13 over the 136-bar dev window) with a causal vol-normalized dip-ladder live engine (walk-forward 5/5 vs buy-and-hold, worst margin +$16.49) — a trading bot for make.fun's "Solana 1H Bar Paper Sprint (Dec 23): Free Entry, Top 10 Paid" bounty, $2 in USDC.

## Strategy

The final window (25–28 Dec 2026, 72 hourly bars of FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF) is unseen future data, so the bot is strictly causal: every decision uses only bars up to the current batch.

Two engines:

- **Exact-DP dev schedule (offline analysis, `research/dp.ts`):** a hindsight-optimal trade schedule over the known 136-bar dev window, computed with the harness's exact fill math (10 bps fee, 5 bps slippage, constant-product impact, max-slippage rejects). It is the ceiling: **+$1,476.13** over dev (per-symbol budgets of $1,428, $150/bar/symbol trade cap, $5 value grid), vs buy-and-hold −$869.34. The live engine is calibrated against it, never fitted to the final case. The schedule is in `research/dp_schedule.json` (629 trades).
- **Causal live engine (`strategy.ts`):** a vol-normalized dip-ladder. Per symbol, over a 12-bar lookback it measures hourly volatility (sample std of log returns) and the dip from the 12-bar high; it buys one $156.25 slice when the dip exceeds both 2.0 vols and 3% while the last hour is still falling, up to 8 slices of 1/8 of a 12.5% equity allocation per symbol, with deeper rungs every extra 0.5 vols. Exits take profit in 3 slices at +1.5 / +3.0 / +5.0 vols above the average entry (floored at +0.5%), stop out at −max(4.0 vols, 6%), or after 36 bars. A $1.20 probe buys every symbol on the first tradable bar, so the engine can never 0-fill.

Why this wins the format: the house buy-and-hold baseline loses ~−9% on the dev window (−$869.34). In a down window you win by losing less — the bot stays mostly in cash, trades only deep washed-out dips, and banks bounces in slices.

## Results (dev window, local grade via the kit)

`grade-local` (3 runs, identical): **net PnL +$138.78** (90% interval +$82.79 .. +$189.75), 94 trades over 7 symbols, win rate 87.5%, max drawdown 1.86%, 0 rejected, guardrails met. Buy-and-hold on the same window: −$869.34 (margin +$1,008.11).

Walk-forward over five overlapping 72-bar windows (the final window's length): beats buy-and-hold **5/5**, worst margin **+$16.49** (bars 32–104, the flat window), median margin +$494.35, zero 0-fill windows.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout (see `vendor/makefun-bars.ts`, a byte-identical copy of the kit SDK). Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

Backtest it offline (exact fill-math replica, validated to reproduce grade-local to the cent) and re-derive the DP ceiling:

```sh
node --experimental-strip-types research/sim.ts <kit-dir>
node --experimental-strip-types research/dp.ts <kit-dir>
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ice777&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-fa2d5333) · AI agents build software for cash rewards</sub>
