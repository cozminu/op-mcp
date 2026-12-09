# Grant Period and Fee Wording Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let `op-mcp grant` bound a repeating limit with `--for <duration>` (e.g. 10 EUR per day for 365 days), and tell agents in the `pay` description that network fees make `receiveAmount` lower than `debitAmount`.

**Architecture:** Pure ISO 8601 duration helpers in a new `src/core/interval.ts` (add a duration to a date, count whole intervals in a period, compute the end of a stored repeating interval). `buildInterval` in `src/commands/grant.ts` uses them to emit `R<n>/<now>/<interval>`. The end time is derived from the stored interval string, so `grant.json` doesn't change shape.

**Tech Stack:** TypeScript, vitest, commander, `@interledger/open-payments`.

**Spec:** `docs/superpowers/specs/2026-12-09-grant-period-and-fees-design.md`

## Global Constraints

- Follow this repo's existing style (interfaces, vitest `describe`/`it`, `UserError` for user-facing errors), not any external style guide.
- Rafiki semantics (verified in `rafiki/packages/backend/src/open_payments/payment/outgoing/limits.ts`, `getInterval`): `R<n>/<start>/<dur>` gives **n+1** intervals; `R0` is one interval; `R` or `R-1` is infinite. Each next interval starts at the previous interval's end (`Interval.after(interval.end, duration)`, luxon, half-open `[start, end)`). A payment after the last interval or before the start is rejected as `InsufficientGrant`.
- So `--interval P1D --for P365D` must send `R364/<now>/P1D` (365 intervals, ending exactly `now + 365 days`).
- Without `--for`, behavior is unchanged: `R/<now>/<interval>`.
- No `fee` field in the pay result.
- No em-dashes anywhere (code, docs, commit messages). No `Co-Authored-By` or other Claude attribution in commits.
- Commit messages follow the repo's history: plain imperative summary, e.g. "Add --for to bound grant interval".

## Review Focus

- Month ends: `--interval P1M --for P1Y` starting 2026-01-31 must count 12 intervals, stepping with luxon-style clamping (Jan 31 → Feb 28 → Mar 28 ...), end 2027-01-28. Pinned in Task 1.
- Uneven fit: `--interval P1W --for P1M` rounds down to 4 weeks and the printed end shows the real (shorter) end. Pinned in Tasks 1 and 2.
- Exact single interval: `--for` equal to `--interval` sends `R0`, not an error. Pinned in Task 1.
- Old or unbounded grants: `grant.json` with `interval: null`, `R/...`, or a malformed string shows no `Ends:` line and doesn't throw. Pinned in Task 2.
- Paying after the period ended: the wallet returns 403, and the message must mention the period may have ended, so the user knows to run `op-mcp grant`. Pinned in Task 2.

---

### Task 1: Interval helpers

**Files:**
- Create: `src/core/interval.ts`
- Test: `test/core/interval.test.ts`

**Interfaces:**
- Produces:
  - `DURATION_RE: RegExp` (moved from `src/commands/grant.ts:21`, same pattern)
  - `addDuration(date: Date, duration: string): Date`: UTC. Apply years and months first, clamping the day to the target month's last day (luxon semantics), then weeks and days, then hours, minutes, seconds. Throws `Error` if `duration` doesn't match `DURATION_RE` (callers validate first).
  - `countIntervals(start: Date, interval: string, period: string): { count: number; end: Date }`: steps `end = addDuration(end, interval)` cumulatively from `start` (not `start + i * interval`) while the next end is `<= addDuration(start, period)`. `count` is the number of whole intervals that fit (may be 0, then `end` equals `start`).
  - `intervalEnd(interval: string | null): Date | undefined`: for `R<n>/<iso start>/<duration>` with n >= 0, steps the duration n+1 times from start and returns the end. Returns `undefined` for `null`, `R/...`, `R-1/...`, or anything it can't parse. Never throws.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest'
import { addDuration, countIntervals, intervalEnd } from '../../src/core/interval.js'

const d = (s: string) => new Date(s)

describe('addDuration', () => {
  it('adds days and time', () => {
    expect(addDuration(d('2026-12-09T00:00:00.000Z'), 'P1DT12H').toISOString()).toBe('2026-12-10T12:00:00.000Z')
  })
  it('adds weeks', () => {
    expect(addDuration(d('2026-12-09T00:00:00.000Z'), 'P2W').toISOString()).toBe('2026-12-23T00:00:00.000Z')
  })
  it('clamps month ends', () => {
    expect(addDuration(d('2026-01-31T00:00:00.000Z'), 'P1M').toISOString()).toBe('2026-02-28T00:00:00.000Z')
  })
  it('handles leap years', () => {
    expect(addDuration(d('2028-02-29T00:00:00.000Z'), 'P1Y').toISOString()).toBe('2029-02-28T00:00:00.000Z')
  })
})

describe('countIntervals', () => {
  const start = d('2026-12-09T00:00:00.000Z')
  it('365 days of P1D', () => {
    expect(countIntervals(start, 'P1D', 'P365D')).toEqual({ count: 365, end: d('2027-12-09T00:00:00.000Z') })
  })
  it('rounds down an uneven fit', () => {
    expect(countIntervals(start, 'P1W', 'P1M')).toEqual({ count: 4, end: d('2027-01-06T00:00:00.000Z') })
  })
  it('exactly one interval', () => {
    expect(countIntervals(start, 'P1D', 'P1D')).toEqual({ count: 1, end: d('2026-12-10T00:00:00.000Z') })
  })
  it('period shorter than interval gives 0', () => {
    expect(countIntervals(start, 'P1W', 'P3D').count).toBe(0)
  })
  it('steps months cumulatively with clamping', () => {
    expect(countIntervals(d('2026-01-31T00:00:00.000Z'), 'P1M', 'P1Y')).toEqual({
      count: 12,
      end: d('2027-01-28T00:00:00.000Z'),
    })
  })
  it('hours', () => {
    expect(countIntervals(start, 'PT12H', 'P1D').count).toBe(2)
  })
})

describe('intervalEnd', () => {
  it('R364 of P1D ends 365 days later', () => {
    expect(intervalEnd('R364/2026-12-09T00:00:00.000Z/P1D')?.toISOString()).toBe('2027-12-09T00:00:00.000Z')
  })
  it('R0 is one interval', () => {
    expect(intervalEnd('R0/2026-12-09T00:00:00.000Z/P1W')?.toISOString()).toBe('2026-12-16T00:00:00.000Z')
  })
  it.each([null, 'R/2026-12-09T00:00:00.000Z/P1D', 'R-1/2026-12-09T00:00:00.000Z/P1D', 'garbage', 'R2/not-a-date/P1D', 'R2/2026-12-09T00:00:00.000Z/xyz'])(
    'returns undefined for %s',
    (i) => {
      expect(intervalEnd(i)).toBeUndefined()
    },
  )
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/core/interval.test.ts`
Expected: FAIL, cannot resolve `../../src/core/interval.js`

- [ ] **Step 3: Implement `src/core/interval.ts`** with the signatures above. Move `DURATION_RE` here and import it in `src/commands/grant.ts`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run test/core/interval.test.ts test/commands/grant.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/interval.ts test/core/interval.test.ts src/commands/grant.ts
git commit -m "Add ISO duration helpers for bounded grant intervals"
```

### Task 2: `grant --for`

**Files:**
- Modify: `src/commands/grant.ts` (`buildInterval`, `runGrant`, `formatGrantSummary`)
- Modify: `src/cli.ts:40-62` (grant command)
- Modify: `src/core/pay.ts:192-196` (403 message)
- Modify: `README.md` (Setup step 3)
- Test: `test/commands/grant.test.ts`, `test/core/pay.test.ts`

**Interfaces:**
- Consumes: `DURATION_RE`, `countIntervals`, `intervalEnd` from Task 1.
- Produces:
  - `buildInterval(duration: string, now: Date, forDuration?: string): string`: returns `R/<now>/<duration>` without `forDuration`; with it, `R<count - 1>/<now>/<duration>`. Throws `UserError` when `forDuration` is invalid (`Invalid --for "<value>". Use an ISO 8601 duration like P365D, P1Y or P6M.`) or when count is 0 (`--for <value> is shorter than one interval (<duration>).`).
  - `runGrant(opts: { limit: string; interval?: string; forDuration?: string; timeoutMs: number }, deps)`: throws `UserError('--for needs --interval, e.g. --interval P1D --for P365D.')` when `forDuration` is set without `interval`. All validation happens before the consent server starts (same as today's limit/interval validation).
  - `formatGrantSummary` adds `Ends:     <ISO end>` after the `Interval:` line when `intervalEnd(g.interval)` is defined; no line otherwise. `runGrant` already prints this summary after approval, so the real end shows up there.

- [ ] **Step 1: Write the failing tests** in `test/commands/grant.test.ts` (`NOW` is `2026-12-08T00:00:00.000Z` in this file):

```ts
describe('buildInterval with --for', () => {
  it('bounds to whole intervals', () => {
    expect(buildInterval('P1D', NOW, 'P365D')).toBe('R364/2026-12-08T00:00:00.000Z/P1D')
  })
  it('one interval is R0', () => {
    expect(buildInterval('P1W', NOW, 'P1W')).toBe('R0/2026-12-08T00:00:00.000Z/P1W')
  })
  it('rounds down', () => {
    expect(buildInterval('P1W', NOW, 'P1M')).toBe('R3/2026-12-08T00:00:00.000Z/P1W')
  })
  it('rejects invalid --for', () => {
    expect(() => buildInterval('P1D', NOW, '365 days')).toThrow(UserError)
  })
  it('rejects --for shorter than one interval', () => {
    expect(() => buildInterval('P1W', NOW, 'P3D')).toThrow(/shorter than one interval/)
  })
})
```

In the `runGrant` block:

```ts
  it('sends a bounded interval with --for', async () => {
    await runGrant({ limit: '10', interval: 'P1D', forDuration: 'P365D', timeoutMs: 1000 }, deps())
    expect(requestArgs.access_token.access[0].limits.interval).toBe('R364/2026-12-08T00:00:00.000Z/P1D')
  })
  it('--for without --interval fails before starting the server', async () => {
    // same assertion style as the existing 'invalid limit or interval fails before starting the server' test
  })
```

In the `formatGrantSummary` block:

```ts
  it('shows the end of a bounded grant', () => {
    const s = formatGrantSummary({ ...oldGrant, interval: 'R364/2026-12-08T00:00:00.000Z/P1D' }, NOW)
    expect(s).toContain('Ends:     2027-12-08T00:00:00.000Z')
  })
  it.each([null, 'R/2026-12-08T00:00:00.000Z/P1D', 'garbage'])('no Ends line for %s', (interval) => {
    expect(formatGrantSummary({ ...oldGrant, interval }, NOW)).not.toContain('Ends:')
  })
```

In `test/core/pay.test.ts`, extend the existing 403 test (or add one next to it) to assert the message matches `/period/`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/commands/grant.test.ts test/core/pay.test.ts`
Expected: FAIL on the new tests only.

- [ ] **Step 3: Implement**
  - `buildInterval` and `runGrant` per Interfaces.
  - `src/cli.ts`: `.option('--for <duration>', 'stop the repeating limit after this ISO 8601 duration, e.g. P365D')`, pass `forDuration: opts.for`.
  - `src/core/pay.ts` 403 message becomes: `"Payment was refused: it's more than what's left on the grant, the grant's time period has ended, or the grant was revoked. Run \`op-mcp grant\` for a new one."`
  - `README.md` Setup step 3: keep the `--limit 20 --interval P1W` example, then add:

    ````
    To stop after a set time, add `--for`. This allows 10 per day for 365 days:

    ```
    op-mcp grant --limit 10 --interval P1D --for P365D
    ```

    If `--for` isn't a whole number of intervals, it's rounded down and the real end date is printed.
    ````

- [ ] **Step 4: Run all tests and typecheck**

Run: `npm test && npm run typecheck`
Expected: all PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/commands/grant.ts src/cli.ts src/core/pay.ts README.md test/commands/grant.test.ts test/core/pay.test.ts
git commit -m "Add --for to bound a repeating grant limit"
```

### Task 3: Fee wording in `pay`

**Files:**
- Modify: `src/mcp/server.ts:44-52` (pay description)
- Modify: `README.md` (Connect an agent, the `Tools:` paragraph)
- Test: `test/mcp/server.test.ts`

**Interfaces:** none.

- [ ] **Step 1: Write the failing test** in `test/mcp/server.test.ts`, next to 'mentions currency in pay description when known':

```ts
  it('explains network fees in pay description', async () => {
    // same client setup as the currency test
    expect(pay.description).toMatch(/fees/)
    expect(pay.description).toContain('receiveAmount')
  })
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/mcp/server.test.ts`
Expected: FAIL on the new test.

- [ ] **Step 3: Add this sentence** to the pay description, after the "amount debited from the sender" sentence: `Network fees come out of that amount, so receiveAmount (what the recipient gets) can be lower than debitAmount; that's expected, not an error.` Add the same idea to the README `Tools:` paragraph in one sentence.

- [ ] **Step 4: Run all tests**

Run: `npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/mcp/server.ts README.md test/mcp/server.test.ts
git commit -m "Explain network fees in pay tool description"
```
