/**
 * Webull broker adapter — official Webull OpenAPI (developer.webull.com).
 *
 * Orders and positions only; market data still streams from Alpaca. Mirrors
 * the paths and request signing of Webull's Python SDK
 * (github.com/webull-inc/webull-openapi-python-sdk, v3 trading endpoints).
 *
 * .env:
 *   BROKER=webull
 *   WEBULL_APP_KEY / WEBULL_APP_SECRET   Developer Console → API Keys
 *   WEBULL_ENV=paper | live              paper = PaperTrade sandbox (default)
 *   WEBULL_ACCOUNT_ID                    optional — defaults to a stock account (pickStockAccount)
 *   WEBULL_API_HOST                      optional host override
 *
 * One-time check / token approval:  node webull.js --check
 */

import "dotenv/config";
import crypto from "crypto";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { pathToFileURL } from "url";
import { dataPath } from "./state.js";

const HOSTS = { paper: "api.sandbox.webull.com", live: "api.webull.com" };
const TOKEN_FILE = dataPath("webull-openapi-token.json");

export const WEBULL_ENV = (process.env.WEBULL_ENV || "paper").trim().toLowerCase() === "live" ? "live" : "paper";
export const WEBULL_HOST = (process.env.WEBULL_API_HOST || HOSTS[WEBULL_ENV]).trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");

const APP_KEY    = () => process.env.WEBULL_APP_KEY;
const APP_SECRET = () => process.env.WEBULL_APP_SECRET;

let accessToken = null;
let accountId   = process.env.WEBULL_ACCOUNT_ID || null;

// ── Signing ───────────────────────────────────────────────────────────────────

// Python's quote(s, safe=""): everything but A-Z a-z 0-9 - . _ ~ becomes %XX.
const quoteAll = (s) => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** x-signature for one request (HMAC-SHA256, the SDK's current signer). */
export function signRequest({ path, query = {}, body = null, host, appKey, appSecret, timestamp, nonce }) {
  const params = {
    "x-app-key": appKey,
    "x-signature-algorithm": "HMAC-SHA256",
    "x-signature-nonce": nonce,
    "x-signature-version": "1.0",
    "x-timestamp": timestamp,
    host,
  };
  for (const [k, v] of Object.entries(query)) params[k] = params[k] != null ? `${params[k]}&${v}` : String(v);
  let str = path + "&" + Object.keys(params).sort().map(k => `${k}=${params[k]}`).join("&");
  if (body != null) str += "&" + crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex").toUpperCase();
  return crypto.createHmac("sha256", appSecret + "&").update(quoteAll(str)).digest("base64");
}

async function request(method, path, { query = {}, body = null, headers = {} } = {}) {
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const nonce = crypto.randomUUID();
  const signature = signRequest({ path, query, body, host: WEBULL_HOST, appKey: APP_KEY(), appSecret: APP_SECRET(), timestamp, nonce });
  const qs = Object.keys(query).length ? "?" + new URLSearchParams(query).toString() : "";
  const res = await fetch(`https://${WEBULL_HOST}${path}${qs}`, {
    method,
    headers: {
      "x-app-key": APP_KEY(),
      "x-timestamp": timestamp,
      "x-signature": signature,
      "x-signature-algorithm": "HMAC-SHA256",
      "x-signature-version": "1.0",
      "x-signature-nonce": nonce,
      "x-version": "v3",
      "x-webull-client-source": "sdk",
      ...(accessToken ? { "x-access-token": accessToken } : {}),
      ...(body != null ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`Webull ${method} ${path} → ${res.status}: ${typeof data === "string" ? data : data?.message || data?.msg || JSON.stringify(data)}`);
  return data;
}

// ── Token (2FA) ───────────────────────────────────────────────────────────────
//
// When the account has token checking on, every call needs x-access-token. A
// new token starts PENDING until approved in the Webull app (Menu → Messages →
// OpenAPI Notifications → Check Now); unapproved after 5 min it EXPIRES. It
// then stays valid until 15 days without API calls. Sandbox tokens are NORMAL
// straight away.

function loadToken() {
  try { return existsSync(TOKEN_FILE) ? JSON.parse(readFileSync(TOKEN_FILE, "utf8")) : null; } catch { return null; }
}

async function initToken({ waitMs = 5 * 60_000, log = console.log } = {}) {
  const cfg = await request("GET", "/openapi/config");
  if (!cfg?.token_check_enabled) return null;
  const saved = loadToken();
  let t = await request("POST", "/auth/tokens/create", { body: saved?.token ? { token: saved.token } : {} });
  const save = () => writeFileSync(TOKEN_FILE, JSON.stringify({ token: t.token, expires: t.expires, status: t.status, env: WEBULL_ENV, savedAt: new Date().toISOString() }, null, 2));
  save();
  if (t.status !== "NORMAL") {
    log("[Webull] approve the API token in the Webull app: Menu → Messages → OpenAPI Notifications → Check Now (expires in 5 min)");
    const until = Date.now() + waitMs;
    while (t.status === "PENDING" && Date.now() < until) {
      await new Promise(r => setTimeout(r, 5000));
      t = await request("POST", "/auth/tokens/check", { body: { token: t.token } });
    }
    save();
  }
  if (t.status !== "NORMAL") throw new Error(`Webull token not approved (status ${t.status}) — run: node webull.js --check`);
  accessToken = t.token;
  return t;
}

// ── Account ───────────────────────────────────────────────────────────────────

export async function listAccounts() {
  const data = await request("GET", "/openapi/account/list");
  return Array.isArray(data) ? data : data?.accounts || data?.data || [];
}

/** The account stock orders go to. A login can also list events, futures and
 *  crypto accounts, in any order. Paper prefers margin, which can sell short. */
export function pickStockAccount(accounts, env = WEBULL_ENV) {
  const by = cls => accounts.find(a => a.account_class === cls);
  return (env === "paper" && by("INDIVIDUAL_MARGIN")) || accounts.find(a => /^INDIVIDUAL_/.test(a.account_class || "")) || accounts[0];
}

/** Token + account id. Call once at startup, before any order. */
export async function initWebull(opts = {}) {
  if (!APP_KEY() || !APP_SECRET()) throw new Error("WEBULL_APP_KEY and WEBULL_APP_SECRET must be set in .env");
  await initToken(opts);
  if (!accountId) {
    const accounts = await listAccounts();
    if (!accounts.length) throw new Error("Webull returned no accounts for this app key");
    accountId = pickStockAccount(accounts).account_id;
  }
  return { env: WEBULL_ENV, host: WEBULL_HOST, accountId };
}

export async function listPositions() {
  const data = await request("GET", "/trading/assets/positions/list", { query: { account_id: accountId } });
  const rows = Array.isArray(data) ? data : data?.positions || data?.data || [];
  return rows.map(p => ({ ...p, symbol: p.symbol, qty: parseFloat(p.quantity) }));
}

// ── Orders (US stocks, market, regular session) ───────────────────────────────

async function marketOrder(symbol, side, quantity) {
  const clientOrderId = crypto.randomUUID().replace(/-/g, "");
  const order = {
    client_order_id: clientOrderId,
    combo_type: "NORMAL",
    symbol,
    instrument_type: "EQUITY",
    market: "US",
    order_type: "MARKET",
    quantity: String(quantity),
    side: side.toUpperCase(),
    time_in_force: "DAY",
    support_trading_session: "CORE",
    entrust_type: "QTY",
  };
  await request("POST", "/trading/orders/place", { body: { account_id: accountId, new_orders: [order] }, headers: { category: "US_STOCK" } });
  return { id: clientOrderId, symbol, side, qty: quantity };
}

/** Same contract as the Alpaca placeOrder: a long buys ~notionalUSD of stock
 *  (fractional shares), a short sells whole shares. Returns { id }. */
export async function placeOrder(symbol, side, notionalUSD, price) {
  if (!(price > 0)) throw new Error("Webull order needs a price to size the quantity");
  const qty = side === "buy"
    ? Math.floor((notionalUSD / price) * 1e4) / 1e4
    : Math.max(1, Math.floor(notionalUSD / price));
  if (!(qty > 0)) throw new Error(`Webull ${symbol}: $${notionalUSD} buys no shares at $${price}`);
  return marketOrder(symbol, side, qty);
}

/** Flatten the whole position in `symbol`. null when there is none. */
export async function closePosition(symbol) {
  const pos = (await listPositions()).find(p => p.symbol === symbol && p.qty !== 0);
  if (!pos) return null;
  return marketOrder(symbol, pos.qty > 0 ? "sell" : "buy", Math.abs(pos.qty));
}

/** Average fill price, polling briefly; null if not filled within waitMs. */
export async function orderFillPrice(clientOrderId, waitMs = 10_000) {
  if (!clientOrderId) return null;
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    try {
      const d = await request("GET", "/trading/orders/get", { query: { account_id: accountId, client_order_id: clientOrderId } });
      const o = d?.orders?.[0] || d?.items?.[0] || d;
      const px = parseFloat(o?.filled_price);
      if (o?.status === "FILLED" && px > 0) return px;
      if (["CANCELLED", "FAILED"].includes(o?.status)) return null;
    } catch {}
    await new Promise(r => setTimeout(r, 1000));   // order detail: 2 calls / 2s
  }
  return null;
}

// ── Futures (paper account only) ──────────────────────────────────────────────

/** Broker functions for futures-paper.js. Refuses anything but the sandbox. */
export async function futuresPaperBroker() {
  if (WEBULL_ENV !== "paper" || WEBULL_HOST !== HOSTS.paper) throw new Error("futures orders are allowed only in Webull's paper account");
  const acct = (await listAccounts()).find(a => a.account_class === "FUTURES")?.account_id;
  if (!acct) throw new Error("this Webull login has no paper futures account");
  return {
    env: "paper",
    contracts: root => request("GET", "/trading/instruments/futures/contracts/list", { query: { category: "US_FUTURES", code: root } }),
    place: (symbol, side, qty, id) => request("POST", "/trading/orders/place", {
      headers: { category: "US_FUTURES" },
      body: { account_id: acct, new_orders: [{
        combo_type: "NORMAL", client_order_id: id, symbol, instrument_type: "FUTURES", market: "US",
        order_type: "MARKET", quantity: String(qty), side, time_in_force: "DAY", entrust_type: "QTY",
      }] },
    }),
    async status(id) {
      let d;
      try { d = await request("GET", "/trading/orders/get", { query: { account_id: acct, client_order_id: id } }); }
      catch (e) { if (/→ 4(04|00|17)/.test(e.message)) return { state: "unknown" }; throw e; }
      const o = d?.orders?.[0];
      if (!o) return { state: "unknown" };
      const price = parseFloat(o.filled_price);
      if (o.status === "FILLED" && price > 0) return { state: "filled", price, fees: (o.fees || []).reduce((a, f) => a + (parseFloat(f.actual_value) || 0), 0) };
      return { state: ["CANCELLED", "FAILED", "REJECTED", "EXPIRED"].includes(o.status) ? "dead" : "open" };
    },
    positions: () => request("GET", "/trading/assets/positions/list", { query: { account_id: acct } }),
  };
}

// ── CLI: node webull.js --check ───────────────────────────────────────────────

if (import.meta.url === pathToFileURL(process.argv[1] || "").href && process.argv.includes("--check")) {
  try {
    const info = await initWebull();
    console.log(`Webull ${info.env.toUpperCase()} (${info.host}) — account ${info.accountId}`);
    const positions = await listPositions();
    console.log(positions.length ? positions.map(p => `  ${p.symbol} ${p.qty}`).join("\n") : "  no open positions");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
