/**
 * Alpaca WebSocket 1-minute bar stream
 *
 * Supports two feeds via the `feed` constructor option:
 *   - "stocks" (default): wss://stream.data.alpaca.markets/v2/iex
 *   - "crypto"          : wss://stream.data.alpaca.markets/v1beta3/crypto/us
 *
 * Both use the same auth + subscribe protocol. Crypto symbols are formatted
 * with a slash ("BTC/USD"). Crypto markets trade 24/7.
 *
 * Node 22 built-in WebSocket — no extra dependencies
 * Emits: 'connected', 'disconnected', 'bar', 'trade', 'error'
 */

import { EventEmitter } from "events";

const FEED_URLS = {
  stocks: "wss://stream.data.alpaca.markets/v2/iex",
  crypto: "wss://stream.data.alpaca.markets/v1beta3/crypto/us",
};

export class AlpacaStream extends EventEmitter {
  #ws         = null;
  #symbols    = [];
  #authed     = false;
  #closing    = false;
  #retryDelay = 3000;
  #feed       = "stocks";
  #wsUrl      = FEED_URLS.stocks;
  #lastMsgAt  = 0;
  #watchdog   = null;
  // A connection can die silently (PC sleep, network change): no "close"
  // event, no data, and nothing reconnects. During regular hours SPY-class
  // symbols trade every second, so this long without a message = dead.
  #staleMs    = parseInt(process.env.STREAM_STALE_MS || "300000");

  #stats = { connects: 0, authed: 0, messages: 0, bars: 0, trades: 0, subscription: null, lastError: null, lastEvent: null };

  /** Time of the last message from Alpaca (ms), for health checks. */
  get lastMessageAt() { return this.#lastMsgAt; }

  /** Counters + last subscription/error, for the bot heartbeat. */
  get stats() { return { ...this.#stats }; }

  constructor(symbols = ["SPY"], opts = {}) {
    super();
    this.#symbols = [].concat(symbols);
    this.#feed    = opts.feed === "crypto" ? "crypto" : "stocks";
    this.#wsUrl   = opts.url || FEED_URLS[this.#feed];   // opts.url: e.g. Alpaca's test stream (FAKEPACA)
  }

  get feed() { return this.#feed; }

  connect() {
    this.#closing = false;
    this.#open();
    clearInterval(this.#watchdog);
    this.#watchdog = setInterval(() => this.#checkStale(), 60_000);
  }

  /** Stocks: regular session on a weekday (ET). Crypto: always. */
  #shouldBeFlowing() {
    if (this.#feed === "crypto") return true;
    const now = new Date();
    const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
    const day = et.getDay(), mins = et.getHours() * 60 + et.getMinutes();
    return day >= 1 && day <= 5 && mins >= 9 * 60 + 35 && mins < 16 * 60;
  }

  #checkStale() {
    if (this.#closing || !this.#authed || !this.#shouldBeFlowing()) return;
    const quiet = Date.now() - this.#lastMsgAt;
    if (quiet < this.#staleMs) return;
    console.warn(`[Stream] ${this.#feed}: no data for ${Math.round(quiet / 60000)} min during market hours — connection is dead, reconnecting`);
    this.#reopen();
  }

  /** Abandon the current socket (it may never fire "close") and start fresh. */
  #reopen() {
    const old = this.#ws;
    this.#ws = null;
    this.#authed = false;
    if (old) { old.__abandoned = true; try { old.close(); } catch {} }
    this.emit("disconnected");
    this.#open();
  }

  #open() {
    const ws = new WebSocket(this.#wsUrl);
    this.#ws  = ws;
    this.#lastMsgAt = Date.now();
    this.#stats.connects++;
    // A connect attempt that never opens (or never authenticates) is retried.
    const connectTimer = setTimeout(() => {
      if (this.#ws === ws && !this.#authed && !this.#closing) {
        console.warn(`[Stream] ${this.#feed}: no authenticated connection after 30s — retrying`);
        this.#reopen();
      }
    }, 30_000);

    ws.addEventListener("open", () => {
      this.#retryDelay = 3000;
      ws.send(JSON.stringify({
        action: "auth",
        key:    process.env.ALPACA_API_KEY,
        secret: process.env.ALPACA_SECRET_KEY,
      }));
    });

    ws.addEventListener("message", ({ data }) => {
      if (ws.__abandoned) return;
      this.#lastMsgAt = Date.now();
      let msgs;
      try { msgs = JSON.parse(data); } catch { return; }
      for (const msg of [].concat(msgs)) {
        this.#stats.messages++;
        switch (msg.T) {
          case "success":
            if (msg.msg === "authenticated") {
              this.#authed = true;
              this.#stats.authed++;
              this.#stats.lastEvent = `authenticated ${new Date().toISOString()}`;
              this.#subscribe();
              this.emit("connected");
            }
            break;
          case "subscription":
            this.#stats.subscription = { bars: msg.bars, trades: msg.trades, at: new Date().toISOString() };
            break;
          case "error":
            this.#stats.lastError = `${msg.code} ${msg.msg} @ ${new Date().toISOString()}`;
            if (msg.code === 406) {
              // Connection limit — back off 60s so the old connection can expire
              this.#retryDelay = 60_000;
              console.warn("[Stream] Connection limit (406) — waiting 60s before retry");
            }
            if (msg.code === 402) {
              // Auth failed — usually wrong keys, but can be transient: retry slowly
              this.#retryDelay = 300_000;
              console.error("[Stream] Auth failed (402) — check ALPACA_API_KEY / ALPACA_SECRET_KEY; retrying in 5 min");
            }
            this.emit("error", new Error(`Alpaca stream: ${msg.msg} (code ${msg.code})`));
            break;
          case "b":
            this.#stats.bars++;
            this.emit("bar", {
              symbol: msg.S,
              time:   new Date(msg.t).getTime(),
              open:   msg.o,
              high:   msg.h,
              low:    msg.l,
              close:  msg.c,
              volume: msg.v,
            });
            break;
          case "t":
            this.#stats.trades++;
            this.emit("trade", {
              symbol: msg.S,
              price:  msg.p,
              size:   msg.s,
              time:   new Date(msg.t).getTime(),
            });
            break;
        }
      }
    });

    ws.addEventListener("close", () => {
      clearTimeout(connectTimer);
      if (ws.__abandoned || this.#ws !== ws) return;           // already replaced by #reopen
      this.#authed = false;
      this.emit("disconnected");
      if (!this.#closing) {
        const delay = this.#retryDelay;
        this.#retryDelay = Math.min(this.#retryDelay * 1.5, Math.max(30000, delay));
        console.log(`[Stream] Disconnected — reconnecting in ${(delay / 1000).toFixed(0)}s`);
        setTimeout(() => this.#open(), delay);
      }
    });

    ws.addEventListener("error", () => {
      // close event handles reconnect; nothing more needed here
    });
  }

  #subscribe() {
    if (this.#ws && this.#authed && this.#symbols.length > 0) {
      this.#ws.send(JSON.stringify({
        action: "subscribe",
        bars:   this.#symbols,
        trades: this.#symbols,
      }));
    }
  }

  /** Replace the subscription list at runtime */
  updateSymbols(symbols) {
    this.#symbols = [].concat(symbols);
    this.#subscribe();
  }

  close() {
    this.#closing = true;
    clearInterval(this.#watchdog);
    if (this.#ws) this.#ws.close();
  }
}
