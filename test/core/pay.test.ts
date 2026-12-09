import { describe, it, expect, beforeEach, vi } from 'vitest'
import { pino } from 'pino'
import { OpenPaymentsClientError } from '@interledger/open-payments'

import { UserError } from '../../src/core/errors.js'
import type { StoredGrant } from '../../src/core/grant-store.js'
import { pay, type PayDeps } from '../../src/core/pay.js'

const NOW = new Date('2026-12-08T00:00:00.000Z')
const SENDER = 'https://wallet.example/alice'
const RECEIVER = 'https://w.example/bob'

const baseGrant: StoredGrant = {
  walletAddress: SENDER,
  accessToken: 'SECRET-AT',
  manageUrl: 'https://auth.example/token/1',
  expiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
  continueUri: 'https://auth.example/continue/1',
  continueToken: 'SECRET-CT',
  limit: { value: '5000', assetCode: 'USD', assetScale: 2 },
  interval: null,
  createdAt: NOW.toISOString(),
}

const COMPLETE_ARGS = { url: 'https://rrs.example/in/1', accessToken: 'tok-incoming-payment' }

const SECRETS = ['SECRET-AT', 'SECRET-CT', 'ROTATED-AT', 'fresh']

function clientError(status?: number) {
  return new OpenPaymentsClientError('boom SECRET-AT', { description: 'desc', status, code: 'c' })
}

describe('pay', () => {
  let grant: StoredGrant | undefined
  let calls: { receiverGet: number }
  let client: any
  let saveRotated: ReturnType<typeof vi.fn>
  let logs: any[]
  let deps: PayDeps
  let outgoingCreate: ReturnType<typeof vi.fn>
  let rotate: ReturnType<typeof vi.fn>

  beforeEach(() => {
    grant = { ...baseGrant }
    calls = { receiverGet: 0 }
    logs = []
    const sender = {
      id: SENDER,
      authServer: 'https://auth.example',
      resourceServer: 'https://rs.example',
      assetCode: 'USD',
      assetScale: 2,
    }
    const receiver = {
      id: RECEIVER,
      authServer: 'https://rauth.example',
      resourceServer: 'https://rrs.example',
      assetCode: 'USD',
      assetScale: 2,
    }
    outgoingCreate = vi.fn(async () => ({
      id: 'https://rs.example/op/1',
      failed: false,
      debitAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      receiveAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      sentAmount: { value: '0', assetCode: 'USD', assetScale: 2 },
      grantSpentDebitAmount: { value: '1000', assetCode: 'USD', assetScale: 2 },
    }))
    rotate = vi.fn(async () => ({
      access_token: { value: 'ROTATED-AT', manage: 'https://auth.example/token/2', expires_in: 600 },
    }))
    client = {
      walletAddress: {
        get: vi.fn(async ({ url }: any) => {
          if (url === SENDER) return sender
          calls.receiverGet++
          return receiver
        }),
      },
      grant: {
        request: vi.fn(async (_: any, body: any) => ({
          access_token: { value: `tok-${body.access_token.access[0].type}`, manage: 'm' },
          continue: { uri: 'c', access_token: { value: 'x' } },
        })),
      },
      incomingPayment: {
        create: vi.fn(async () => ({ id: 'https://rrs.example/in/1' })),
        get: vi.fn(async () => ({
          id: 'https://rrs.example/in/1',
          completed: false,
          receivedAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
        })),
        complete: vi.fn(async () => ({ id: 'https://rrs.example/in/1', completed: true })),
      },
      quote: { create: vi.fn(async () => ({ id: 'https://rs.example/q/1' })) },
      outgoingPayment: {
        create: outgoingCreate,
        get: vi.fn(async () => ({
          id: 'https://rs.example/op/1',
          failed: false,
          debitAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
          receiveAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
          sentAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
          grantSpentDebitAmount: { value: '1250', assetCode: 'USD', assetScale: 2 },
        })),
      },
      token: { rotate },
    }
    saveRotated = vi.fn(async (_prev: string, t: any) => ({ ...grant!, ...t }))
    deps = {
      client,
      config: { walletAddress: SENDER, keyId: 'k', privateKeyPath: '/k' },
      logger: pino({ level: 'silent' }),
      loadGrant: async () => grant,
      saveRotatedToken: saveRotated as any,
      now: () => NOW,
      sleep: async () => {},
      settle: { intervalMs: 1, timeoutMs: 3 },
    }
    const capture = (level: string) => (o: any) => logs.push({ level, ...o })
    deps.logger = { info: capture('info'), warn: capture('warn'), error: capture('error') } as any
  })

  async function noSecrets(p: Promise<unknown>) {
    let text: string
    try {
      text = JSON.stringify(await p)
    } catch (e) {
      text = (e as Error).message
    }
    expect(text.length).toBeGreaterThan(2)
    for (const s of SECRETS) expect(text).not.toContain(s)
    expect(JSON.stringify(logs)).not.toMatch(/SECRET|ROTATED|fresh/)
  }

  it('returns success after create even if grant limit is missing', async () => {
    grant = { ...baseGrant } as any
    delete (grant as any).limit
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.outgoingPaymentId).toBe('https://rs.example/op/1')
    expect(typeof r.grantLimit).toBe('string')
  })

  it('maps sender wallet lookup failure to UserError', async () => {
    client.walletAddress.get.mockImplementationOnce(async () => {
      throw new Error('net down')
    })
    const p = pay('$w.example/bob', '2.50', deps)
    await expect(p).rejects.toThrow(UserError)
    await expect(p).rejects.toThrow(/Couldn't find your wallet/)
  })

  it('happy path', async () => {
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(client.quote.create).toHaveBeenCalledWith(
      { url: 'https://rs.example', accessToken: 'tok-quote' },
      expect.objectContaining({
        method: 'ilp',
        walletAddress: SENDER,
        receiver: 'https://rrs.example/in/1',
        debitAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      }),
    )
    expect(outgoingCreate).toHaveBeenCalledWith(
      { url: 'https://rs.example', accessToken: 'SECRET-AT' },
      { walletAddress: SENDER, quoteId: 'https://rs.example/q/1' },
    )
    expect(r).toEqual({
      outgoingPaymentId: 'https://rs.example/op/1',
      recipient: RECEIVER,
      debitAmount: '2.50 USD',
      receiveAmount: '2.50 USD',
      sentAmount: '2.50 USD',
      failed: false,
      status: 'completed',
      grantSpent: '12.50 USD',
      grantLimit: '50.00 USD',
    })
    expect(logs.map((l) => l.event)).toEqual(['pay.started', 'pay.succeeded'])
    await noSecrets(Promise.resolve(r))
  })

  it('asks the receiver for create, read and complete', async () => {
    await pay('$w.example/bob', '2.50', deps)
    expect(client.grant.request).toHaveBeenCalledWith(
      { url: 'https://rauth.example' },
      { access_token: { access: [{ type: 'incoming-payment', actions: ['create', 'read', 'complete'] }] } },
    )
  })

  it('creates the incoming payment with a 10 minute expiry', async () => {
    await pay('$w.example/bob', '2.50', deps)
    expect(client.incomingPayment.create).toHaveBeenCalledWith(
      { url: 'https://rrs.example', accessToken: 'tok-incoming-payment' },
      { walletAddress: RECEIVER, expiresAt: '2026-12-08T00:10:00.000Z' },
    )
  })

  it('waits for the money to arrive, then marks the incoming payment complete', async () => {
    client.incomingPayment.get
      .mockResolvedValueOnce({ completed: false, receivedAmount: { value: '0', assetCode: 'USD', assetScale: 2 } })
      .mockResolvedValueOnce({ completed: false, receivedAmount: { value: '250', assetCode: 'USD', assetScale: 2 } })
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.status).toBe('completed')
    expect(r.sentAmount).toBe('2.50 USD')
    expect(client.incomingPayment.get).toHaveBeenCalledTimes(2)
    expect(client.incomingPayment.get).toHaveBeenCalledWith({ url: 'https://rrs.example/in/1', accessToken: 'tok-incoming-payment' })
    expect(client.outgoingPayment.get).toHaveBeenCalledWith({ url: 'https://rs.example/op/1', accessToken: 'SECRET-AT' })
    expect(client.incomingPayment.complete).toHaveBeenCalledWith({ url: 'https://rrs.example/in/1', accessToken: 'tok-incoming-payment' })
    expect(logs.find((l) => l.event === 'pay.succeeded')).toMatchObject({ status: 'completed' })
  })

  it('is processing when the money has not arrived before the timeout', async () => {
    client.incomingPayment.get.mockResolvedValue({ completed: false, receivedAmount: { value: '0', assetCode: 'USD', assetScale: 2 } })
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.status).toBe('processing')
    expect(client.incomingPayment.get).toHaveBeenCalledTimes(3)
    expect(client.incomingPayment.complete).not.toHaveBeenCalled()
  })

  it('is failed when the outgoing payment fails while waiting', async () => {
    client.outgoingPayment.get.mockResolvedValue({ ...(await outgoingCreate()), failed: true })
    outgoingCreate.mockClear()
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.status).toBe('failed')
    expect(r.failed).toBe(true)
    expect(client.incomingPayment.complete).toHaveBeenCalledWith(COMPLETE_ARGS)
  })

  it('is failed without waiting when create already reports failed', async () => {
    outgoingCreate.mockResolvedValueOnce({ ...(await outgoingCreate()), failed: true })
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.status).toBe('failed')
    expect(client.outgoingPayment.get).not.toHaveBeenCalled()
    expect(client.incomingPayment.complete).toHaveBeenCalledWith(COMPLETE_ARGS)
  })

  it('a polling error after create still returns the payment, as processing', async () => {
    client.outgoingPayment.get.mockRejectedValue(clientError(500))
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.status).toBe('processing')
    expect(r.outgoingPaymentId).toBe('https://rs.example/op/1')
    expect(logs.some((l) => l.event === 'pay.poll_failed' && l.status === 500)).toBe(true)
    await noSecrets(Promise.resolve(r))
  })

  it('a failure to mark complete still reports completed', async () => {
    client.incomingPayment.complete.mockRejectedValue(clientError(403))
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(r.status).toBe('completed')
    expect(logs.some((l) => l.event === 'pay.complete_failed' && l.status === 403)).toBe(true)
    await noSecrets(Promise.resolve(r))
  })

  it('grantSpent is null when absent', async () => {
    outgoingCreate.mockResolvedValueOnce({
      id: 'x',
      failed: false,
      debitAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      receiveAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      sentAmount: { value: '0', assetCode: 'USD', assetScale: 2 },
    })
    client.outgoingPayment.get.mockResolvedValue({
      id: 'x',
      failed: false,
      debitAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      receiveAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
      sentAmount: { value: '250', assetCode: 'USD', assetScale: 2 },
    })
    expect((await pay('$w.example/bob', '2.50', deps)).grantSpent).toBeNull()
  })

  it('rejects bad amount before contacting the receiver', async () => {
    await expect(pay('$w.example/bob', '1e3', deps)).rejects.toThrow(UserError)
    expect(calls.receiverGet).toBe(0)
    expect(logs.map((l) => l.event)).toEqual(['pay.started', 'pay.failed'])
  })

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

  it('no grant', async () => {
    grant = undefined
    await expect(pay('$w.example/bob', '1', deps)).rejects.toThrow(/op-mcp grant/)
  })

  it('grant for a different wallet', async () => {
    grant = { ...baseGrant, walletAddress: 'https://other.example/x' }
    await expect(pay('$w.example/bob', '1', deps)).rejects.toThrow(/other.example\/x, not/)
  })

  it('unknown receiver', async () => {
    client.walletAddress.get.mockImplementation(async ({ url }: any) => {
      if (url === SENDER) return { id: SENDER, assetCode: 'USD', assetScale: 2 }
      throw clientError(404)
    })
    await expect(pay('$w.example/bob', '1', deps)).rejects.toThrow(/Couldn't find a wallet at https:\/\/w.example\/bob/)
  })

  it('maps quote failure to UserError without leaking', async () => {
    client.quote.create.mockRejectedValueOnce(clientError(500))
    const p = pay('$w.example/bob', '1', deps)
    await expect(p).rejects.toThrow(/Couldn't get a quote: desc/)
    expect(outgoingCreate).not.toHaveBeenCalled()
    await noSecrets(p)
  })

  it('maps incoming payment failure to UserError', async () => {
    client.incomingPayment.create.mockRejectedValueOnce(clientError(500))
    await expect(pay('$w.example/bob', '1', deps)).rejects.toThrow(/Couldn't create an incoming payment at https:\/\/w.example\/bob: desc/)
  })

  it('rotates before paying when token expires within 30s', async () => {
    grant = { ...baseGrant, expiresAt: new Date(NOW.getTime() + 10_000).toISOString() }
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(rotate).toHaveBeenCalledTimes(1)
    expect(rotate).toHaveBeenCalledWith({ url: baseGrant.manageUrl, accessToken: 'SECRET-AT' })
    expect(saveRotated).toHaveBeenCalledWith(baseGrant.manageUrl, {
      accessToken: 'ROTATED-AT',
      manageUrl: 'https://auth.example/token/2',
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
    })
    expect(outgoingCreate.mock.calls[0][0].accessToken).toBe('ROTATED-AT')
    expect(logs.some((l) => l.event === 'token.rotated')).toBe(true)
    await noSecrets(Promise.resolve(r))
  })

  it('uses on-disk grant when rotation finds the grant was replaced', async () => {
    grant = { ...baseGrant, expiresAt: new Date(NOW.getTime() + 10_000).toISOString() }
    saveRotated.mockResolvedValueOnce({ ...baseGrant, accessToken: 'fresh', manageUrl: 'https://auth.example/token/other' })
    await pay('$w.example/bob', '2.50', deps)
    expect(outgoingCreate.mock.calls[0][0].accessToken).toBe('fresh')
  })

  it('rotation failure maps to expired/revoked', async () => {
    grant = { ...baseGrant, expiresAt: new Date(NOW.getTime() - 10_000).toISOString() }
    rotate.mockRejectedValueOnce(clientError(401))
    const p = pay('$w.example/bob', '2.50', deps)
    await expect(p).rejects.toThrow(/expired or revoked/)
    expect(outgoingCreate).not.toHaveBeenCalled()
    await noSecrets(p)
  })

  it('401 then success rotates once and retries once', async () => {
    outgoingCreate.mockRejectedValueOnce(clientError(401))
    const r = await pay('$w.example/bob', '2.50', deps)
    expect(rotate).toHaveBeenCalledTimes(1)
    expect(outgoingCreate).toHaveBeenCalledTimes(2)
    expect(outgoingCreate.mock.calls[1][0].accessToken).toBe('ROTATED-AT')
    await noSecrets(Promise.resolve(r))
  })

  it('401 twice', async () => {
    outgoingCreate.mockRejectedValue(clientError(401))
    const p = pay('$w.example/bob', '2.50', deps)
    await expect(p).rejects.toThrow(/expired or revoked/)
    expect(outgoingCreate).toHaveBeenCalledTimes(2)
    await noSecrets(p)
  })

  it('401 then 403 on retry maps via step 8', async () => {
    outgoingCreate.mockRejectedValueOnce(clientError(401)).mockRejectedValueOnce(clientError(403))
    await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/more than what's left on the grant/)
    expect(outgoingCreate).toHaveBeenCalledTimes(2)
  })

  it('403', async () => {
    outgoingCreate.mockRejectedValue(clientError(403))
    const p = pay('$w.example/bob', '2.50', deps)
    await expect(p).rejects.toThrow(/more than what's left on the grant/)
    await expect(p).rejects.toThrow(/time period has ended/)
    expect(outgoingCreate).toHaveBeenCalledTimes(1)
    await noSecrets(p)
  })

  it('pay.failed carries status and code from the cause', async () => {
    outgoingCreate.mockRejectedValue(clientError(403))
    await pay('$w.example/bob', '2.50', deps).catch(() => {})
    expect(logs.at(-1)).toMatchObject({ event: 'pay.failed', status: 403, code: 'c' })
    expect(JSON.stringify(logs)).not.toContain('boom')
  })

  it('quote failure logs status', async () => {
    client.quote.create.mockRejectedValueOnce(clientError(500))
    await pay('$w.example/bob', '1', deps).catch(() => {})
    expect(logs.at(-1)).toMatchObject({ event: 'pay.failed', status: 500 })
  })

  it('5xx on outgoing create is state unknown, no retry', async () => {
    outgoingCreate.mockRejectedValue(clientError(502))
    await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow(/state is unknown/)
    expect(outgoingCreate).toHaveBeenCalledTimes(1)
  })

  it('other status', async () => {
    outgoingCreate.mockRejectedValue(clientError(400))
    await expect(pay('$w.example/bob', '2.50', deps)).rejects.toThrow('Payment failed: desc')
    expect(outgoingCreate).toHaveBeenCalledTimes(1)
  })

  it('network error', async () => {
    outgoingCreate.mockRejectedValue(new Error('ECONNRESET SECRET-AT'))
    const p = pay('$w.example/bob', '2.50', deps)
    await expect(p).rejects.toThrow(/state is unknown/)
    expect(outgoingCreate).toHaveBeenCalledTimes(1)
    await noSecrets(p)
    expect(logs.at(-1).event).toBe('pay.failed')
  })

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
})
