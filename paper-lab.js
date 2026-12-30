/**
 * Paper lab — extra strategies, each in its own simulated slot.
 *
 * Slots never place orders, whatever BROKER / PAPER_TRADING say. They fill at
 * the live ask / bid (noise-paper.js quoteFill), hold their own position, and
 * ignore the router's one-position-per-symbol rule, predictor veto, loss limit
 * and learned parameters, so each result is that strategy alone. Trades are
 * recorded as "paper-<strategy>", source "paper".
 *
 * Selection and evidence: docs/strategy-lab.md.
 * Config (bot-config.json): "paperLab": { "enabled": true, "slots": [{ "strategy": "ibs", "symbol": "QQQ" }] }
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { etInfo } from "./et.js";
import { nativeCandidate, updatePosition, STRATEGY_TF } from "./signals.js";
import { isHalfDay } from "./noise-paper.js";
import { dataPath } from "./state.js";

const STATE_FILE = dataPath("paper-lab-state.json");

export const DEFAULT_SLOTS = [
  { strategy: "three-down", symbol: "QQQ" }, { strategy: "ibs", symbol: "QQQ" },
  { strategy: "hybrid", symbol: "QQQ" }, { strategy: "turn-of-month", symbol: "GLD" },
  { strategy: "turnaround-tuesday", symbol: "QQQ" }, { strategy: "double-seven", symbol: "SPY" },
  { strategy: "overnight", symbol: "QQQ" }, { strategy: "trend-ma", symbol: "DIA" },
];

// ── NYSE calendar (full closures), for "sessions left this month" ────────────
const ymd = d => d.toISOString().slice(0, 10);
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const nth = (y, m, dow, n) => { const f = utc(y, m, 1); return utc(y, m, 1 + (dow - f.getUTCDay() + 7) % 7 + (n - 1) * 7); };
function easter(y) {
  const a = y % 19, b = y / 100 | 0, c = y % 100, h = (19 * a + b - (b >> 2) - ((b - ((b + 8) / 25 | 0) + 1) / 3 | 0) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * (c >> 2) - h - c % 4) % 7, m = (a + 11 * h + 22 * l) / 451 | 0, x = h + l - 7 * m + 114;
  return utc(y, x / 31 | 0, x % 31 + 1);
}
export function nyseHolidays(y) {
  const obs = (m, d) => { const x = utc(y, m, d), w = x.getUTCDay(); if (w === 0) x.setUTCDate(d + 1); if (w === 6) x.setUTCDate(d - 1); return ymd(x); };
  const may31 = utc(y, 5, 31), gf = easter(y); gf.setUTCDate(gf.getUTCDate() - 2);
  return new Set([
    ...(utc(y, 1, 1).getUTCDay() === 6 ? [] : [obs(1, 1)]),       // a Saturday New Year is not moved to Friday
    ymd(nth(y, 1, 1, 3)), ymd(nth(y, 2, 1, 3)), ymd(gf), ymd(utc(y, 5, 31 - (may31.getUTCDay() + 6) % 7)),
    ...(y >= 2022 ? [obs(6, 19)] : []), obs(7, 4), ymd(nth(y, 9, 1, 1)), ymd(nth(y, 11, 4, 4)), obs(12, 25),
  ]);
}
/** Scheduled sessions after `day` in the same month. */
export function sessionsLeft(day) {
  const [y, m, d] = day.split("-").map(Number), hol = nyseHolidays(y);
  let n = 0;
  for (let x = utc(y, m, d + 1); x.getUTCMonth() === m - 1; x.setUTCDate(x.getUTCDate() + 1))
    if (![0, 6].includes(x.getUTCDay()) && !hol.has(ymd(x))) n++;
  return n;
}

// ── Daily rules, decided at 15:55 (12:55 on half-days) ───────────────────────
// c = closes with today's price last; today = { day, high, low }.
const sma = (c, n) => c.length > n ? c.slice(-1 - n, -1).reduce((a, b) => a + b, 0) / n : NaN;
const at = (c, k) => c[c.length - 1 - k];
const upTrend = c => at(c, 0) > sma(c, 200);
const dow = day => new Date(day + "T12:00:00Z").getUTCDay();
export const DAILY = {
  "ibs":                { enter: ({ c, today }) => today.high > today.low && (at(c, 0) - today.low) / (today.high - today.low) < 0.2, exit: () => true },
  "turnaround-tuesday": { enter: ({ c, today }) => dow(today.day) === 1 && at(c, 0) < at(c, 1), exit: () => true },
  "three-down":         { enter: ({ c }) => upTrend(c) && at(c, 0) < at(c, 1) && at(c, 1) < at(c, 2) && at(c, 2) < at(c, 3), exit: ({ c }) => at(c, 0) > at(c, 1) },
  "double-seven":       { enter: ({ c }) => upTrend(c) && at(c, 0) <= Math.min(...c.slice(-7, -1)), exit: ({ c }) => at(c, 0) >= Math.max(...c.slice(-7, -1)) },
  "turn-of-month":      { enter: ({ today }) => sessionsLeft(today.day) === 1, exit: ({ D, today, pos }) => pos.day.slice(0, 7) !== today.day.slice(0, 7) && D.filter(d => d.day.startsWith(today.day.slice(0, 7))).length >= 3 },
  "overnight":          { enter: () => true, exit: () => false, exitAtOpen: true },
};

export class PaperLab {
  constructor({ slots = DEFAULT_SLOTS, record = () => {}, fill = async (_s, _d, px) => ({ price: px, from: "bar-close" }), persist = false, log = () => {}, nearTargetPct = 5 } = {}) {
    Object.assign(this, { record, fill, persist, log, nearTargetPct, state: {}, busy: new Set() });
    if (persist && existsSync(STATE_FILE)) { try { this.state = JSON.parse(readFileSync(STATE_FILE, "utf8")).state || {}; } catch {} }
    this.setSlots(slots);
  }
  setSlots(slots) {
    this.slots = (slots || []).filter(s => {
      const ok = s?.symbol && (DAILY[s.strategy] || STRATEGY_TF[s.strategy]);
      if (!ok) this.log(`[PaperLab] ignored unknown slot ${JSON.stringify(s)}`);
      return ok;
    });
  }
  get symbols() { return [...new Set([...this.slots.map(s => s.symbol), ...Object.keys(this.state).filter(k => this.state[k].pos).map(k => k.split("|")[1])])]; }
  #st(key) { return this.state[key] ??= { pos: null, tradedDay: null, decidedDay: null }; }
  #save() {
    if (!this.persist) return;
    try { writeFileSync(STATE_FILE, JSON.stringify({ slots: this.slots, state: this.state, updatedAt: new Date().toISOString() }, null, 2)); }
    catch (e) { this.log(`[PaperLab] state save failed: ${e.message}`); }
  }

  async #open(key, sig, px, end) {
    const [strategy, symbol] = key.split("|"), s = this.#st(key), { day } = etInfo(end), dir = sig.side === "buy" ? 1 : -1;
    s.tradedDay = day;
    const f = await this.fill(symbol, dir, px);
    s.pos = { ...sig, entry: f.price, initialStop: sig.stop, signalEntry: px, from: f.from, day, entryTime: new Date(end).toISOString(), lastClose: px };
    this.#save();
    this.log(`[PaperLab] ${strategy} ${symbol} ${dir > 0 ? "LONG" : "SHORT"} @ ${f.price.toFixed(2)} (simulated, no order sent)`);
  }
  async #close(key, px, reason, end, live = true) {
    const [strategy, symbol] = key.split("|"), s = this.#st(key), p = s.pos, dir = p.side === "buy" ? 1 : -1;
    const f = live ? await this.fill(symbol, -dir, px) : { price: px, from: "last-seen" };
    s.pos = null;
    this.#save();
    this.log(`[PaperLab] ${strategy} ${symbol} close @ ${f.price.toFixed(2)} (${reason}, simulated)`);
    this.record({
      symbol, strategy: `paper-${strategy}`, side: p.side, source: "paper", entryPrice: p.entry, exitPrice: f.price,
      entryTime: p.entryTime, exitTime: new Date(end).toISOString(), exitReason: reason,
      fills: { entry: p.entry, exit: f.price, signalEntry: p.signalEntry, signalExit: px, entryFrom: p.from, exitFrom: f.from, simulated: true },
    });
  }

  /** One base bar for `symbol`, after it was pushed to `series`. */
  async onBar(symbol, { series, completed, bar, baseMinutes = 1, enabled = true }) {
    const keys = new Set([...this.slots.filter(s => s.symbol === symbol).map(s => `${s.strategy}|${symbol}`),
      ...Object.keys(this.state).filter(k => k.endsWith(`|${symbol}`) && this.state[k].pos)]);
    const active = new Set(enabled ? this.slots.map(s => `${s.strategy}|${s.symbol}`) : []);
    for (const key of keys) {
      if (this.busy.has(key)) continue;
      this.busy.add(key);
      try { await this.#slot(key, { series, completed, bar, end: bar.time + baseMinutes * 60_000, canOpen: active.has(key) }); }
      catch (e) { this.log(`[PaperLab] ${key}: ${e.message}`); }
      finally { this.busy.delete(key); }
    }
  }

  async #slot(key, x) {
    const strategy = key.split("|")[0], { day, mins } = etInfo(x.end);
    if (mins <= 570 || mins > 960 || (isHalfDay(day) && mins > 780)) return;
    return DAILY[strategy] ? this.#daily(key, DAILY[strategy], x, day, mins) : this.#bars(key, strategy, x, day, mins);
  }

  async #daily(key, rule, { series, bar, end, canOpen }, day, mins) {
    const s = this.#st(key);
    if (s.pos && rule.exitAtOpen && s.pos.day !== day) await this.#close(key, bar.close, "open", end);
    if (mins < (isHalfDay(day) ? 775 : 955) || s.decidedDay === day) return;
    const D = series.daily, today = D[D.length - 1];
    if (today?.day !== day) return;
    s.decidedDay = day;
    const c = D.map(d => d.close); c[c.length - 1] = bar.close;
    const ctx = { c, D, today, pos: s.pos };
    if (s.pos && s.pos.day !== day && rule.exit(ctx)) await this.#close(key, bar.close, "rule", end);
    if (!s.pos && canOpen && rule.enter(ctx)) await this.#open(key, { side: "buy" }, bar.close, end);
    this.#save();
  }

  /** Router strategies, with the router's clock rules: entries 9:45–15:45, one a day, flat 15:45. */
  async #bars(key, strategy, { series, completed, bar, end, canOpen }, day, mins) {
    const s = this.#st(key), p = s.pos;
    if (p) {
      if (!p.overnight && p.day !== day) return this.#close(key, p.lastClose, "missed-close", end, false);
      if (!p.overnight && mins >= (p.eodMins ?? 945)) return this.#close(key, bar.close, "eod", end);
      p.lastClose = bar.close;
      const ex = updatePosition(p, bar, { series, completedTfs: completed, nearTargetPct: this.nearTargetPct });
      if (ex) await this.#close(key, ex.exitPrice, ex.exitReason, end);
      return;
    }
    if (!canOpen || s.tradedDay === day || mins < 585) return;
    const sig = nativeCandidate(strategy, series, completed);
    if (sig && (sig.overnight || mins < (sig.eodMins ?? 945))) await this.#open(key, sig, bar.close, end);
  }
}
