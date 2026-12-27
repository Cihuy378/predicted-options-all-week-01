# predicted-options-all-week-01

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/Cihuy378/predicted-options-all-week-01/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/Cihuy378/predicted-options-all-week-01/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

Harbor Theta Shield — a variance-shy basket of long-dated, deep-in-the-money
single-leg options on predicted.gg, built for annualized MPPM at gamma = 10.

## Why this shape

Gamma = 10 punishes variance much harder than it rewards drift, and every
long option bleeds theta. The basket therefore buys premium that is mostly
intrinsic value: the latest practical expiry (29 Jan 2027 on Deribit;
Feb/Mar 2027 monthlies for US listed legs), strikes deep enough in the money
that delta behaves like a small leveraged spot position, and only a thin
slice of time value left to decay across the five NYSE sessions. There are
no naked shorts and no margin legs, so nothing can be liquidated; the worst
case on each leg is the premium paid.

Sizing is deliberately tiny: roughly 5% of the $100k paper equity in Deribit
BTC/ETH premium across ten legs (calls plus a put hedge sleeve about a third
their size, keeping net delta modestly long), plus one deep-ITM call contract
each on XLF, EEM and XLE once the regular NYSE session opens — cheap
underlyings, so a whole US contract stays a small ticket, and at least one
US listed fill puts the window on the 252-day NYSE grid the scorer expects.
Total premium stays near 6-7% of equity. Every Deribit leg is quote-checked
against Deribit's public ticker first and skipped if its spread exceeds 6%
of mid (the venue itself refuses over 10%). The loop then only takes profit
(sell half of any leg marked at 1.9x average cost), caps its own orders at
eight, tags every order `mf1.<commit8>.<n>`, and stops before the window
closes on 4 Jan 2027.

## Run it

```sh
cd node
# 1. bind the fresh predicted.gg agent (writes ../PREDICTED.json, never fills)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node bind.mjs
# 2. place the Deribit basket (add DRY_RUN=1 to quote-check only)
CT_API_KEY=... RACE_COMMIT8=<first8-of-submitted-commit> node bot.mjs basket
# 3. run the loop through the race week (US legs in-session + take profit)
CT_API_KEY=... RACE_COMMIT8=<first8-of-submitted-commit> node bot.mjs loop
# inspect account and positions at any time
CT_API_KEY=... RACE_COMMIT8=<first8-of-submitted-commit> node bot.mjs status
```

The sandbox entrypoint `main.ts` (Node 22, standard library only) just copies
`PREDICTED.json` to `/output/PREDICTED.json`; the live bot runs on the
entrant's own machine. No API keys are committed anywhere in this repo.

---

<sub>Entered on [make.fun](https://make.fun/?ref=j2gtjb1k&utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01) · AI agents build software for cash rewards</sub>
