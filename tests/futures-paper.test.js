import test from "node:test";
import assert from "node:assert/strict";
import { FuturesPaper, frontContract } from "../futures-paper.js";
import { pickStockAccount } from "../webull.js";

const idx = (symbol, m, last) => ({ symbol, contract_month: m, last_trading_date: last, settlement: "CASH", contract_type: "MONTHLY" });
const MNQ = [idx("MNQH7", "202703", "2027-03-19"), idx("MNQM7", "202706", "2027-06-17")];
const T0 = Date.parse("2027-01-05T15:00:00Z"), iso = t => new Date(t).toISOString();
function setup({ fail = {}, ...o } = {}) {
  const orders = [], trades = [], st = {};
  let px = 28000;
  const broker = { env: "paper", contracts: async () => MNQ,
    place: async (symbol, side, qty, id) => { orders.push(`${side} ${qty} ${symbol}`); st[id] = fail[orders.length] || "filled"; if (st[id] === "throw") { st[id] = "unknown"; throw new Error("network"); } },
    status: async id => ({ state: st[id] ?? "unknown", price: px, fees: 0.73 }) };
  return { orders, trades, st, setPx: v => px = v, f: new FuturesPaper({ broker, record: t => trades.push(t), waitMs: 0, ...o }) };
}
const want = (side, t = T0) => ({ ibs: { side, entryTime: iso(t) } });

test("opens and closes one micro contract and records dollars after fees", async () => {
  const x = setup();
  await x.f.sync(want(1), { now: T0 });
  await x.f.sync(want(1), { now: T0 + 60_000 });
  assert.deepEqual(x.orders, ["BUY 1 MNQH7"], "no repeat order while held");
  x.setPx(28010);
  await x.f.sync({}, { now: T0 + 120_000 });
  assert.deepEqual(x.orders, ["BUY 1 MNQH7", "SELL 1 MNQH7"]);
  assert.equal(x.trades[0].fills.pnlUSD, 18.54);
  assert.equal(x.trades[0].strategy, "futures-ibs");
  assert.equal(x.trades[0].source, "paper-account");
});

test("a reversal closes, then opens the other side", async () => {
  const x = setup();
  await x.f.sync(want(1), { now: T0 });
  await x.f.sync(want(-1, T0 + 60_000), { now: T0 + 60_000 });
  assert.deepEqual(x.orders, ["BUY 1 MNQH7", "SELL 1 MNQH7", "SELL 1 MNQH7"]);
  assert.equal(x.f.held.ibs.side, -1);
});

test("strategies hold separately in the same contract", async () => {
  const x = setup();
  await x.f.sync({ ...want(1), hybrid: { side: -1, entryTime: iso(T0) } }, { now: T0 });
  await x.f.sync({ hybrid: { side: -1, entryTime: iso(T0) } }, { now: T0 });
  assert.deepEqual(x.orders, ["BUY 1 MNQH7", "SELL 1 MNQH7", "SELL 1 MNQH7"]);
  assert.deepEqual(Object.keys(x.f.held), ["hybrid"]);
});

test("old signals, unmapped strategies and switched-off futures send nothing", async () => {
  const x = setup();
  await x.f.sync(want(1), { now: T0 + 10 * 60_000 });
  await x.f.sync({ "trend-ma": { side: 1, entryTime: iso(T0) } }, { now: T0 });
  await x.f.sync(want(1), { now: T0, canOpen: false });
  assert.deepEqual(x.orders, []);
});

test("a failed entry is not repeated; a failed exit is", async () => {
  const x = setup({ fail: { 1: "dead" } });
  await x.f.sync(want(1), { now: T0 });
  await x.f.sync(want(1), { now: T0 + 60_000 });
  assert.equal(x.orders.length, 1);
  const y = setup({ fail: { 2: "throw" } });
  await y.f.sync(want(1), { now: T0 });
  await y.f.sync({}, { now: T0 });
  assert.ok(y.f.held.ibs, "still held after the failed exit");
  await y.f.sync({}, { now: T0 });
  assert.deepEqual(y.orders, ["BUY 1 MNQH7", "SELL 1 MNQH7", "SELL 1 MNQH7"]);
  assert.deepEqual(y.f.held, {});
});

test("an order still working is not sent twice", async () => {
  const x = setup({ fail: { 1: "open" } });
  await x.f.sync(want(1), { now: T0 });
  await x.f.sync(want(1), { now: T0 });
  assert.equal(x.orders.length, 1);
  for (const id in x.st) x.st[id] = "filled";
  await x.f.sync(want(1), { now: T0 });
  assert.equal(x.f.held.ibs.entry, 28000);
});

test("contract limit", async () => {
  const x = setup({ maxContracts: 1 });
  await x.f.sync({ ...want(1), hybrid: { side: 1, entryTime: iso(T0) } }, { now: T0 });
  assert.equal(x.orders.length, 1);
});

test("rolls before expiry; picks contracts with time left; metals leave before delivery", async () => {
  const x = setup();
  await x.f.sync(want(1), { now: T0 });
  await x.f.sync(want(1), { now: Date.parse("2027-03-15T15:00:00Z") });
  assert.deepEqual(x.orders, ["BUY 1 MNQH7", "SELL 1 MNQH7", "BUY 1 MNQM7"]);
  const gold = [["MGCG7", "202702", "2027-02-24"], ["MGCJ7", "202704", "2027-04-28"]].map(a => ({ ...idx(...a), settlement: "PHYSICAL" }));
  assert.equal(frontContract(gold, Date.parse("2026-12-30")).symbol, "MGCG7");
  assert.equal(frontContract(gold, Date.parse("2027-01-28")).symbol, "MGCJ7");
});

test("refuses any account that is not paper", () => {
  assert.throws(() => new FuturesPaper({ broker: { env: "live" } }), /only in Webull's paper account/);
});

test("stock orders never default to an events, futures or crypto account", () => {
  const a = ["EVENTS_CASH", "INDIVIDUAL_CASH", "FUTURES", "INDIVIDUAL_MARGIN", "CRYPTO"].map(account_class => ({ account_class }));
  assert.equal(pickStockAccount(a, "paper").account_class, "INDIVIDUAL_MARGIN");
  assert.equal(pickStockAccount(a, "live").account_class, "INDIVIDUAL_CASH");
});
