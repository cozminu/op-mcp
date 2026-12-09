import type { Logger } from 'pino'
import { OpenPaymentsClientError, isFinalizedGrantWithAccessToken } from '@interledger/open-payments'
import { fromMinorUnits, toMinorUnits } from './amount.js'
import type { Config } from './config.js'
import { UserError } from './errors.js'
import { expiresAtFrom, type StoredGrant, type saveRotatedToken } from './grant-store.js'
import type { OpClient } from './op-client.js'
import { normalizeWalletAddress } from './wallet.js'

export interface PayDeps {
  client: OpClient
  config: Config
  logger: Logger
  loadGrant: () => Promise<StoredGrant | undefined>
  saveRotatedToken: typeof saveRotatedToken
  now: () => Date
  /** Defaults: real timers, poll every second for up to 20 seconds. */
  sleep?: (ms: number) => Promise<void>
  settle?: { intervalMs: number; timeoutMs: number }
}

export type PayStatus = 'completed' | 'failed' | 'processing'

export interface PayResult {
  outgoingPaymentId: string
  recipient: string
  debitAmount: string
  receiveAmount: string
  sentAmount: string
  failed: boolean
  status: PayStatus
  grantSpent: string | null
  grantLimit: string
}

type Amount = { value: string; assetCode: string; assetScale: number }
type PaymentView = {
  id: string
  failed: boolean
  debitAmount: Amount
  receiveAmount: Amount
  sentAmount: Amount
  grantSpentDebitAmount?: Amount
}

const DEFAULT_SETTLE = { intervalMs: 1_000, timeoutMs: 20_000 }
/** Leftover incoming payments (unknown-state failures) expire on their own after this. */
const INCOMING_EXPIRY_MS = 10 * 60_000
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const ROTATE_WINDOW_MS = 30_000
const EXPIRED_MSG = 'Grant is expired or revoked. Run `op-mcp grant` for a new one.'

function fmt(a: Amount): string {
  return `${fromMinorUnits(a.value, a.assetScale)} ${a.assetCode}`
}

/** Safe-to-log/show summary of an error; never the error object itself. */
function errInfo(e: unknown): { status?: number; code?: string; description?: string } {
  if (e instanceof OpenPaymentsClientError) {
    return { status: e.status, code: e.code, description: e.description }
  }
  if (e instanceof UserError) {
    const c = e.cause
    if (c instanceof OpenPaymentsClientError) return { status: c.status, code: c.code, description: e.message }
    return { description: e.message }
  }
  return {}
}

function describe(e: unknown): string {
  const d = errInfo(e).description
  return d && d.length > 0 ? d : 'unknown error'
}

export async function pay(walletAddress: string, amount: string, deps: PayDeps): Promise<PayResult> {
  const { client, config, logger } = deps
  logger.info({ event: 'pay.started', recipient: walletAddress, amount })
  try {
    return await run(walletAddress, amount, deps)
  } catch (e) {
    logger.error({ event: 'pay.failed', recipient: walletAddress, amount, ...errInfo(e) })
    throw e
  }

  async function run(recipientInput: string, amountInput: string, d: PayDeps): Promise<PayResult> {
    let grant = await d.loadGrant()
    if (!grant) throw new UserError('No grant saved. Run `op-mcp grant --limit <amount>` first.')
    if (grant.walletAddress !== config.walletAddress) {
      throw new UserError(
        `Saved grant is for ${grant.walletAddress}, not ${config.walletAddress}. Run \`op-mcp grant\` again.`,
      )
    }

    let sender
    try {
      sender = await client.walletAddress.get({ url: config.walletAddress })
    } catch (e) {
      throw new UserError(`Couldn't find your wallet at ${config.walletAddress}: ${describe(e)}`, { cause: e })
    }
    const debit = toMinorUnits(amountInput, sender.assetScale)
    const limit = grant.limit as Amount | undefined
    if (
      limit &&
      limit.assetCode === sender.assetCode &&
      limit.assetScale === sender.assetScale &&
      BigInt(debit) > BigInt(limit.value)
    ) {
      const asked = fmt({ value: debit, assetCode: sender.assetCode, assetScale: sender.assetScale })
      throw new UserError(
        `${asked} is more than the grant's limit of ${fmt(limit)}. Run \`op-mcp grant --limit <amount>\` for a bigger one.`,
      )
    }

    const receiverUrl = normalizeWalletAddress(recipientInput)
    let receiver
    try {
      receiver = await client.walletAddress.get({ url: receiverUrl })
    } catch {
      throw new UserError(`Couldn't find a wallet at ${receiverUrl}.`)
    }

    let incomingId: string
    let incomingToken: string
    try {
      const g = await client.grant.request(
        { url: receiver.authServer },
        { access_token: { access: [{ type: 'incoming-payment', actions: ['create', 'read', 'complete'] }] } },
      )
      if (!isFinalizedGrantWithAccessToken(g)) throw new UserError('Receiver wallet did not issue an access token.')
      incomingToken = g.access_token.value
      const inc = await client.incomingPayment.create(
        { url: receiver.resourceServer, accessToken: g.access_token.value },
        { walletAddress: receiver.id, expiresAt: new Date(d.now().getTime() + INCOMING_EXPIRY_MS).toISOString() },
      )
      incomingId = inc.id
    } catch (e) {
      if (e instanceof UserError) throw e
      throw new UserError(`Couldn't create an incoming payment at ${receiverUrl}: ${describe(e)}`, { cause: e })
    }

    let incomingClosed = false
    /**
     * Mark the incoming payment completed so the receiver stops seeing it as pending.
     * Only for failures where no money can still be moving. At most once; never throws.
     */
    async function closeIncoming(reason: 'quote_failed' | 'grant_expired' | 'payment_refused' | 'payment_failed') {
      if (incomingClosed) return
      incomingClosed = true
      try {
        await client.incomingPayment.complete({ url: incomingId, accessToken: incomingToken })
        logger.info({ event: 'pay.incoming_closed', reason })
      } catch (e) {
        logger.warn({ event: 'pay.incoming_close_failed', reason, ...errInfo(e) })
      }
    }

    let quoteId: string
    try {
      const g = await client.grant.request(
        { url: sender.authServer },
        { access_token: { access: [{ type: 'quote', actions: ['create', 'read'] }] } },
      )
      if (!isFinalizedGrantWithAccessToken(g)) throw new UserError('Your wallet did not issue a quote access token.')
      const q = await client.quote.create(
        { url: sender.resourceServer, accessToken: g.access_token.value },
        {
          method: 'ilp',
          walletAddress: sender.id,
          receiver: incomingId,
          debitAmount: { value: debit, assetCode: sender.assetCode, assetScale: sender.assetScale },
        },
      )
      quoteId = q.id
    } catch (e) {
      await closeIncoming('quote_failed')
      if (e instanceof UserError) throw e
      throw new UserError(`Couldn't get a quote: ${describe(e)}`, { cause: e })
    }

    const rotate = async (current: StoredGrant): Promise<StoredGrant> => {
      try {
        const r = await client.token.rotate({ url: current.manageUrl, accessToken: current.accessToken })
        const next = await d.saveRotatedToken(current.manageUrl, {
          accessToken: r.access_token.value,
          manageUrl: r.access_token.manage,
          expiresAt: expiresAtFrom(r.access_token.expires_in, d.now()),
        })
        logger.info({ event: 'token.rotated', expiresAt: next.expiresAt })
        return next
      } catch (e) {
        logger.warn({ event: 'token.rotate_failed', ...errInfo(e) })
        await closeIncoming('grant_expired')
        throw new UserError(EXPIRED_MSG)
      }
    }

    if (grant.expiresAt !== null && new Date(grant.expiresAt).getTime() - d.now().getTime() <= ROTATE_WINDOW_MS) {
      grant = await rotate(grant)
    }

    const create = (g: StoredGrant) =>
      client.outgoingPayment.create(
        { url: sender.resourceServer, accessToken: g.accessToken },
        { walletAddress: sender.id, quoteId },
      )

    let payment: PaymentView
    try {
      try {
        payment = await create(grant)
      } catch (e) {
        if (!(e instanceof OpenPaymentsClientError && e.status === 401)) throw e
        grant = await rotate(grant)
        try {
          payment = await create(grant)
        } catch (e2) {
          if (e2 instanceof OpenPaymentsClientError && e2.status === 401) throw new UserError(EXPIRED_MSG)
          throw e2
        }
      }
    } catch (e) {
      if (e instanceof UserError) {
        await closeIncoming('grant_expired')
        throw e
      }
      const known = e instanceof OpenPaymentsClientError && e.status !== undefined && e.status < 500
      if (known) await closeIncoming('payment_refused')
      if (e instanceof OpenPaymentsClientError && e.status === 403) {
        throw new UserError(
          "Payment was refused: it's more than what's left on the grant, the grant's time period has ended, or the grant was revoked. Run `op-mcp grant` for a new one.",
          { cause: e },
        )
      }
      if (!(e instanceof OpenPaymentsClientError) || e.status === undefined || e.status >= 500) {
        throw new UserError(
          "Payment request didn't get a response, so its state is unknown. Check the wallet before trying again.",
          { cause: e },
        )
      }
      throw new UserError(`Payment failed: ${describe(e)}`, { cause: e })
    }

    // The payment exists now; nothing below may throw (a retry would pay twice).
    const settled = await settle(payment, grant.accessToken)
    payment = settled.payment
    const status = settled.status
    let grantLimit = 'unknown'
    try {
      grantLimit = fmt(grant.limit)
    } catch {
      // keep fallback
    }
    const result: PayResult = {
      outgoingPaymentId: payment.id,
      recipient: receiver.id,
      debitAmount: fmt(payment.debitAmount),
      receiveAmount: fmt(payment.receiveAmount),
      sentAmount: fmt(payment.sentAmount),
      failed: payment.failed,
      status,
      grantSpent: payment.grantSpentDebitAmount ? fmt(payment.grantSpentDebitAmount) : null,
      grantLimit,
    }
    logger.info({
      event: 'pay.succeeded',
      outgoingPaymentId: result.outgoingPaymentId,
      recipient: result.recipient,
      debitAmount: result.debitAmount,
      receiveAmount: result.receiveAmount,
      sentAmount: result.sentAmount,
      failed: result.failed,
      status,
    })
    return result

    /**
     * Poll until the receiver has the money (then close its incoming payment), the
     * outgoing payment fails, or the timeout passes. Never throws.
     */
    async function settle(created: PaymentView, accessToken: string): Promise<{ payment: PaymentView; status: PayStatus }> {
      if (created.failed) {
        await closeIncoming('payment_failed')
        return { payment: created, status: 'failed' }
      }
      const { intervalMs, timeoutMs } = d.settle ?? DEFAULT_SETTLE
      const sleep = d.sleep ?? realSleep
      const target = BigInt(created.receiveAmount.value)
      let current = created
      try {
        for (let i = 0; i < Math.max(1, Math.ceil(timeoutMs / intervalMs)); i++) {
          await sleep(intervalMs)
          current = await client.outgoingPayment.get({ url: created.id, accessToken })
          if (current.failed) {
            await closeIncoming('payment_failed')
            return { payment: current, status: 'failed' }
          }
          const inc = await client.incomingPayment.get({ url: incomingId, accessToken: incomingToken })
          if (inc.completed || BigInt(inc.receivedAmount.value) >= target) {
            if (!inc.completed) {
              try {
                await client.incomingPayment.complete({ url: incomingId, accessToken: incomingToken })
              } catch (e) {
                logger.warn({ event: 'pay.complete_failed', outgoingPaymentId: created.id, ...errInfo(e) })
              }
            }
            return { payment: current, status: 'completed' }
          }
        }
      } catch (e) {
        logger.warn({ event: 'pay.poll_failed', outgoingPaymentId: created.id, ...errInfo(e) })
      }
      return { payment: current, status: 'processing' }
    }
  }
}
