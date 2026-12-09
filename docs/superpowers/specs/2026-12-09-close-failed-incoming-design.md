# Close the incoming payment when pay fails

Small change.

## Why

`pay` creates an incoming payment on the receiver's wallet before it quotes and sends. When the send fails (seen in practice: amount bigger than the grant limit, outgoing create got a 403), nothing closes that incoming payment, so the receiver's wallet shows it as pending.

## Goals

- When we know no money is moving, mark the receiver's incoming payment completed so it stops showing as pending.
- Incoming payments we leave behind expire on their own after 10 minutes.
- An amount bigger than the grant's total limit is rejected before we touch the receiver's wallet.

## Non-goals

- No closing when the state is unknown: 5xx or no response on the outgoing create, the 20s `processing` timeout, a poll error. Money may still be in flight there.
- The pre-check doesn't compare against what's left on the grant (we don't know how much has been spent). The 403 path still handles that.
- No change to the error messages the agent sees.

## Approaches

Open Payments has no cancel. The two levers are `incomingPayment.complete` (we already ask for that permission) and `expiresAt` at creation.

1. Complete in the clear failure cases only, plus a 10 minute `expiresAt` as a fallback for the rest. Picked.
2. Complete in every failure, including unknown state. Rejected: it can break a payment that's still in flight, maybe after part of it was sent.
3. Only `expiresAt`, never complete. Rejected: the receiver still sees a pending payment for 10 minutes after a failure we know about.

## Design

All in `src/core/pay.ts`.

- Pre-check, after the sender wallet lookup and before the receiver grant: if `grant.limit` has the sender's `assetCode` and `assetScale` and `debit > grant.limit.value`, throw a `UserError` saying the amount is more than the grant's limit (show both amounts) and to run `op-mcp grant` with a bigger one. If asset code or scale differ, skip the check. For repeating grants the limit is per interval, which is still an upper bound for a single payment.
- Incoming payment create gets `expiresAt` = `d.now()` + 10 minutes, as an ISO string.
- New inner helper `closeIncoming(reason)`: calls `incomingPayment.complete` with the incoming token. It never throws. It logs `pay.incoming_closed` with the reason, or `pay.incoming_close_failed` with `errInfo` if the call fails.
- It's called (before rethrowing, or before returning) when:
  - quote creation fails
  - token rotation fails (the expired or revoked grant path)
  - the outgoing create is refused with a status under 500 (403, 401 after rotate, other 4xx)
  - the outgoing payment is `failed`, either on create or while polling. If part of the money arrived, closing is still right.
- It's not called on: an outgoing create with 5xx, no status, or a non-client error; the `processing` timeout; a poll error.
- The existing "money arrived" completion in `settle` stays as is.
- Tests in `test/core/pay.test.ts`: one per close case, one per no-close case (complete not called), the `expiresAt` value with an injected `now`, the pre-check rejecting before any receiver call, the pre-check skipped on an asset mismatch, and a failing complete still surfacing the original error.
- README: one line on the `pay` description saying a failed payment's incoming payment gets closed, and on the over-limit pre-check.

## Left to the builder

- Exact wording of the pre-check error and the log `reason` values.
