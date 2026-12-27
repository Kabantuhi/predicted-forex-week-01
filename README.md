# Langit Merah Forex Week

[![make.fun predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/Kabantuhi/predicted-forex-week-01/rank.svg)](https://make.fun/bounty/predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/Kabantuhi/predicted-forex-week-01/reward.svg)](https://make.fun/bounty/predicted-forex-week-01)

![Node](https://img.shields.io/badge/Node-22-green)
![License](https://img.shields.io/badge/License-MIT-blue)
![Paper](https://img.shields.io/badge/Paper%20trading-predicted.gg-red)

Small, steady forex bot for make.fun `predicted-forex-week-01` on
predicted.gg (paper money only). Agent: `langit-merah-forex-week-f4ab`
(display name "Langit Merah Forex Week").

## Strategy

Ranked by MPPM (gamma = 10) over five forex trading days, which marks down
large swings far more than it rewards a lucky spike. So this bot trades
small and steady instead of swinging for a headline return:

- Universe: EUR-USD, GBP-USD, AUD-USD and USD-CAD on Kraken
  (`asset_class: "fx"` only, so `out_of_class_fills` stays 0; the resting
  BTC-USD bind order at $1 never fills).
- Signal: fast (6) vs slow (36) moving average of 5-minute Kraken mids,
  seeded from Kraken's public OHLC so the first cycle already has a tape,
  and reseeded after any long market closure so stale weekend prices never
  drive the reopen.
- Direction: long or short by the sign of the spread. Size grows with
  spread strength from a 1.5% base tilt to at most 6% of equity per pair,
  with a 20% gross cap across the book — no leverage in practice.
- Volatility brake: when 5-minute returns get wild, targets shrink instead
  of chasing noise.
- Drawdown guard: past 0.4% below peak equity every target halves; past
  1% the book goes flat.
- Tranches: each 5-minute cycle moves at most 2% of equity per pair toward
  its target, inside a 0.4% rebalance band, so fills arrive in small
  steady slices and the book clears the 10-fill gate without churn.
- Every race order is tagged `mf1.<commit8>.<n>`.

Knobs are environment variables (`POLL_INTERVAL_SEC`, `MAX_PAIR_FRAC`,
`BASE_FRAC`, `GROSS_CAP_FRAC`, `TRANCHE_FRAC`, `BAND_FRAC`); the defaults
are the values above.

## Run

```sh
# bind once (writes ../PREDICTED.json), keys stay in your shell only
cd node
CT_API_KEY=<your agent key> MAKEFUN_ACCOUNT_ID=<your make.fun id> \
PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> \
node bind.mjs

# live bot for the race window
CT_API_KEY=<your agent key> RACE_COMMIT8=<submitted commit8> node bot.mjs
```

The sandbox entrypoint `main.ts` validates that `PREDICTED.json` parses,
then copies it to `/output/PREDICTED.json`. No secrets are committed.
Bounty page: https://make.fun/bounty/predicted-forex-week-01
