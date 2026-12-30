# Noise-band breakout on QQQ (paper only)

Code: `noise-paper.js`. Switch: `"noisePaper": { "enabled": true, "symbols": ["QQQ"] }`
in `bot-config.json` (re-read every 30 seconds; turning it off finishes an open
position but opens no new one).

## Rule

At 10:00, 10:30 ... 15:30 ET, sigma = the average absolute move from the open at
that time of day over the last 14 sessions.

- above max(open, prior close) x (1 + sigma): long
- below min(open, prior close) x (1 - sigma): short
- otherwise: flat

Flat at 15:55. Half-days are skipped. There is no stop between checks.
The published version (Zarattini, Aziz & Barbon 2024) also exits through VWAP;
with immediate re-entry while price is outside the band, as tested, that exit
only adds costs, so it is left out.

## Evidence (QQQ, full-market 5-minute data, 0.8 bp round-trip cost)

| Period | Days traded | bp per day traded | t | Years up |
|---|---|---|---|---|
| 2016-2022 (training) | 1,031 | 7.8 | 3.5 | 7/7 |
| 2023-2026 (scored once) | 572 | 7.4 | 2.6 | 4/4 |

Only QQQ passed out of six markets. About 45% of traded days win. On one MNQ
contract, Dec 2024 - Dec 2026: +$9,265 with a $3,910 drawdown, and three losing
quarters out of eight.

`noise-paper.js` itself, replayed over history before costs: daily correlation
with the research code 0.998 on full-market data (2023-2026) and 0.984 on the
IEX feed the bot streams (Feb 2025 - Dec 2026).

## Reading the paper results

Compare `noise-paper` trades in the trade history with the backtest: `fills`
holds the bar close (`signalEntry` / `signalExit`) next to the simulated bid/ask
fill. Expect roughly 140 traded days a year, so a few weeks can check fills and
behaviour but cannot confirm or reject the edge.

Differences from real trading: no commission, no short-borrow cost, no market
impact.
