# Meme-coin study — the stock strategies on crypto

Oct 2025 – Oct 2026. 14 meme coins with ≥ $5M/day volume that OKX lists
(DOGE, SHIB, PEPE, BONK, WIF, TRUMP — tradeable on Alpaca — plus PUMP, PENGU,
FLOKI, ORDI, BOME, MEW, MOODENG, ANIME), 5-minute OKX candles
(crypto-data.js). Strategies unchanged from stocks (no crypto tuning), on the
crypto calendar (UTC day, 24/7 — et.js setCalendar("crypto")), long-only
(Alpaca can't short crypto), fills at the next bar's open. Cost: 0.6% round
trip = Alpaca's 0.25% taker fee per side (under $100k/30-day volume) + ~0.1%
spread.

## Universe
CoinGecko's top-100 meme coins: median 24h volume $2M, a quarter under
$229K, a tenth under $2K; median drawdown from all-time high −89%. 29 trade
≥ $5M/day; 15 of those have deep OKX history (the rest trade mainly on Solana
DEXs). Today's top 100 excludes coins that already died, so any backtest on it
is biased upward.

## Results (% per trade)

| Strategy | Trades | Gross | Net (after 0.6%) | 1st half net | 2nd half net |
|---|---|---|---|---|---|
| noise-momentum | 2,664 | +0.010 | −0.59 | −0.45 | −0.71 |
| predictor | 1,723 | +0.012 | −0.59 | −0.61 | −0.56 |
| sd-mtf | 2,942 | +0.009 | −0.59 | −0.59 | −0.59 |
| first-hour-fade | 255 | +0.002 | −0.60 | −0.59 | −0.60 |
| vwap-reclaim | 3,738 | −0.024 | −0.62 | −0.62 | −0.63 |
| hybrid | 3,123 | −0.024 | −0.62 | −0.61 | −0.64 |
| hybrid10 | 3,199 | −0.036 | −0.64 | −0.62 | −0.65 |
| hybrid-reversal | 3,809 | −0.047 | −0.65 | −0.64 | −0.65 |
| reversal | 4,589 | −0.063 | −0.66 | −0.66 | −0.67 |
| dip-buy | 28 | −0.072 | −0.67 | — | −0.67 |
| late-momentum | 1,705 | −0.080 | −0.68 | −0.91 | −0.46 |
| ict-2024 | 542 | −0.085 | −0.68 | −0.68 | −0.70 |
| orb | 3,376 | −0.121 | −0.72 | −0.71 | −0.73 |
| smc | 378 | −0.123 | −0.72 | −0.70 | −0.74 |
| vwap | 1,099 | −0.192 | −0.79 | −0.78 | −0.80 |

No strategy has a gross edge (the best is +0.01% per trade), so every one
loses roughly the cost on every trade, in both halves of the year. No coin was
profitable after costs in both halves for any strategy. Holding the coins for
the same minutes would have lost only 0.002–0.05% (dip-buy: −0.84% over its
4-day holds — it beat holding, but still lost after costs; 28 trades).

**Conclusion.** Intraday strategies built for stocks don't transfer to meme
coins, and a 0.6% round trip needs average moves several times larger than
these setups capture. Lower costs (maker/limit orders at 0.15%, or a
higher-volume fee tier) narrow the gap but don't create an edge — the gross
numbers are ~0.

## Fixes found while running this
- replay.js inherited the live bot's per-strategy symbol lists
  (bot-config.json), silently giving 0 trades on other symbols — now warns.
- Overnight strategies on the crypto calendar: a 23:55 UTC signal fills on the
  bar ending at midnight (next day) — the replay dropped those fills.

## Daily trend following (rules fixed before running)

Daily UTC candles from each coin's OKX listing (DOGE from Oct 2020 … PUMP
from Jul 2025); signal at the daily close, fill at the next day's open,
long-only, 0.6% per round trip. Main rule: long while the close is above its
50-day average. Also reported: 20/100-day averages, a 20-day breakout with a
10-day low exit, and weekly 30-day momentum.

Equal-weight basket of the 14 coins, **from 2022** (2021 is one DOGE/SHIB mania
and dominates any longer total):

| Rule | 2022 → Oct 2026 | Max drawdown | Sharpe | Last 12 months |
|---|---|---|---|---|
| Buy & hold | −14% | −91% | 0.47 | −51% |
| MA 50 (main) | +128% | −64% | 0.57 | −16% |
| MA 20 | +111% | −65% | 0.55 | −28% |
| MA 100 | +33% | −66% | 0.37 | −12% |
| Breakout 20/10 | +434% | −47% | 0.89 | −18% |
| Momentum 30d (weekly) | +174% | −57% | 0.64 | −34% |

Per coin (MA 50 vs buy & hold): better on 11 of 14, mostly by cutting the
−90%+ crashes; still lost money on WIF, TRUMP, MEW, ANIME and PUMP.

Trade profile: 12–34% of trades win, the median trade loses about 5%, and the
best 5 trades are 81–93% of all summed trade returns — the result rests on
catching a few huge runs. Caveats: today's top meme list is survivors (dead
coins aren't in it); five rule variants were looked at (MA 50 was the
pre-set main rule; the breakout did best); in the last 12 months every rule
lost money, just far less than holding.

### The 6 coins Alpaca trades (paper trading this)

DOGE, SHIB, PEPE, BONK, WIF, TRUMP, equal weight, from 2022:

| Rule | 2022 → Oct 2026 | Max drawdown | Sharpe | Last 12 months |
|---|---|---|---|---|
| Buy & hold | −66% | −92% | — | −61% |
| MA 50 (main) | +42% | −60% | 0.41 | −25% |
| MA 20 | +35% | — | — | −33% |
| MA 100 | −33% | — | — | −17% |
| Breakout 20/10 | +196% | −47% | 0.68 | −29% |
| Momentum 30d (weekly) | −42% | — | — | −45% |

Per coin, MA 50 vs holding (from listing): DOGE +5461% vs +2762%, SHIB +70% vs
−70%, PEPE +514% vs +287%, BONK +9% vs −77%, WIF −33% vs −94%, TRUMP −62% vs
−97%. 227 trades, 21% win, median −4%; the best 5 trades are 103% of all
summed returns. Weaker than the 14-coin basket.

**Live version** — `strategies/trend-ma.js` (MA 50, the pre-set rule; not the
breakout, which was picked after seeing results). Checked on the 5m bar ending
23:55 UTC, so it fills ~5 minutes before the daily close instead of at the
next open. A replay of the live code over the last 12 months on 5m bars
reproduced the study's entry days on all 6 coins except 3 marginal crosses.

Running it: `MARKET=crypto` in .env; bot-config.json = trend-ma only, the 6
`cryptoSymbols`, predictor off, 6 concurrent positions (the stock setup is
saved in bot-config.stocks.json). Size = MAX_TRADE_SIZE_USD ÷ 6 per coin. A
severe headline (hack, delisting, SEC …) in the last 24h blocks a new entry.
