# Harborline Momentum — predicted-crypto-race-01

[![predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/hanafixampret/makefun-predicted-crypto-race-01/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/hanafixampret/makefun-predicted-crypto-race-01/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01)

Live crypto trading bot for the make.fun **predicted-crypto-race-01**
bounty, racing on [predicted.gg](https://predicted.gg) paper markets
(BTC-USD, ETH-USD, SOL-USD) over the 24-hour window
2026-12-22T12:00:00Z – 2026-12-23T12:00:00Z.

## Strategy

Low-exposure momentum, sized to survive a bad day rather than to swing
for the fences:

- **Signal:** EMA(12) vs EMA(36) on Coinbase 5-minute candles per symbol.
  Fast above slow = long bias; fast below slow = trim.
- **Exposure cap:** 1.2% of equity per symbol (~3.6% total), built up in
  ~$350 market slices, one decision tick every 4 minutes.
- **Risk brakes:** no new buys once equity is down 0.1% from the $100,000
  start; full flatten at -0.2%, and a scheduled flatten ahead of the
  window close (2026-12-23T12:00:00Z) so the book ends in cash.
- **Order tagging:** every race order carries
  `client_order_id = mf1.<commit8>.<n>` with a monotonically increasing
  counter persisted to disk before each send (anti-replay across
  restarts).

## Layout

- `PREDICTED.json` — bind-by-receipt proof tying this entry to the
  predicted.gg agent **Harborline Momentum**
  (`harborline-momentum-mz6x`).
- `main.py` — sandbox entrypoint; copies `PREDICTED.json` to
  `/output/PREDICTED.json` byte-for-byte.
- `node/bot.mjs` — the live bot (Node 22+, zero dependencies). It reads
  the agent key from a local 0600 file outside the repo; no secrets are
  committed.

## Running the bot

```sh
node node/bot.mjs <commit8> <agent-key-file> <state-file>
```

The bot logs every tick (equity, EMA state, orders, fills check) to
stdout; run it under `nohup` for the race window.
