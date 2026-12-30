/**
 * Noise-band breakout, PAPER ONLY — a separate slot beside the router.
 *
 * Every 30 minutes from 10:00 to 15:30 ET, compare price with the 14-day noise
 * band (Zarattini, Aziz & Barbon 2024) at that time of day:
 *   above the band → long · below it → short · inside → flat
 * Always flat from 15:55. No stop order: the next check is the exit.
 *
 * Why it isn't a router strategy: the router allows one position per symbol
 * and one trade per strategy per day, closes at 15:45 and lets the predictor
 * veto entries. The version that passed testing has none of those limits.
 *
 * This module never places an order, whatever BROKER / PAPER_TRADING say. It
 * fills at the live ask / bid (spread included; no commission) and records
 * trades with source "paper". It does not count toward the daily loss limit,
 * the position limit or the router's daily trade count.
 *
 * Test results (QQQ, 0.8 bp round-trip cost): 2016-2022 +7.8 bp per day
 * traded, 7/7 years up; 2023-2026, scored once, +7.4 bp, t 2.6, 4/4 years up.
 * It did not pass on SPY, IWM, DIA, GLD or USO. See docs/noise-paper.md.
 *
 * Turn on in bot-config.json: "noisePaper": { "enabled": true, "symbols": ["QQQ"] }
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { etInfo } from "./et.js";
import { noiseBand } from "./signals.js";
import { dataPath } from "./state.js";

export const NOISE_PAPER = { id: "noise-paper", lookbackDays: 14, minDays: 10, bandMult: 1, every: 30, first: 600, last: 930, flat: 955 };
const STATE_FILE = dataPath("noise-paper-state.json");

/** NYSE 13:00 closes (July 3, the day after Thanksgiving, December 24). */
export function isHalfDay(day) {
  const [y, m, d] = day.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (m === 7 && d === 3) || (m === 12 && d === 24) || (m === 11 && dow === 5 && d >= 23 && d <= 29);
}

/** 1 long, -1 short, 0 flat, or null when this bar is not a decision point. */
export function targetSide(bars5, p = NOISE_PAPER) {
  const last = bars5?.[bars5.length - 1];
  if (!last) return null;
  const { mins } = etInfo(last.time + 300_000);
  if (mins % p.every !== 0 || mins < p.first || mins > p.last) return null;
  const band = noiseBand(bars5, p, 5);
  if (!band) return null;
  return last.close > band.upper ? 1 : last.close < band.lower ? -1 : 0;
}

/** Live fill price: ask to buy, bid to sell. Falls back to the bar close when
 *  the quote is missing, old, crossed or unusually wide. */
export async function quoteFill(symbol, side, close, { fetchFn = fetch, headers, now = Date.now() } = {}) {
  try {
    const r = await fetchFn(`https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest?feed=iex`, { headers, signal: AbortSignal.timeout(4000) });
    const q = r.ok ? (await r.json()).quote : null;
    if (q?.bp > 0 && q.ap >= q.bp && (q.ap - q.bp) / q.bp < 0.0005 && now - Date.parse(q.t) < 60_000)
      return { price: side > 0 ? q.ap : q.bp, from: "quote" };
  } catch {}
  return { price: close, from: "bar-close" };
}

export class NoisePaper {
  /**
   * @param o.record(trade)                  called for each closed trade
   * @param o.fill(symbol, side, close)      → { price, from }; default: bar close
   * @param o.persist                        keep the open position across restarts
   */
  constructor({ record = () => {}, fill = async (_s, _d, close) => ({ price: close, from: "bar-close" }), persist = false, log = () => {} } = {}) {
    Object.assign(this, { record, fill, persist, log, positions: {}, lastClose: {}, busy: new Set() });
    if (persist && existsSync(STATE_FILE)) {
      try { this.positions = JSON.parse(readFileSync(STATE_FILE, "utf8")).positions || {}; } catch {}
    }
  }

  #save() {
    if (!this.persist) return;
    try { writeFileSync(STATE_FILE, JSON.stringify({ positions: this.positions, updatedAt: new Date().toISOString() }, null, 2)); }
    catch (e) { this.log(`[NoisePaper] state save failed: ${e.message}`); }
  }

  #close(symbol, f, reason, time) {
    const p = this.positions[symbol];
    delete this.positions[symbol];
    this.#save();
    this.log(`[NoisePaper] ${symbol} close ${p.side > 0 ? "long" : "short"} @ ${f.price.toFixed(2)} (${reason}, simulated)`);
    this.record({
      symbol, strategy: NOISE_PAPER.id, side: p.side > 0 ? "buy" : "sell", source: "paper",
      entryPrice: p.entry, exitPrice: f.price, entryTime: p.entryTime, exitTime: new Date(time).toISOString(), exitReason: reason,
      fills: { entry: p.entry, exit: f.price, signalEntry: p.signalEntry, signalExit: f.signal, entryFrom: p.from, exitFrom: f.from, simulated: true },
    });
  }

  /**
   * One base bar, after it was pushed to `series`.
   * @param o { series, completed, bar, baseMinutes, canOpen }
   */
  async onBar(symbol, { series, completed, bar, baseMinutes = 1, canOpen = true }) {
    if (this.busy.has(symbol)) return;
    this.busy.add(symbol);
    try {
      const end = bar.time + baseMinutes * 60_000;
      const { day, mins } = etInfo(end);
      let pos = this.positions[symbol];
      // A position left from an earlier day means the feed or bot was down at 15:55.
      if (pos && pos.day !== day) {
        const px = pos.lastClose ?? pos.entry;
        this.#close(symbol, { price: px, signal: px, from: "last-seen" }, "missed-close", end);
        pos = null;
      }
      if (mins < 570 || mins > 960) return;
      if (pos) pos.lastClose = bar.close;
      let want = null;
      if (mins >= NOISE_PAPER.flat || isHalfDay(day)) want = 0;
      else if (completed.has(5)) want = targetSide(series.get(5));
      // Enabled mid-session or switched off: never open, but still manage exits.
      if (want === null || want === (pos?.side ?? 0)) return;
      const side = want || -pos.side;                // buy or sell on the tape
      const f = { ...(await this.fill(symbol, side, bar.close)), signal: bar.close };
      if (pos) this.#close(symbol, f, mins >= NOISE_PAPER.flat ? "eod" : want ? "reverse" : "back-in-band", end);
      if (want && canOpen) {
        this.positions[symbol] = { side: want, entry: f.price, signalEntry: bar.close, from: f.from, entryTime: new Date(end).toISOString(), day, lastClose: bar.close };
        this.#save();
        this.log(`[NoisePaper] ${symbol} ${want > 0 ? "LONG" : "SHORT"} @ ${f.price.toFixed(2)} (simulated, no order sent)`);
      }
    } finally { this.busy.delete(symbol); }
  }
}
