# Futures (Webull paper account only)

Code: `futures-paper.js`, broker calls in `webull.js` (`futuresPaperBroker`).
Settings: `futures` in `bot-config.json`: `enabled`, `contracts` (each strategy),
`maxContracts` (all together), `map` (strategy to MNQ / MES / MGC).

- Signals use live QQQ / SPY / GLD prices from Alpaca. Webull's futures quotes are
  10 minutes delayed on this plan, so they are not used for decisions.
- When a simulated strategy opens or closes, the matching micro contract is
  bought or sold at market, one contract each. The account shows the net.
- It cannot start on a live account: it requires WEBULL_ENV=paper and the
  sandbox host, and there is no setting to override that.
- Contracts roll 5 days before expiry (gold: before the delivery month).
- Trades are recorded as `futures-<strategy>`, with dollars after fees in `fills`.

## Which strategies, and why

The 11-year ETF results minus the interest cost built into futures prices (rates
approximated per year). Basis points per trade / t:

| Strategy | Contract | 2016-22 | 2023-26 |
|---|---|---|---|
| ibs | MNQ | 24.8 / 2.77 | 29.5 / 2.36 |
| three-down | MNQ | 44.5 / 2.11 | 51.9 / 2.97 |
| hybrid | MNQ | 4.7 / 3.27 | 3.5 / 2.00 |
| noise-paper | MNQ | 7.8 / 3.5 | 7.4 / 2.6 (per day) |
| double-seven | MES | 48.9 / 1.62 | 61.5 / 2.22 |
| turn-of-month | MGC | 39.9 / 2.11 | 54.0 / 1.61 |
| overnight | MNQ | 3.3 / 1.62 | 4.6 / 1.70 |
| turnaround-tuesday | MNQ | 36.9 / 2.92 | 9.6 / 0.63 |

On real MNQ prices (Dec 2024 - Dec 2026, one contract): hybrid +$9,311 with a
$3,273 drawdown (t 1.65); noise breakout +$9,265 with a $3,910 drawdown (t 1.50).
The others were not tested on futures prices. trend-ma is left out: its recent
result is weak (t 0.90) after interest.

Size: one MNQ is about $56,000 of index. If all six MNQ strategies were long
at once, that is about $337,000, plus one MES (~$37,000) and one MGC (~$36,000).
Fine for a $1M practice account, far too much for a small real one.
