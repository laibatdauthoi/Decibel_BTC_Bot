# Decibel strategy v1 (single specification)

Status: current production behaviour, 2026-11-14. Every number below comes from
`src/strategy/decibel_strategy_policy_v1.ts` (`DECIBEL_STRATEGY_POLICY_V1`). Change a value there and
update this page in the same commit.

The bot is deterministic and never calls an AI model while trading. Every order passes the
decision layer (`evaluateTradingDecision`) and the risk engine.

Volatility-scaled values use `clamp(factor x R, min, max)` bps, where **R** is the
5-minute midpoint range (bps).

## 1. Market data, once per cycle

| Input            | Source                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------- |
| Order prices     | Live BBO (WebSocket)                                                                      |
| Candle rules     | `decibel_market_structure_v1`, built once per cycle                                       |
| Structure source | Venue 1-minute candles (`/api/v1/candlesticks`, outlier wicks filtered) while fresh       |
| Fallback         | The bot's own BBO midpoint history (`source = BBO_FALLBACK`)                              |
| Range R          | High − low of the samples over the last 5 minutes, needs 80% coverage, else null          |

- Venue candles: 30 minutes of history, re-read every 30 s. They are stale when the last
  closed candle ended more than 150 s ago.
- The structure holds the samples and the last two closed clock-aligned 5-minute candles
  (`closedCandles`, null when the history does not cover them).

## 2. Entry (from flat)

1. **No candle filter** (removed 2026-12-08). Entries used to wait for the last closed 5-minute
   candle to make a lower low (long) or higher high (short). Backtest on recorded BBO
   16/09-08/12 (about $850k volume): without it the net loss per volume fell from 1.65 to
   1.48 bps with about 45% more volume, better in 4 of 5 periods. Entries at range extremes,
   Bollinger bands, after a confirmed bounce or with the trend were all worse (1.6-2.0 bps).
2. **Volatility pause.** No new entry or DCA while R > 40 bps (`ENTRY_VOLATILITY_PAUSE`).
   Below the pause, a flat entry shrinks by 15 / R once R > 15 bps, down to half its size
   (`entry.volatilitySizing`, reason `VOLATILITY_ADAPTED`; 2026-11-22). Backtest 05-21/11: net
   loss per volume 3.80 -> 2.91 bps, better in both halves. A resting entry keeps its size until
   it is repriced.
   **Trend filter** (`entry.trendFilter`, 2026-11-24): no flat entry against a move above 150 bps
   over the last 4 hours, read from venue 5-minute candles (`ENTRY_AGAINST_TREND`; no BUY after a
   drop, no SELL after a rise). Without 4 hours of candles it does not block. Backtest 05-24/11:
   net loss per volume 3.18 -> 2.07 bps, better in both halves, about the same trip count;
   on new data (25/11-02/12) almost no difference (0.96 -> 0.87 bps).
   **One-hour trend filter** (`entry.shortTrendFilter`, 2026-12-16): the same rule for a move above
   50 bps over the last hour, because after a time exit the bot kept re-entering a decline that
   was still below the 4-hour limit. Backtest 16/09-16/12: about 5% less loss per volume, about 5%
   less volume, worst trip -8.91 -> -5.28 USD. The backtest flag `--no-short-trend` removes it.
   **Rebound rule** (`entry.reboundFilter`, 2026-12-23): while the 4-hour filter leaves only one
   side, that side waits too when the price moved more than 10 bps against it over the last 15
   minutes, measured from the open of the 5-minute candle of that moment. Live on 2026-12-23
   every entry was a SELL into a rebound after an overnight drop. Backtest 16/09-23/12: no
   measurable gain (-2.66 -> -2.65 bps), about 1% less volume. The backtest flag `--no-rebound` removes it.
   **Chase filter** (`entry.chaseFilter`, 2026-12-24): no entry along a move above 80 bps over the
   last hour either (`ENTRY_CHASES_MOVE`; no BUY after a large rise, no SELL after a large drop).
   The one-hour filter already blocks the other side, so the bot waits until the hour calms down.
   Backtest 16/09-24/12: -2.68 -> -2.66 bps, about 4% less volume, within noise. The backtest flag `--no-chase-filter` removes it.
   **Loss pause** (`entry.lossPause`, 2026-12-26): after a round trip that lost 0.4 USD or more
   (fees included) both sides wait 15 minutes, then until the 5-minute range is below 12 bps, at
   most 30 minutes after the exit (`ENTRY_LOSS_PAUSE`; 60 until 2026-12-29). The trip is read from the authenticated
   fills, so a restart or a new session does not end the pause. Backtest 16/09-26/12: -2.59 -> -2.37 bps, better in 3 of 5
   periods, about 24% less volume.
   The setting was picked from about 30 tried ones, so expect less live. The 30-minute limit is an
   operator choice: -2.45 -> -2.48 bps, 3-5% more volume (16/09-29/12, mean of three entry sizes). The backtest flag
   `--no-loss-pause` removes it.
   A resting entry is cancelled when the volatility pause, the trend, no-chase or loss pause rule
   starts to forbid its side (since 2026-12-28; before, it stayed and could fill). The order book
   filter and the gas reserve only stop new orders. Backtest: no difference in loss per volume
   (-2.36 vs -2.35 bps), about 11 more cancels a day.
3. **Gas reserve.** No new entry or DCA while the gas wallet holds < 0.1 APT
   (`ENTRY_GAS_BALANCE_LOW`). Exits are never blocked.
   Without a session the server reads the balance every minute, for the notice only.
   **Order book filter** (`entry.depthFilter`, live trial since 2026-12-14): no BUY while the top-5
   depth imbalance averaged over 30 seconds (at least 3 samples) is below -0.25, no SELL while it is
   above +0.25 (`ENTRY_AGAINST_BOOK`). Not in the backtest: the recorded BBO has no depth.
4. **Size.** Preferred entry = target × 3/20, at most 21 × Max Loss, raised to the venue minimum, floored to the lot,
   capped by margin and by the risk capacity. Near the end each side may rest the remaining
   target, the preferred size or the venue minimum, whichever is largest: the two flat entries
   are alternatives, so the target may be overshot by up to one entry.
5. **Price.** Passive PostOnly maker order, resting at least `clamp(0.3 x R, 0, 20)` bps behind
   the touch (a volatility-scaled half-spread, since 2026-11-15; at the touch while R is
   unknown). For 5 minutes after a TP fill, the
   next entry rests at least `clamp(0.5 x R, 5, 25)` bps from that exit (anti-chase). A resting entry is
   repriced only after the market moves more than `clamp(0.3 x R, 3, 15)` bps.

6. **Rejected on 2026-11-15 (backtest, three periods):** an entry flow filter (no entry during a
   5-minute range spike over 2-3x its recent median, no entry fading a 5-15 minute move over
   1-2x the typical range). No setting was better than the current rules in all periods, and
   most cut the volume, so it was not added.

## 3. Take profit

- One reduce-only maker TP covers the whole position. Any TP smaller than the position is
  cancelled and replaced at full size at the same price.
- A new TP aims for net `clamp(0.25 x R, 1.5, 10)` bps after fees.

### Adverse repricing (R steps, since 2026-11-15)

- **R** is the initial entry-to-TP distance (kept across steps).
- After **4R** against the entry basis the TP moves to **break-even** (net ≥ −1 bps of
  notional).
- Then for every further **2R** against, the TP moves **2R closer** to the market. It never
  moves away and never rests through the maker price.
- Chosen from backtests on 2026-11-05..14 (live parameters, DCA off): about 1.5× the volume
  of never moving the TP and half the holding time, at a lower cost per volume than the
  earlier candle rule. Max Loss stays the hard stop.

### Time exit (since 2026-12-15)

- Once a position is held for **5 minutes** (venue time of its opening fill) and the maker price
  is at most **30 bps** against the entry, its TP moves to **break-even** (net ≥ −1 bps of
  notional) and waits there for up to **5 more minutes** (since 2026-12-16;
  the limit was 10 bps until 2026-12-24).
- After those 10 minutes, or as soon as the loss is larger than 30 bps, the TP moves to the
  maker price (best ask for a long, best bid for a short) and follows the market, at most once
  every 15 seconds and only for a step of at least 1 bps. It never moves away again. The time
  exit takes over from the R steps.
- If the market passed the approved price between the cancel and the new order, the TP is placed at
  the current maker price, never back at the far normal TP (since 2026-12-17).
- It stays a reduce-only PostOnly order inside the session loss budget, never a taker order, so
  it can realize a small loss but pays only the maker fee.
- Backtest 16 Sep-15 Dec (210 USD entries, Max Loss 10): loss per volume unchanged (about
  2.9 bps), volume per day 2.5x, trips held over 30 minutes down from 460 to about 130.
- The break-even wait is an operator choice: backtested at about -2.8 vs -2.9 bps with about 8% less
  volume, which is within noise. The wider 30 bps limit: -2.70 -> -2.68 bps, about 10% less volume,
  also within noise. `adverse.timeExit.breakEvenHoldMs = 0` removes only the wait.
- `adverse.timeExit.afterMs = 0` turns it off (backtest: `--set adverse.timeExit.afterMs=0`).

## 4. DCA

Disabled since 2026-11-15 (`dca.maximumAdditions = 0`, reason `DCA_DISABLED`): in trending
markets the additions doubled the losses. The addition logic (trigger, momentum gate,
risk-capacity cap, TP re-target to the new average) is kept for a future re-enable, and the
Settings DCA Max Loss hints are hidden while it is off.

## 5. Risk

```text
lossBps       = 100 adverse + 10 entry fee + 10 exit fee + 25 slippage + 8 adverse selection
lossRemaining = max(0, MaxLoss + min(0, sessionPnL) - sessionGas - fixedExitCost)
riskCapacity  = lossRemaining / (lossBps / 10_000)
```

- The session Max Loss triggers the canonical reduce-only unwind. There is no tight
  per-position stop-loss (it would realize noise as taker losses).
- The position cap (`min(margin, exit depth, venue, safety)` in USD, divided by the price) gates
  opening orders only. A held position may sit up to one minimum order above it as the price
  moves (`getDecibelHeldPositionCapBaseV1`, since 2026-11-15); only a genuine overfill beyond
  that triggers the `POSITION_LIMIT_REACHED` reduction.
- The post-fill margin check (`produceDecibelPostFillMarginV1`) models a long and a short fill.
  Venue free margin already excludes the reservation of resting opening orders, so it is added
  back once; each scenario is charged only its own side's opening orders, the reduce-only orders
  and the candidate (the opposite flat entry is an alternative).
- Settings shows the Max Loss needed for DCA only while DCA is enabled.

## 6. Catastrophe stop (offline protection only)

- One full-size venue position SL per open position (`place_tp_sl_order_for_position` without
  a size). The venue removes it when the position closes.
- Trigger: 1.2 × Max Loss of the notional from the entry, clamped to 2–10%, never closer than
  1% to the market. Stop Limit with the limit 3% past the trigger.
- Placed only after a cycle with no submission in flight, at most every 30 s, from a fresh
  venue read. A full-size SL closer than 1% to the entry is treated as foreign.

## 7. Session end

Operator END, `TARGET_VOLUME_REACHED`, `MAX_LOSS_REACHED` or
`TARGET_UNREACHABLE_MINIMUM_ORDER`. A session terminalizes only after an authenticated flat
position, zero orders, zero unresolved intents and a completed unwind. An END (or a session
already stopping when the process restarts) unwinds an open position at market.

**Ctrl+C pauses, it does not end** (since 2026-11-16). On SIGINT/SIGTERM with a RUNNING session
the bot cancels its resting entries (up to 6 control cycles), keeps the reduce-only TP and the
venue catastrophe stop, leaves the session RUNNING and exits. The next start proves the old
process absent (its heartbeat goes stale after 30 s) and resumes the session through the normal
crash recovery. A session that is already stopping still finishes its unwind.

**Network drops** do not stop the process: an uncaught got network `RequestError`
(ECONNRESET, ETIMEDOUT, EAI_AGAIN, ...) is logged and contained like the got settled-cancel
error (`decibel_process_error_policy_v1.ts`). Every other uncaught exception still exits.

## 8. Flags (all default on)

The adverse TP rules (time exit and R steps) have no flag. The candle rule they replaced runs only
in the backtest, with `--set adverse.rSteps.enabled=0`.

| Flag                                  | Effect when off                            |
| ------------------------------------- | ------------------------------------------ |
| `DECIBEL_CATASTROPHE_STOP_ENABLED`    | No venue catastrophe stop                  |

## 9. Strategy status (telemetry only)

Each cycle the web runtime projects `decibel_strategy_status_v1` into telemetry
`runtime.strategy` (GET `/api/telemetry`): candle source, R, DCA additions used, the
catastrophe stop trigger, and for each rule its state (PASS / BLOCK / WAIT / IDLE), reason
and blocked cycles this session. The dashboard reads only its gas and catastrophe stop
rules, for notices. It never feeds back into decisions.

**Status and errors** (since 2026-11-16): `decibel_runtime_condition_v1.ts` classifies each reason as FAULT,
DEGRADED, RECONCILING or WAITING. Only a FAULT (or confirmation stuck for more than 60 s) is an error on the
dashboard; strategy waits such as `ENTRY_AGAINST_TREND` show as WAITING with their reason.

## 10. Backtest

`npm run decibel:backtest` replays recorded BBO rows (`data/decibel_production_raw_ws_bbo_v1.jsonl`,
read only) through `src/strategy/decibel_strategy_backtest_v1.ts` with the policy above and prints one
line per variant.

```text
npm run decibel:backtest -- --from 2026-11-05 --set adverse.candleCloses=2,3 --set dca.triggerBps=25,40
```

- Options: `--file`, `--from`, `--to`, `--set <policy.path>=v1,v2` (repeatable, all combinations),
  `--entry`, `--target`, `--max-loss`, `--maker-fee`, `--taker-fee`, `--no-dca`,
  `--no-adverse`, `--json`.
- Fill model: a resting BUY at P fills once the best bid trades below P, a SELL once the best
  ask trades above P. Max Loss and data gaps over 5 minutes (a restart) close at the touch
  with the taker fee. Defaults: maker 1.5 bps, taker 4.5 bps, entry $30, target $200, Max Loss
  $1.5.
- `strategy net $` excludes trips cut by a data gap; `gap net $` is those unwinds.
- It is an approximation: no queue position, no latency, BBO only. Use it to rank variants
  on the same data, and confirm any change on live sessions before trusting the size of
  the effect.
