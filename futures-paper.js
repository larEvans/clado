/**
 * Futures orders for the simulated strategies — Webull PAPER futures account only.
 *
 * Signals come from the live ETF bars (QQQ / SPY / GLD), because Webull's
 * futures quotes are 10 minutes delayed on this plan. When a strategy in
 * noise-paper.js or paper-lab.js opens or closes, this sends the matching micro
 * contract as a market order. Each strategy keeps its own contract count, so
 * several can trade MNQ at once and even hold opposite sides (the account shows
 * the net).
 *
 * sync() compares what each strategy wants with what this module holds and
 * sends the difference. A failed or missed order is therefore retried on the
 * next bar, except that an entry more than 3 minutes old is skipped.
 *
 * Config (bot-config.json):
 *   "futures": { "enabled": true, "contracts": 1, "maxContracts": 10, "map": { "ibs": "MNQ", ... } }
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { dataPath } from "./state.js";

const STATE_FILE = dataPath("futures-paper-state.json");
const DAY = 86_400_000, FRESH_MS = 3 * 60_000;
export const POINT_VALUE = { MNQ: 2, MES: 5, MGC: 10, MYM: 0.5 };
export const DEFAULT_FUTURES_MAP = {
  "noise-paper": "MNQ", hybrid: "MNQ", ibs: "MNQ", "three-down": "MNQ", "turnaround-tuesday": "MNQ", overnight: "MNQ",
  "double-seven": "MES", "turn-of-month": "MGC",
};

/** Last safe day to hold: cash-settled index futures until the last trading
 *  day; physically delivered metals until just before the contract month. */
export const cutoff = c => c.settlement?.toUpperCase() === "CASH" ? Date.parse(c.last_trading_date)
  : Date.UTC(+c.contract_month.slice(0, 4), +c.contract_month.slice(4) - 1, 1) - 4 * DAY;

/** Nearest contract with at least `minDays` left before its cutoff. */
export function frontContract(contracts, now = Date.now(), minDays = 10) {
  return contracts.filter(c => (c.contract_type || "MONTHLY") === "MONTHLY" && cutoff(c) - now >= minDays * DAY)
    .sort((a, b) => a.contract_month.localeCompare(b.contract_month))[0] || null;
}

export class FuturesPaper {
  /**
   * @param o.broker  { env, contracts(root), place(symbol, side, qty, id), status(id) → { state: "filled"|"dead"|"open"|"unknown", price, fees } }
   */
  constructor({ broker, map = DEFAULT_FUTURES_MAP, contracts = 1, maxContracts = 10, record = () => {}, log = () => {}, persist = false, waitMs = 1000 } = {}) {
    if (broker?.env !== "paper") throw new Error("futures orders are allowed only in Webull's paper account");
    Object.assign(this, { broker, map, qty: Math.max(1, Math.floor(contracts)), maxContracts, record, log, persist, waitMs, held: {}, tried: {}, listed: {} });
    this.queue = Promise.resolve();
    if (persist && existsSync(STATE_FILE)) { try { const s = JSON.parse(readFileSync(STATE_FILE, "utf8")); this.held = s.held || {}; this.tried = s.tried || {}; } catch {} }
  }
  #save() {
    if (!this.persist) return;
    try { writeFileSync(STATE_FILE, JSON.stringify({ held: this.held, tried: this.tried, updatedAt: new Date().toISOString() }, null, 2)); }
    catch (e) { this.log(`[Futures] state save failed: ${e.message}`); }
  }
  async #front(root, now) {
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.listed[root]?.day !== day) this.listed[root] = { day, list: await this.broker.contracts(root) };
    return frontContract(this.listed[root].list, now);
  }

  /** @param wanted { strategy: { side: 1 | -1, entryTime } } for every open simulated position */
  sync(wanted, { canOpen = true, now = Date.now() } = {}) {
    return this.queue = this.queue.then(() => this.#sync(wanted, canOpen, now)).catch(e => this.log(`[Futures] ${e.message}`));
  }
  async #sync(wanted, canOpen, now) {
    for (const st of new Set([...Object.keys(this.held), ...Object.keys(wanted)])) {
      try { await this.#one(st, wanted[st], canOpen, now); } catch (e) { this.log(`[Futures] ${st}: ${e.message}`); }
    }
  }

  async #one(st, want, canOpen, now) {
    let h = this.held[st];
    if (h?.pending && !(await this.#settle(st))) return;                    // still working: ask again next bar
    h = this.held[st];
    if (h) {
      const expiring = h.cutoff - now < 5 * DAY;
      if (want && want.side === h.side && want.entryTime === h.signalTime && !expiring) return;
      await this.#send(st, "exit", -h.side, h.symbol, h.qty, now);
      if (this.held[st]) return;                                            // exit not confirmed yet
      if (expiring && want?.side === h.side && canOpen) return this.#open(st, want, now);   // roll to the next contract
    }
    if (want && canOpen && this.map[st] && this.tried[st] !== want.entryTime && now - Date.parse(want.entryTime) <= FRESH_MS) await this.#open(st, want, now);
  }

  async #open(st, want, now) {
    const root = this.map[st];
    const open = Object.values(this.held).reduce((a, h) => a + h.qty, 0);
    if (open + this.qty > this.maxContracts) { this.log(`[Futures] ${st} skipped: ${open} contracts already open (limit ${this.maxContracts})`); this.tried[st] = want.entryTime; return; }
    const c = await this.#front(root, now);
    if (!c) throw new Error(`no ${root} contract to trade`);
    this.tried[st] = want.entryTime;                                        // one attempt per signal
    this.held[st] = { root, symbol: c.symbol, side: want.side, qty: this.qty, signalTime: want.entryTime, cutoff: cutoff(c) };
    await this.#send(st, "entry", want.side, c.symbol, this.qty, now);
  }

  async #send(st, kind, side, symbol, qty, now) {
    const id = globalThis.crypto.randomUUID().replace(/-/g, "");
    this.held[st].pending = { id, kind, at: now };
    this.#save();                                                           // saved first: a crash can't lose track of an order
    try { await this.broker.place(symbol, side > 0 ? "BUY" : "SELL", qty, id); }
    catch (e) { this.log(`[Futures] ${st} ${kind} ${symbol}: ${e.message}`); }
    await this.#settle(st);
  }

  /** Resolve the pending order. true when nothing is pending any more. */
  async #settle(st) {
    const h = this.held[st], { id, kind } = h.pending;
    let r = { state: "open" };
    for (let i = 0; i < 6; i++) {
      r = await this.broker.status(id).catch(() => ({ state: "error" }));
      if (r.state === "filled" || r.state === "dead") break;
      if (r.state === "unknown" && i >= 2) { r = { state: "dead" }; break; }   // the broker has no such order
      await new Promise(z => setTimeout(z, this.waitMs));
    }
    if (r.state !== "filled" && r.state !== "dead") return false;
    delete h.pending;
    const at = new Date().toISOString();
    if (r.state === "dead") {
      this.log(`[Futures] ${st} ${kind} ${h.symbol} not filled${kind === "exit" ? " — will retry" : ""}`);
      if (kind === "entry") delete this.held[st];
    } else if (kind === "entry") {
      Object.assign(h, { entry: r.price, entryAt: at, fees: r.fees || 0 });
      this.log(`[Futures] ${st} ${h.side > 0 ? "BOUGHT" : "SOLD"} ${h.qty} ${h.symbol} @ ${r.price} (Webull paper)`);
    } else {
      delete this.held[st];
      const fees = (h.fees || 0) + (r.fees || 0), usd = h.side * (r.price - h.entry) * POINT_VALUE[h.root] * h.qty - fees;
      this.log(`[Futures] ${st} closed ${h.qty} ${h.symbol} @ ${r.price}: ${usd >= 0 ? "+" : "-"}$${Math.abs(usd).toFixed(2)} (Webull paper)`);
      this.record({
        symbol: h.symbol, strategy: `futures-${st}`, side: h.side > 0 ? "buy" : "sell", source: "paper-account",
        entryPrice: h.entry, exitPrice: r.price, entryTime: h.entryAt, exitTime: at, exitReason: "signal",
        fills: { entry: h.entry, exit: r.price, contracts: h.qty, fees: +fees.toFixed(2), pnlUSD: +usd.toFixed(2) },
      });
    }
    this.#save();
    return true;
  }
}
