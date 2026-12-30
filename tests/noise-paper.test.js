import test from "node:test";
import assert from "node:assert/strict";
import { SymbolSeries } from "../signals.js";
import { NoisePaper, quoteFill, isHalfDay } from "../noise-paper.js";

// 15 quiet weekday sessions, then one whose path is given per 5-minute bar.
const DAYS = [];
for (let d = Date.UTC(2026, 0, 5, 14, 30); DAYS.length < 17; d += 86_400_000) if (![0, 6].includes(new Date(d).getUTCDay())) DAYS.push(d);
async function runDay(path, { fill, canOpen = () => true, bars = 78, setup } = {}) {
  const trades = [], series = new SymbolSeries(5);
  const np = new NoisePaper({ record: t => trades.push(t), ...(fill ? { fill } : {}) });
  const feed = async (t, c) => {
    const bar = { time: t, open: c, high: c + 0.01, low: c - 0.01, close: c, volume: 100 };
    const completed = series.push(bar);
    await np.onBar("QQQ", { series, completed, bar, baseMinutes: 5, canOpen: canOpen(t) });
  };
  for (let d = 0; d < 15; d++) for (let k = 0; k < 78; k++) await feed(DAYS[d] + k * 300_000, 100 * (1 + 0.002 * Math.sin(k / 3 + d)));
  trades.length = 0; np.positions = {};
  setup?.(np);
  for (let k = 0; k < bars; k++) await feed(DAYS[15] + k * 300_000, path(k));
  return { trades, np, feed };
}
const et = iso => { const d = new Date(Date.parse(iso) - 5 * 3600_000); return d.toISOString().slice(11, 16); };

test("goes long above the band at 10:00 and is flat at 15:55", async () => {
  const { trades, np } = await runDay(k => 100 + Math.min(k, 6) * 0.25);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].side, "buy");
  assert.equal(et(trades[0].entryTime), "10:00");
  assert.equal(et(trades[0].exitTime), "15:55");
  assert.equal(trades[0].exitReason, "eod");
  assert.equal(trades[0].source, "paper");
  assert.deepEqual(np.positions, {});
});

test("reverses to short, then goes flat back inside the band", async () => {
  // Up until 11:00, down hard until 12:00, then back to the open.
  const { trades } = await runDay(k => k === 0 ? 100 : k < 18 ? 101.5 : k < 30 ? 98.5 : 100);
  assert.deepEqual(trades.map(t => [t.side, t.exitReason]), [["buy", "reverse"], ["sell", "back-in-band"]]);
  assert.equal(trades[0].exitPrice, trades[1].entryPrice, "one fill price for the reversal");
});

test("acts only on 30-minute checks", async () => {
  const { trades } = await runDay(k => k > 6 && k < 11 ? 102 : 100);   // spike between the 10:00 and 10:30 checks
  assert.equal(trades.length, 0);
});

test("switched off: finishes the open position but opens nothing", async () => {
  const { trades, np } = await runDay(k => k === 0 ? 100 : k < 18 ? 101.5 : 98.5, { canOpen: t => t < DAYS[15] + 12 * 300_000 });
  assert.deepEqual(trades.map(t => t.exitReason), ["reverse"]);
  assert.deepEqual(np.positions, {});
});

test("a position left over from an earlier day is closed at the last price seen", async () => {
  const { trades } = await runDay(() => 100, { bars: 1, setup: np => { np.positions.QQQ = { side: 1, entry: 99, signalEntry: 99, from: "quote", entryTime: "2026-01-23T15:00:00Z", day: "2026-01-23", lastClose: 99.5 }; } });
  assert.equal(trades[0].exitReason, "missed-close");
  assert.equal(trades[0].exitPrice, 99.5);
});

test("buys at the ask, sells at the bid; bad quotes fall back to the bar close", async () => {
  const now = Date.now(), q = o => ({ now, fetchFn: async () => ({ ok: true, json: async () => ({ quote: { bp: 100, ap: 100.02, t: new Date(now).toISOString(), ...o } }) }) });
  assert.deepEqual(await quoteFill("QQQ", 1, 99, q()), { price: 100.02, from: "quote" });
  assert.deepEqual(await quoteFill("QQQ", -1, 99, q()), { price: 100, from: "quote" });
  assert.equal((await quoteFill("QQQ", 1, 99, q({ ap: 101 }))).from, "bar-close", "too wide");
  assert.equal((await quoteFill("QQQ", 1, 99, q({ t: new Date(now - 300_000).toISOString() }))).from, "bar-close", "too old");
  assert.equal((await quoteFill("QQQ", 1, 99, { now, fetchFn: async () => { throw new Error("down"); } })).price, 99);
});

test("the module cannot place orders", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../noise-paper.js", import.meta.url), "utf8");
  assert.ok(!/placeOrder|marketOrder|webull\.js|\/v2\/orders|method:/.test(src));
});

test("half-days", () => {
  assert.ok(isHalfDay("2026-11-27") && isHalfDay("2026-12-24") && isHalfDay("2025-07-03"));
  assert.ok(!isHalfDay("2026-11-20") && !isHalfDay("2026-12-23"));
});
