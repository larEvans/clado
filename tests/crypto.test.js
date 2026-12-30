import { test } from "node:test";
import assert from "node:assert/strict";
import { setCalendar, etInfo, sessionOpenMs, MARKET_OPEN, EOD_CLOSE, MARKET_CLOSE, nyInfo, calendarName } from "../et.js";
import { SymbolSeries, decideEntry } from "../signals.js";
import { scoreHeadline } from "../crypto-news.js";

// node --test runs each file in its own process, so switching the calendar
// here doesn't affect the stock tests.
setCalendar("crypto");

test("crypto calendar: UTC day, 24h session", () => {
  assert.equal(calendarName(), "crypto");
  const t = Date.UTC(2026, 9, 26, 3, 30);
  assert.deepEqual(etInfo(t), { day: "2026-10-26", mins: 210 });
  assert.equal(sessionOpenMs(t), Date.UTC(2026, 9, 26));
  assert.deepEqual([MARKET_OPEN, EOD_CLOSE, MARKET_CLOSE], [0, 23 * 60 + 45, 1440]);
  assert.equal(nyInfo(t).day, "2026-10-25", "New York time stays available (11:30 PM the day before)");
});

test("daily sessions follow the UTC day and include every hour", () => {
  const s = new SymbolSeries(5);
  for (let k = 0; k < 288 * 2; k++) s.push({ time: Date.UTC(2026, 9, 24) + k * 300_000, open: 1, high: 1 + k / 1000, low: 1, close: 1 + k / 1000, volume: 1 });
  assert.equal(s.daily.length, 2);
  assert.equal(s.daily[0].day, "2026-10-24");
  assert.ok(Math.abs(s.daily[0].close - (1 + 287 / 1000)) < 1e-9, "the day closes at 23:55 UTC");
});

function ctx(over) {
  const series = new SymbolSeries(5);
  for (let k = 0; k < 40; k++) series.push({ time: Date.UTC(2026, 9, 24) + k * 300_000, open: 1, high: 1.01, low: 0.99, close: 1, volume: 10 });
  return {
    state: { series, position: null, strategiesTradedToday: new Set() }, completed: new Set([5]), etMins: 600,
    day: { strategiesFiredToday: new Set(), tradesToday: 0 }, openCount: 0, halted: false, statsLookup: () => null, predict: () => null,
    cfg: { activeStrategies: ["stub"], maxConcurrentPositions: 5, predictorEnabled: false },
    ...over,
  };
}

test("long-only drops short signals; the entry filter can veto", () => {
  const short = { side: "sell", entry: 1, stop: 1.01, target: 0.98 }, long = { side: "buy", entry: 1, stop: 0.99, target: 1.02 };
  assert.equal(decideEntry(ctx({ cfg: { ...ctx().cfg, longOnly: true }, extraCandidate: () => short })).enter, false);
  assert.equal(decideEntry(ctx({ cfg: { ...ctx().cfg, longOnly: true }, extraCandidate: () => long })).enter, true);
  assert.equal(decideEntry(ctx({ extraCandidate: () => long, entryFilter: () => false })).enter, false, "news veto");
});

test("headline scoring: coins, direction, severe events", () => {
  assert.deepEqual(scoreHeadline("Dogecoin surges 12% as whales buy"), { coins: ["DOGE"], score: 2, severe: false });
  const h = scoreHeadline("Exchange halts withdrawals after BONK exploit");
  assert.ok(h.coins.includes("BONK") && h.severe && h.score < 0);
  assert.deepEqual(scoreHeadline("Trump signs executive order on tariffs").coins, [], "Donald Trump news isn't the TRUMP coin");
});

test("trend-ma: long at the 23:55 UTC bar above the 50-day average, exit below it", async () => {
  const { evaluateStrategy, updatePosition } = await import("../signals.js");
  const s = new SymbolSeries(5);
  s.seedDaily(Array.from({ length: 60 }, (_, i) => ({ day: new Date(Date.UTC(2026, 7, 1) + i * 864e5).toISOString().slice(0, 10), open: 1, high: 1, low: 1, close: 1 })));
  const day0 = Date.UTC(2026, 7, 1) + 60 * 864e5;
  const push = (t, close) => s.push({ time: t, open: close, high: close, low: close, close, volume: 1 });
  for (let k = 0; k < 286; k++) push(day0 + k * 300_000, 1.2);
  assert.equal(evaluateStrategy("trend-ma", s.get(5), {}, s), null, "nothing before the daily close bar");
  push(day0 + 286 * 300_000, 1.2);                       // bar ending 23:55 (fill on the last bar)
  const sig = evaluateStrategy("trend-ma", s.get(5), {}, s);
  assert.equal(sig?.side, "buy");
  assert.ok(sig.overnight && sig.trendExit);
  const pos = { ...sig, tf: 5, entryDay: sig.entryDay };
  // next day: price falls below the average → exit only at that day's 23:55 bar
  const day1 = day0 + 864e5;
  for (let k = 0; k < 286; k++) { push(day1 + k * 300_000, 0.5); assert.equal(updatePosition(pos, s.get(5).at(-1), { series: s, completedTfs: new Set([5]) }), null); }
  push(day1 + 286 * 300_000, 0.5);
  assert.equal(updatePosition(pos, s.get(5).at(-1), { series: s, completedTfs: new Set([5]) })?.exitReason, "trend-exit");
});
