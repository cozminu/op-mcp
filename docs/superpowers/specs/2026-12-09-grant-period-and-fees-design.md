# Grant period and fee wording

Small change. Two independent parts.

## Why

- Fees: the agent saw `debitAmount` 2.00 and `receiveAmount` 1.00 after a payment and reported it as a possible bug. The difference is network fees. The `pay` tool description should say so, so agents explain it instead of flagging it.
- Grant period: today `op-mcp grant --limit 10 --interval P1D` repeats forever. Users should be able to bound it, e.g. "10 EUR per day for 365 days", for any period they choose.

## Goals

- `pay` description says network fees come out of the debited amount, so `receiveAmount` can be lower than `debitAmount`.
- New `grant` option `--for <ISO 8601 duration>`, used together with `--interval`, that ends the repeating limit after that period.
- README shows an example of a bounded grant.

## Non-goals

- No `fee` field in the pay result. Cross-currency payments mix FX into the difference, so a "fee" number would be wrong there.
- No `--until <date>` or `--repeat <n>` options.
- No change to the default: without `--for`, the grant repeats forever as today.

## Approaches

1. `--for P365D`: ISO duration, same style as `--interval`. Repetitions are computed by counting how many intervals fit. Picked: reads like the user's own phrasing and matches the existing flag style.
2. `--repeat 365`: raw repetition count. Least code, but the user does the math.
3. `--until 2027-12-09`: end date. Friendliest for a real deadline, which the user doesn't have.

## Design

- `buildInterval(duration, now, forDuration?)` returns `R<n>/<now>/<duration>` when `--for` is given, `R/<now>/<duration>` otherwise.
- `n` = number of whole intervals that fit between `now` and `now + forDuration`, found by stepping the interval from `now` with calendar date math (so `P1M` steps work). Not an even fit (e.g. `--interval P1W --for P1M`): round down.
- After the grant is approved, print the actual end time when `--for` was used, so a rounded-down period is visible.
- Errors (`UserError`):
  - `--for` without `--interval`
  - `--for` not a valid ISO 8601 duration
  - `--for` shorter than one interval (`n` would be 0)
- `grant --show` prints the end time for bounded grants (derived from the stored interval string, or stored alongside; builder's call).
- `pay` tool description in `src/mcp/server.ts` gets one sentence about network fees and `receiveAmount` vs `debitAmount`.
- README: in Setup step 3, add `op-mcp grant --limit 10 --interval P1D --for P365D` ("10 per day for 365 days") next to the existing example, and a line on fees next to the `pay` tool description.

## Left to the builder

- Settled: Rafiki's `getInterval` treats `R<n>` as n+1 intervals and rejects payments after the last one (`InsufficientGrant`). So `--for P365D` with `P1D` sends `R364`. The 403 message in `pay` should mention the period may have ended.
- Settled: the end time is derived from the stored interval string, `grant.json` doesn't change.
- Tests for `buildInterval` with `--for` (even fit, round down, months, too short, missing `--interval`).
