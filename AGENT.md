# AGENT.md — Harbor Theta Shield (predicted-options-all-week-01)

Notes for AI coding agents maintaining this entry.

- `main.ts` is the make.fun sandbox entrypoint: offline, no secrets, copies
  `PREDICTED.json` from the repo root to `/output/PREDICTED.json`. Nothing
  else in the sandbox is scored.
- `node/bind.mjs` places the one resting BTC-USD $1 limit order carrying the
  deterministic `mf1:<40-char base32>` nonce and writes `PREDICTED.json`
  (`{handle, order, receipt}`) at the repo root. It never fills and is
  excluded from race counts.
- `node/bot.mjs` is the live bot (modes: `basket`, `loop`, `status`). It
  trades options only (`asset_class: "option"`), tags every order
  `mf1.<commit8>.<n>`, reads positions from the `{items: [...]}` payload,
  and caps loop orders. Never add a stock/crypto/forex/prediction order:
  one out-of-class fill fails the entry.
- Strategy invariants: long options only, no naked shorts, latest practical
  expiry, deep-ITM strikes, total premium near 6-7% of equity, skip any
  contract quoted wider than 6% of mid. US listed legs only inside the
  regular NYSE session (9:30-16:00 ET, holidays closed).
- Keys come from the environment (`CT_API_KEY`, `RACE_COMMIT8`) and are
  never committed. State/log files the bot writes stay outside the repo.
