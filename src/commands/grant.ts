import type { Logger } from 'pino'
import { isFinalizedGrantWithAccessToken, isPendingGrant } from '@interledger/open-payments'
import { fromMinorUnits, toMinorUnits } from '../core/amount.js'
import type { Config } from '../core/config.js'
import { interactHash, type ConsentServer } from '../core/consent.js'
import { UserError } from '../core/errors.js'
import { expiresAtFrom, loadGrant, saveGrant, type StoredGrant } from '../core/grant-store.js'
import type { OpClient } from '../core/op-client.js'

export interface GrantDeps {
  client: OpClient
  config: Config
  logger: Logger
  startConsentServer: () => Promise<ConsentServer>
  openBrowser: (url: string) => void
  print: (s: string) => void
  now: () => Date
  randomNonce: () => string
}

const DURATION_RE = /^P(?=\d|T\d)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+S)?)?$/

export function buildInterval(duration: string, now: Date): string {
  if (!DURATION_RE.test(duration)) {
    throw new UserError(`Invalid interval "${duration}". Use an ISO 8601 duration like P1W, P1D, PT12H or P1M.`)
  }
  return `R/${now.toISOString()}/${duration}`
}

export async function runGrant(
  opts: { limit: string; interval?: string; timeoutMs: number },
  deps: GrantDeps,
): Promise<StoredGrant> {
  const { client, config, logger } = deps
  const wallet = await client.walletAddress.get({ url: config.walletAddress })
  const authServer = wallet.authServer
  const { assetCode, assetScale } = wallet

  const limit = toMinorUnits(opts.limit, assetScale)
  const interval = opts.interval ? buildInterval(opts.interval, deps.now()) : undefined

  const server = await deps.startConsentServer()
  try {
    const nonce = deps.randomNonce()
    const result = await client.grant.request(
      { url: authServer },
      {
        access_token: {
          access: [
            {
              type: 'outgoing-payment',
              actions: ['create', 'read', 'list'],
              identifier: wallet.id,
              limits: {
                debitAmount: { value: limit, assetCode, assetScale },
                ...(interval && { interval }),
              },
            },
          ],
        },
        interact: {
          start: ['redirect'],
          finish: { method: 'redirect', uri: server.redirectUri, nonce },
        },
      },
    )
    if (!isPendingGrant(result)) {
      throw new UserError(
        "Wallet returned a grant without asking for consent, which isn't expected for outgoing payments.",
      )
    }
    const pending = result
    deps.print(`Approve the grant in your browser:\n${pending.interact.redirect}`)
    deps.print('Waiting for approval...')
    deps.openBrowser(pending.interact.redirect)
    logger.info({ event: 'grant.requested', limit, assetCode, assetScale, interval })

    let interactRef: string
    try {
      ;({ interactRef } = await server.waitForCallback({
        timeoutMs: opts.timeoutMs,
        verify: (ref, hash) =>
          hash === interactHash(nonce, pending.interact.finish, ref, authServer),
      }))
    } catch (e) {
      logger.info({ event: 'grant.rejected', reason: e instanceof Error ? e.message : 'unknown' })
      throw e
    }

    const finalized = await client.grant.continue(
      { url: pending.continue.uri, accessToken: pending.continue.access_token.value },
      { interact_ref: interactRef },
    )
    if (!isFinalizedGrantWithAccessToken(finalized)) {
      throw new UserError('Wallet did not return an access token after approval.')
    }
    const token = finalized.access_token
    const now = deps.now()
    const grant: StoredGrant = {
      walletAddress: wallet.id,
      accessToken: token.value,
      manageUrl: token.manage,
      expiresAt: expiresAtFrom(token.expires_in, now),
      continueUri: finalized.continue.uri,
      continueToken: finalized.continue.access_token.value,
      limit: grantedLimit(finalized, { value: limit, assetCode, assetScale }),
      interval: interval ?? null,
      createdAt: now.toISOString(),
    }
    const old = await loadGrant()
    await saveGrant(grant)
    logger.info({
      event: 'grant.approved',
      walletAddress: grant.walletAddress,
      limit: grant.limit,
      interval: grant.interval,
      expiresAt: grant.expiresAt,
    })

    if (old) {
      try {
        await client.grant.cancel({ url: old.continueUri, accessToken: old.continueToken })
        logger.info({ event: 'grant.cancelled' })
      } catch (e) {
        logger.warn({ event: 'grant.cancel_failed', err: e }, 'could not cancel previous grant')
      }
    }
    deps.print(formatGrantSummary(grant, now))
    return grant
  } finally {
    await server.close()
  }
}

export function formatGrantSummary(g: StoredGrant | undefined, now: Date): string {
  if (!g) return 'No grant saved. Run `op-mcp grant --limit <amount>`.'
  const expired = g.expiresAt !== null && new Date(g.expiresAt).getTime() <= now.getTime()
  const expiry = g.expiresAt === null ? 'no expiry' : `${g.expiresAt}${expired ? ' (expired)' : ''}`
  return [
    `Wallet:   ${g.walletAddress}`,
    `Limit:    ${fromMinorUnits(g.limit.value, g.limit.assetScale)} ${g.limit.assetCode}`,
    `Interval: ${g.interval ?? 'none'}`,
    `Expires:  ${expiry}`,
  ].join('\n')
}

type Limit = StoredGrant['limit']

function grantedLimit(finalized: unknown, requested: Limit): Limit {
  const access = (finalized as { access_token?: { access?: Array<{ limits?: { debitAmount?: Partial<Limit> } }> } })
    .access_token?.access
  const d = access?.[0]?.limits?.debitAmount
  if (d && typeof d.value === 'string' && typeof d.assetCode === 'string' && typeof d.assetScale === 'number') {
    return { value: d.value, assetCode: d.assetCode, assetScale: d.assetScale }
  }
  return requested
}
