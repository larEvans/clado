/**
 * Historical crypto candles from OKX's public API (no key) — broad meme-coin
 * coverage and years of history. Used for crypto backtests; live trading
 * prices still come from Alpaca's crypto stream.
 *
 *   fetchOkxCandles("PEPE", "5m", 365) → [{ time, open, high, low, close, volume }]
 *
 * Pages backwards 100 bars per request (OKX history-candles), ~8 requests/s
 * (OKX allows 20 per 2 s), cached per day in DATA_DIR/cache.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "fs";
import { dataPath } from "./state.js";

const BAR_MS = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1H": 3_600_000, "1D": 86_400_000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function fetchOkxCandles(base, bar = "5m", days = 365, { quote = "USDT", log = () => {}, maxAgeDays = 0 } = {}) {
  const dir = dataPath("cache");
  mkdirSync(dir, { recursive: true });
  const prefix = `okx-${base}-${quote}-${bar}-${days}d-`;
  const file = `${dir}/${prefix}${new Date().toISOString().slice(0, 10)}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  // maxAgeDays > 0: reuse a cache from the last few days (backtests don't
  // need today's bars, and a fresh year of 5m bars takes ~7 min per coin).
  if (maxAgeDays > 0) {
    const recent = readdirSync(dir).filter(f => f.startsWith(prefix) && f.slice(prefix.length, -5) >= new Date(Date.now() - maxAgeDays * 86_400_000).toISOString().slice(0, 10)).sort().at(-1);
    if (recent) return JSON.parse(readFileSync(`${dir}/${recent}`, "utf8"));
  }

  const instId = `${base}-${quote}`, start = Date.now() - days * 86_400_000;
  const out = [];
  let after = "";                                  // page cursor: bars older than this ts
  for (let page = 0; page < 20_000; page++) {
    const url = `https://www.okx.com/api/v5/market/history-candles?instId=${instId}&bar=${bar}&limit=100${after ? `&after=${after}` : ""}`;
    let json = null;
    for (let tries = 0; tries < 5 && !json; tries++) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        if (res.status === 429) { await sleep(2000); continue; }
        json = await res.json();
        if (json.code !== "0") { if (json.code === "50011") { json = null; await sleep(2000); continue; } throw new Error(`OKX ${instId}: ${json.msg} (${json.code})`); }
      } catch (e) { if (tries === 4) throw e; await sleep(1000 * (tries + 1)); }
    }
    const rows = json?.data || [];
    if (!rows.length) break;
    for (const r of rows) {
      const t = +r[0];
      if (r[8] === "0") continue;                    // unfinished bar
      out.push({ time: t, open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] });
    }
    const oldest = +rows[rows.length - 1][0];
    if (oldest <= start) break;
    after = String(oldest);
    if (page % 100 === 0) log(`  ${instId}: ${out.length} bars, back to ${new Date(oldest).toISOString().slice(0, 10)}`);
    await sleep(125);
  }
  const candles = out.filter(c => c.time >= start).sort((a, b) => a.time - b.time)
    .filter((c, i, a) => i === 0 || c.time !== a[i - 1].time);
  writeFileSync(file, JSON.stringify(candles));
  return candles;
}

export { BAR_MS };
