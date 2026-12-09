# Close Failed Incoming Payment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop failed `pay` calls from leaving a pending incoming payment on the receiver's wallet.

**Architecture:** All changes are in `src/core/pay.ts`. A pre-check rejects amounts above the grant's total limit before the receiver is contacted. Incoming payments are created with a 10 minute `expiresAt`. An idempotent, never-throwing `closeIncoming(reason)` helper calls `incomingPayment.complete` on every failure where we know no money is moving.

**Tech Stack:** TypeScript, vitest, `@interledger/open-payments`, pino.

**Spec:** `docs/superpowers/specs/2026-12-09-close-failed-incoming-design.md`

## Global Constraints

- Follow this repo's existing style (interfaces, vitest `describe`/`it`, `UserError` for user-facing errors, mocks as in `test/core/pay.test.ts`), not any external style guide.
- Never close the incoming payment when state is unknown: outgoing create with status >= 500, no status, or a non-`OpenPaymentsClientError`; the `processing` timeout; a poll error.
- Error messages the agent sees don't change (except the new pre-check error).
- `closeIncoming` never throws and calls `complete` at most once per `pay` call.
- Incoming payment `expiresAt` = `d.now()` + 10 minutes, ISO string.
- Pre-check compares only against `grant.limit` (total), strict `>`, and only when `grant.limit` exists with the sender's `assetCode` and `assetScale`.
- No em-dashes anywhere. No `Co-Authored-By` or other Claude attribution in commits.
- Commit messages follow the repo's history: plain imperative summary, e.g. "Close the incoming payment when pay fails".

## Review Focus

- Amount exactly equal to the grant limit: must be allowed (strict `>`). Pinned in Task 1.
- Old `grant.json` with no `limit`: pre-check skipped, no throw. The existing test "returns success after create even if grant limit is missing" must keep passing. Checked in Task 1.
- Rotation fails inside the 401 retry: rotate's own close and the outer catch's close must not call `complete` twice. Pinned in Task 3.
- `complete` itself fails while closing after a 403: the agent still gets the 403 message, not the close error. Pinned in Task 3.
- Outgoing create 502 or network error: `complete` must not be called. Pinned in Task 3.

---

### Task 1: Reject amounts over the grant's total limit

**Files:**
- Modify: `src/core/pay.ts` (in `run`, right after `const debit = toMinorUnits(...)`, before the receiver lookup)
- Test: `test/core/pay.test.ts`

**Interfaces:**
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing tests** (grant limit in fixtures is `5000` USD scale 2, i.e. 50.00 USD)

```ts
it('rejects an amount over the grant limit before contacting the receiver', async () => {
  const p = pay('$w.example/bob', '50.01', deps)
  await expect(p).rejects.toThrow(UserError)
  await expect(p).rejects.toThrow(/50\.01 USD is more than the grant's limit of 50\.00 USD/)
  expect(calls.receiverGet).toBe(0)
  expect(client.incomingPayment.create).not.toHaveBeenCalled()
})

it('allows an amount equal to the grant limit', async () => {
  const r = await pay('$w.example/bob', '50.00', deps)
  expect(r.outgoingPaymentId).toBe('https://rs.example/op/1')
})

it('skips the limit check when the grant limit is in another asset', async () => {
  grant = { ...baseGrant, limit: { value: '100', assetCode: 'EUR', assetScale: 2 } }
  const r = await pay('$w.example/bob', '2.50', deps)
  expect(r.outgoingPaymentId).toBe('https://rs.example/op/1')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/core/pay.test.ts`
Expected: the first new test FAILS (no rejection). The other two pass already.

- [ ] **Step 3: Implement the check**

If `grant.limit` is set, `grant.limit.assetCode === sender.assetCode`, `grant.limit.assetScale === sender.assetScale`, and `BigInt(debit) > BigInt(grant.limit.value)`, throw:

```ts
new UserError(
  `${fmt(debitAmount)} is more than the grant's limit of ${fmt(grant.limit)}. Run \`op-mcp grant --limit <amount>\` for a bigger one.`,
)
```

where `debitAmount` is `{ value: debit, assetCode: sender.assetCode, assetScale: sender.assetScale }`.

- [ ] **Step 4: Run all tests**

Run: `npm test && npm run typecheck`
Expected: PASS, including "returns success after create even if grant limit is missing".

- [ ] **Step 5: Commit**

```bash
git add src/core/pay.ts test/core/pay.test.ts
git commit -m "Reject a pay amount over the grant's total limit"
```

### Task 2: Expire incoming payments after 10 minutes

**Files:**
- Modify: `src/core/pay.ts` (constant near `DEFAULT_SETTLE`; `client.incomingPayment.create` call)
- Test: `test/core/pay.test.ts`

**Interfaces:**
- Produces: `const INCOMING_EXPIRY_MS = 10 * 60_000` in `pay.ts` (module-private).

- [ ] **Step 1: Write the failing test**

```ts
it('creates the incoming payment with a 10 minute expiry', async () => {
  await pay('$w.example/bob', '2.50', deps)
  expect(client.incomingPayment.create).toHaveBeenCalledWith(
    { url: 'https://rrs.example', accessToken: 'tok-incoming-payment' },
    { walletAddress: RECEIVER, expiresAt: '2026-12-08T00:10:00.000Z' },
  )
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/core/pay.test.ts -t "10 minute expiry"`
Expected: FAIL, called without `expiresAt`.

- [ ] **Step 3: Pass `expiresAt: new Date(d.now().getTime() + INCOMING_EXPIRY_MS).toISOString()` to `incomingPayment.create`**

- [ ] **Step 4: Run all tests**

Run: `npm test && npm run typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/pay.ts test/core/pay.test.ts
git commit -m "Expire incoming payments after 10 minutes"
```

### Task 3: Close the incoming payment on known failures

**Files:**
- Modify: `src/core/pay.ts` (new inner helper after the incoming payment is created; quote catch; `rotate` catch; outgoing create outer catch; `settle` failed returns)
- Modify: `README.md:74` (the `pay` tool line)
- Test: `test/core/pay.test.ts`

**Interfaces:**
- Produces: inner `async function closeIncoming(reason: 'quote_failed' | 'grant_expired' | 'payment_refused' | 'payment_failed'): Promise<void>` inside `run`. Idempotent via a local `let incomingClosed = false`. Calls `client.incomingPayment.complete({ url: incomingId, accessToken: incomingToken })`. On success logs info `{ event: 'pay.incoming_closed', reason }`; on error logs warn `{ event: 'pay.incoming_close_failed', reason, ...errInfo(e) }`. Never throws.

Where it's called:
- quote `catch`: `'quote_failed'`, then rethrow as today.
- `rotate` `catch`: `'grant_expired'`, then throw `EXPIRED_MSG` as today.
- outgoing create outer `catch`: `'grant_expired'` for the `UserError` (401 twice), `'payment_refused'` for 403 and any other `OpenPaymentsClientError` with status < 500. Not called on the "state is unknown" branch.
- `settle`: `'payment_failed'` before both `return { ..., status: 'failed' }`.

- [ ] **Step 1: Write the failing tests.** Add `const COMPLETE_ARGS = { url: 'https://rrs.example/in/1', accessToken: 'tok-incoming-payment' }` near the top. Update two existing tests:

```ts
// 'is failed when the outgoing payment fails while waiting': replace the last line with
expect(client.incomingPayment.complete).toHaveBeenCalledWith(COMPLETE_ARGS)
// 'is failed without waiting when create already reports failed': add
expect(client.incomingPayment.complete).toHaveBeenCalledWith(COMPLETE_ARGS)
```

New tests:

```ts
it('closes the incoming payment when the outgoing payment is refused with 403', async () => {
  outgoingCreate.mockRejectedValue(clientError(403))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/more than what's left on the grant/)
  expect(client.incomingPayment.complete).toHaveBeenCalledTimes(1)
  expect(client.incomingPayment.complete).toHaveBeenCalledWith(COMPLETE_ARGS)
  expect(logs.some((l) => l.event === 'pay.incoming_closed' && l.reason === 'payment_refused')).toBe(true)
})

it('closes the incoming payment on another 4xx', async () => {
  outgoingCreate.mockRejectedValue(clientError(400))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow('Payment failed: desc')
  expect(client.incomingPayment.complete).toHaveBeenCalledTimes(1)
})

it('closes the incoming payment when the quote fails', async () => {
  client.quote.create.mockRejectedValueOnce(clientError(500))
  await expect(pay('$w.example/bob', '1', deps)).rejects.toThrow(/Couldn't get a quote/)
  expect(client.incomingPayment.complete).toHaveBeenCalledWith(COMPLETE_ARGS)
  expect(logs.some((l) => l.event === 'pay.incoming_closed' && l.reason === 'quote_failed')).toBe(true)
})

it('closes the incoming payment when rotation before paying fails', async () => {
  grant = { ...baseGrant, expiresAt: new Date(NOW.getTime() - 10_000).toISOString() }
  rotate.mockRejectedValueOnce(clientError(401))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/expired or revoked/)
  expect(client.incomingPayment.complete).toHaveBeenCalledTimes(1)
})

it('closes the incoming payment once when rotation fails after a 401', async () => {
  outgoingCreate.mockRejectedValueOnce(clientError(401))
  rotate.mockRejectedValueOnce(clientError(401))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/expired or revoked/)
  expect(client.incomingPayment.complete).toHaveBeenCalledTimes(1)
})

it('closes the incoming payment on 401 twice', async () => {
  outgoingCreate.mockRejectedValue(clientError(401))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/expired or revoked/)
  expect(client.incomingPayment.complete).toHaveBeenCalledTimes(1)
})

it('a failure to close still surfaces the original error', async () => {
  outgoingCreate.mockRejectedValue(clientError(403))
  client.incomingPayment.complete.mockRejectedValue(clientError(404))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/more than what's left on the grant/)
  expect(logs.some((l) => l.event === 'pay.incoming_close_failed' && l.status === 404)).toBe(true)
  expect(logs.at(-1)).toMatchObject({ event: 'pay.failed', status: 403 })
})

it('leaves the incoming payment open when the outgoing create state is unknown', async () => {
  outgoingCreate.mockRejectedValue(clientError(502))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/state is unknown/)
  outgoingCreate.mockRejectedValue(new Error('ECONNRESET'))
  await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/state is unknown/)
  expect(client.incomingPayment.complete).not.toHaveBeenCalled()
})

it('leaves the incoming payment open when polling errors', async () => {
  client.outgoingPayment.get.mockRejectedValue(clientError(500))
  const r = await pay('$w.example/bob', '2.50', deps)
  expect(r.status).toBe('processing')
  expect(client.incomingPayment.complete).not.toHaveBeenCalled()
})
```

The existing "is processing when the money has not arrived before the timeout" test already pins no close on timeout; keep it.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/core/pay.test.ts`
Expected: the close tests FAIL (`complete` not called); the "leaves ... open" tests pass.

- [ ] **Step 3: Implement `closeIncoming` and the call sites listed above**

The 403 `UserError` in "a failure to close" must still carry the 403 cause, so `pay.failed` logs `status: 403`. `rotate` is defined after the incoming payment exists, so it can call `closeIncoming` directly.

- [ ] **Step 4: Update README.md:74.** After "marks the recipient's incoming payment as completed", add that it also closes the incoming payment when the payment fails or is refused, and that an amount above the grant's total limit is rejected before anything is sent. Keep the existing sentences.

- [ ] **Step 5: Run all tests**

Run: `npm test && npm run typecheck`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/core/pay.ts test/core/pay.test.ts README.md
git commit -m "Close the incoming payment when pay fails"
```
