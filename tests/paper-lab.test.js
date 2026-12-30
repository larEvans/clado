import test from "node:test";
import assert from "node:assert/strict";
import { SymbolSeries } from "../signals.js";
import { PaperLab, DAILY, DEFAULT_SLOTS, nyseHolidays, sessionsLeft } from "../paper-lab.js";

// Sessions given as [day, closing price]; each day runs in 5-minute bars at that price.
async function run(strategy, days, { enabled = () => true, state, lowFirst = false } = {}) {
  const trades = [], series = new SymbolSeries(5), lab = new PaperLab({ slots: [{ strategy, symbol: "X" }], record: t => trades.push(t) });
  if (state) lab.state[`${strategy}|X`] = state;
  for (const [day, px] of days) {
    const open = Date.parse(day + "T14:30:00Z");
    for (let k = 0; k < 78; k++) {
      const c = k === 0 && lowFirst ? px + 5 : px;
      const bar = { time: open + k * 300_000, open: c, high: c + 0.1, low: c - 0.1, close: c, volume: 100 };
      const completed = series.push(bar);
      await lab.onBar("X", { series, completed, bar, baseMinutes: 5, enabled: enabled(day) });
    }
  }
  return { trades, pos: lab.state[`${strategy}|X`]?.pos };
}
const day = iso => iso.slice(0, 10);

test("ibs: buys a close near the low at 15:55, sells the next 15:55", async () => {
  const { trades } = await run("ibs", [["2026-01-06", 100], ["2026-01-07", 101]], { lowFirst: true, enabled: d => d === "2026-01-06" });
  assert.equal(trades.length, 1);
  assert.equal(trades[0].strategy, "paper-ibs");
  assert.equal(trades[0].source, "paper");
  assert.ok(trades[0].entryTime.includes("20:55") && trades[0].exitTime.includes("20:55"));
  assert.equal(trades[0].exitPrice, 101);
});

test("turnaround-tuesday: only after a down Monday, out on Tuesday", async () => {
  const { trades, pos } = await run("turnaround-tuesday", [["2026-01-09", 100], ["2026-01-12", 99], ["2026-01-13", 100], ["2026-01-14", 98]]);
  assert.deepEqual(trades.map(t => [day(t.entryTime), day(t.exitTime)]), [["2026-01-12", "2026-01-13"]]);
  assert.equal(pos, null);
});

test("overnight: sells at the next open and buys again at 15:55", async () => {
  const { trades, pos } = await run("overnight", [["2026-01-06", 100], ["2026-01-07", 102]]);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].exitReason, "open");
  assert.ok(trades[0].exitTime.includes("14:35"));
  assert.equal(pos.day, "2026-01-07");
});

test("turn-of-month: buys with one session left, sells the third session", async () => {
  const { trades } = await run("turn-of-month", ["2026-01-28", "2026-01-29", "2026-01-30", "2026-02-02", "2026-02-03", "2026-02-04", "2026-02-05"].map(d => [d, 100]));
  assert.deepEqual(trades.map(t => [day(t.entryTime), day(t.exitTime)]), [["2026-01-29", "2026-02-04"]]);
});

test("three-down and double-seven rules", () => {
  const up = Array.from({ length: 205 }, (_, i) => 100 + i);
  assert.ok(DAILY["three-down"].enter({ c: [...up, 303, 302, 301] }));
  assert.ok(!DAILY["three-down"].enter({ c: [...up, 303, 302, 305] }));
  assert.ok(!DAILY["three-down"].enter({ c: [303, 302, 301] }), "needs 200 days");
  assert.ok(DAILY["three-down"].exit({ c: [301, 302] }));
  assert.ok(DAILY["double-seven"].enter({ c: [...up, 290] }));
  assert.ok(DAILY["double-seven"].exit({ c: up }));
});

test("an intraday position left from an earlier day is closed at the last price seen", async () => {
  const { trades } = await run("hybrid", [["2026-01-07", 100]], { state: { pos: { side: "buy", entry: 99, stop: 90, target: 120, day: "2026-01-06", lastClose: 99.5, entryTime: "2026-01-06T15:00:00Z" } } });
  assert.deepEqual([trades[0].exitReason, trades[0].exitPrice], ["missed-close", 99.5]);
});

test("switched off: exits still run, no new entries", async () => {
  const { trades, pos } = await run("overnight", [["2026-01-06", 100], ["2026-01-07", 102]], { enabled: d => d === "2026-01-06" });
  assert.equal(trades.length, 1);
  assert.equal(pos, null);
});

test("NYSE holidays and sessions left in the month", () => {
  assert.deepEqual([...nyseHolidays(2026)].sort(), ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]);
  assert.ok(nyseHolidays(2027).has("2027-03-26") && nyseHolidays(2027).has("2027-12-24"));
  assert.equal(sessionsLeft("2026-12-30"), 1);
  assert.equal(sessionsLeft("2026-05-28"), 1);
});

test("the module cannot place orders; default slots are valid", async () => {
  const { readFileSync } = await import("node:fs");
  assert.ok(!/placeOrder|marketOrder|webull\.js|\/v2\/orders|method:|fetch\(/.test(readFileSync(new URL("../paper-lab.js", import.meta.url), "utf8")));
  assert.equal(new PaperLab({ slots: DEFAULT_SLOTS }).slots.length, 8);
});
