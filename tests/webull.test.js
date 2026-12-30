import { test } from "node:test";
import assert from "node:assert/strict";

process.env.WEBULL_APP_KEY = "KEY";
process.env.WEBULL_APP_SECRET = "SECRET";
process.env.WEBULL_ACCOUNT_ID = "ACC1";
process.env.WEBULL_ENV = "paper";
const webull = await import("../webull.js");

// Records every request and answers from `routes` (path → response body).
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const body = routes[u.pathname];
    return { ok: true, status: 200, text: async () => JSON.stringify(typeof body === "function" ? body() : body ?? {}) };
  };
  return calls;
}

const base = { host: "api.sandbox.webull.com", appKey: "KEY", appSecret: "SECRET", timestamp: "2026-11-11T15:00:00Z", nonce: "n1" };

test("paper is the default environment and points at the PaperTrade sandbox", () => {
  assert.equal(webull.WEBULL_ENV, "paper");
  assert.equal(webull.WEBULL_HOST, "api.sandbox.webull.com");
});

test("signature is deterministic and covers path, query and body", () => {
  const sig = webull.signRequest({ ...base, path: "/trading/orders/get", query: { account_id: "ACC1" } });
  assert.match(sig, /^[A-Za-z0-9+/]+=*$/);
  assert.equal(sig, webull.signRequest({ ...base, path: "/trading/orders/get", query: { account_id: "ACC1" } }));
  assert.notEqual(sig, webull.signRequest({ ...base, path: "/trading/orders/get", query: { account_id: "ACC2" } }));
  assert.notEqual(sig, webull.signRequest({ ...base, path: "/trading/orders/list", query: { account_id: "ACC1" } }));
  const withBody = webull.signRequest({ ...base, path: "/trading/orders/place", body: { a: 1 } });
  assert.notEqual(withBody, webull.signRequest({ ...base, path: "/trading/orders/place", body: { a: 2 } }));
  assert.notEqual(withBody, webull.signRequest({ ...base, path: "/trading/orders/place" }));
});

test("a long buys fractional shares worth the notional; the order is a US market DAY order", async () => {
  const calls = stubFetch({});
  const order = await webull.placeOrder("SPY", "buy", 100, 600);
  const req = calls[0];
  assert.equal(req.path, "/trading/orders/place");
  assert.equal(req.headers.category, "US_STOCK");
  assert.equal(req.headers["x-version"], "v3");
  assert.equal(req.body.account_id, "ACC1");
  const o = req.body.new_orders[0];
  assert.equal(o.quantity, "0.1666");
  assert.deepEqual([o.side, o.order_type, o.time_in_force, o.market, o.entrust_type], ["BUY", "MARKET", "DAY", "US", "QTY"]);
  assert.equal(order.id, o.client_order_id);
});

test("a short sells whole shares, at least one", async () => {
  const calls = stubFetch({});
  await webull.placeOrder("SPY", "sell", 100, 600);
  assert.equal(calls[0].body.new_orders[0].quantity, "1");
  assert.equal(calls[0].body.new_orders[0].side, "SELL");
});

test("closePosition sells the whole long, buys back a short, and is a no-op when flat", async () => {
  let calls = stubFetch({ "/trading/assets/positions/list": [{ symbol: "QQQ", quantity: "0.25" }, { symbol: "IWM", quantity: "-2" }] });
  await webull.closePosition("QQQ");
  assert.deepEqual([calls[1].body.new_orders[0].side, calls[1].body.new_orders[0].quantity], ["SELL", "0.25"]);
  await webull.closePosition("IWM");
  assert.deepEqual([calls[3].body.new_orders[0].side, calls[3].body.new_orders[0].quantity], ["BUY", "2"]);
  calls = stubFetch({ "/trading/assets/positions/list": [] });
  assert.equal(await webull.closePosition("DIA"), null);
  assert.equal(calls.length, 1);
});

test("orderFillPrice reads the filled price from the order detail", async () => {
  stubFetch({ "/trading/orders/get": { orders: [{ status: "FILLED", filled_price: "601.23" }] } });
  assert.equal(await webull.orderFillPrice("abc", 2000), 601.23);
  stubFetch({ "/trading/orders/get": { orders: [{ status: "FAILED" }] } });
  assert.equal(await webull.orderFillPrice("abc", 2000), null);
});
