// Loads the kit dev dataset (bars/*.ndjson.gz) for offline research.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Bar, SymbolInfo } from './fill.ts';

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
