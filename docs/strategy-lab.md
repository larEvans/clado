# Strategy lab: rules fixed before testing

Goal: at least 10 strategies running at once. Those already active: hybrid10,
vwap-reclaim, ict-2024, dip-buy (router) and noise-paper.

Data: Alpaca full-market 5-minute bars, SPY QQQ IWM DIA (GLD too for the daily
ideas). OLD = 2016-2022, NEW = 2023-2026. Cost per round trip: SPY 1.5, QQQ 0.8,
IWM 3, DIA 1.5, GLD 1.5 bp. Default settings, no tuning. Each strategy runs alone.

Tested: every strategy in signals.js except predictor (no trained model), and new
daily ideas, decided at 15:55 and filled at that price:
- ibs: close in the bottom 20% of the day's range; exit at the next 15:55
- turnaround-tuesday: Monday closes below Friday; exit Tuesday 15:55
- three-down: three lower closes above the 200-day average; exit on the first higher close
- double-seven: above the 200-day average at a 7-day closing low; exit at a 7-day closing high
- turn-of-month: buy the second-to-last session's close, sell the third session's close
- overnight: buy 15:55, sell the 9:30 open

Selection, per strategy and market:
- PASSED: t >= 2 in OLD and t >= 1.65 in NEW, after costs
- WATCH: positive after costs in both, combined t >= 1.5
- anything else is not added
Best market(s) per strategy; at most one slot per strategy. If too few qualify,
say so rather than lowering the bar silently.

# Results

15 existing strategies on 4 markets and 6 new ideas on 5: 90 combinations, so
some would look good by luck. The slots below were rescored with `paper-lab.js`
itself (basis points per trade after costs / t-score):

| Slot | Trades | OLD 2016-22 | NEW 2023-26 | Tier |
|---|---|---|---|---|
| three-down QQQ | 95 | 45.3 / 2.15 | 55.1 / 3.19 | PASSED |
| ibs QQQ | 499 | 25.2 / 2.82 | 31.3 / 2.50 | PASSED |
| hybrid QQQ | 2,553 | 4.7 / 3.28 | 3.5 / 2.01 | PASSED |
| turn-of-month GLD | 131 | 41.8 / 2.22 | 61.5 / 1.83 | PASSED |
| turnaround-tuesday QQQ | 202 | 37.3 / 2.94 | 10.9 / 0.71 | WATCH |
| double-seven SPY | 104 | 52.2 / 1.75 | 75.7 / 2.88 | WATCH |
| overnight QQQ | 2,761 | 3.8 / 1.84 | 6.4 / 2.37 | WATCH |
| trend-ma DIA | 74 | 134.2 / 1.88 | 108.1 / 1.34 | WATCH |

Also qualified but left out: orb QQQ (nearly the same trade as hybrid) and smc
IWM (the weakest, t 1.64).

Caveats: ibs on QQQ had already been looked at on 2023-26 without weekends.
All but hybrid only buy, during years when these markets mostly rose; they were
not compared with simply holding. hybrid and router hybrid10 on QQQ overlap
(monthly correlation 0.74); other pairs are 0.41 or lower.

Already-active router strategies on SPY / QQQ / IWM / DIA (TSLA, MSFT and META
not tested here): dip-buy is positive on all four. hybrid10 works on QQQ
(t 3.0) but not SPY (t -0.7). vwap-reclaim does not make money on any, and
ict-2024 has no consistent edge.
