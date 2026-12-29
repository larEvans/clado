/**
 * Daily trend following — long while the daily close is above its N-day
 * simple moving average.
 *
 * Built for the crypto meme coins (docs/crypto-study.md): on the 6 coins
 * Alpaca trades (DOGE SHIB PEPE BONK WIF TRUMP), equal weight, 2022 → Oct 2026:
 * +42% vs −66% buy & hold, max drawdown −60% vs −92%; last 12 months −25% vs
 * −61%. Most trades lose small; a few long runs carry the result.
 *
 *   Entry  at the daily close (the 23:55 UTC bar on the crypto calendar,
 *          15:55 ET on stocks): close > SMA(smaDays) of daily closes.
 *   Exit   at the same time on a later day: close ≤ SMA. No stop.
 *          Held overnight (exempt from the EOD close; restored after restarts).
 *
 * Logic: signals.js (trendMaEntry / updatePosition's trendExit).
 */
export const meta = {
  id:          "trend-ma",
  name:        "Daily Trend (close > 50-day average)",
  description: "Long while the daily close is above its 50-day average; checked once a day at the close. Multi-day, long-only, no stop.",
  timeframe:   "5m",
  watchlist:   ["DOGE/USD", "SHIB/USD", "PEPE/USD", "BONK/USD", "WIF/USD", "TRUMP/USD"],
  params: {
    signalTime: "15:55",   // stocks; the crypto calendar uses 23:55 UTC (signals.js CRYPTO_PARAMS)
    smaDays:    50,
  },
};
