# Predicted Perps Week 01

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/zhoray/predicted-perps-bot/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/zhoray/predicted-perps-bot/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A stateless-per-invocation, cron-driven paper perpetuals trader for the predicted.gg `predicted-perps-week-01` race. Each invocation performs one market and account check, then submits only the orders needed for that tick. The paper account starts with $100,000.

## Strategy

The bot evaluates BTC, ETH, and SOL using the latest 73 hours of Hyperliquid one-hour closes. A symbol can be long or short only when its EMA12/EMA48 spread is at least 0.25%, its 24-hour return is at least 0.4%, and those measures agree on direction. Exposure scales with signal strength and inversely with hourly return volatility. Combined gross notional is capped at 18% of equity, with an 8% cap for each symbol. A rebalance is skipped until the target differs from the marked position by more than 1.5% of equity.

Signals without enough candle history, unclear trends, and missing market data do not create new exposure. Reversals close the existing side first; a later tick may open the other side. Order quantities for new or adjusted exposure are floored to BTC 4, ETH 3, and SOL 2 decimal places. Full closes use the exact quantity reported by the positions API.

## Risk controls

- No leverage target: the portfolio's gross notional remains at or below 18% of equity.
- If equity falls below $97,000 or drawdown from the recorded peak exceeds 3%, the bot targets flat positions.
- A drawdown breach starts a 24-hour pause on opening exposure. During the pause, the bot continues to check account and positions and can reduce or close exposure.
- Only the BTC, ETH, and SOL `*-PERP.HYPERLIQUID` crypto symbols are managed. Orders are market orders and include `asset_class: "crypto"`.
- Every submitted order is tagged `mf1.<commit8>.<n>`. The counter is stored in the state file and advances per order.
- API and market-data failures are logged as JSON lines. Transient failures exit successfully so the scheduler can retry next tick; missing required configuration exits nonzero.

## Bind once

Run once from the repository root after setting the four operator values. This places the real bind response in `PREDICTED.json`; the script does not synthesize a placeholder.

```sh
CT_API_KEY=... \
MAKEFUN_ACCOUNT_ID=... \
PREDICTED_AGENT_ID=... \
PREDICTED_AGENT_HANDLE=... \
node node/bind.mjs
```

Commit `PREDICTED.json` after the bind succeeds. Do not place the API key in the repository.

## Run

Schedule one invocation per desired cron tick:

```sh
CT_API_KEY=... RACE_COMMIT8=0123abcd node node/bot.mjs
```

`RACE_COMMIT8` must be the first eight lowercase hexadecimal characters of the race commit. The bot writes state to `./bot-state.json` by default; set `BOT_STATE=/path/to/persistent/bot-state.json` when the scheduler's working directory is not persistent. State tracks the order counter, last tick, peak equity, and risk cooldown. Keep the same state file across invocations.

## Environment

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `CT_API_KEY` | Yes | — | Bearer credential for predicted.gg |
| `RACE_COMMIT8` | Yes | — | Eight lowercase hexadecimal characters used in order tags |
| `PREDICTED_API_URL` | No | `https://predicted.gg` | Predicted API base URL |
| `BOT_STATE` | No | `./bot-state.json` | Persistent state file path |

`main.ts` is the no-network sandbox entrypoint. It copies the operator-created `/bot/PREDICTED.json` to `/output/PREDICTED.json`. For local checks it falls back to `./PREDICTED.json`; `PREDICTED_SOURCE_PATH` and `PREDICTED_OUTPUT_PATH` can override those paths.

## Tests

```sh
node --test node/test.mjs
node --check node/bot.mjs
node --check node/bind.mjs
node --check main.ts
```
