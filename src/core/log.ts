import { pino, destination, type Logger } from 'pino'
import { paths } from './paths.js'

const REDACT_PATHS = [
  'accessToken',
  '*.accessToken',
  'continueToken',
  '*.continueToken',
  'access_token',
  '*.access_token',
  'headers.authorization',
  '*.headers.authorization',
  'interactRef',
  '*.interactRef',
  'nonce',
  '*.nonce',
  'privateKey',
  '*.privateKey',
]

export function createLogger(dest: string = paths().logFile): Logger {
  return pino(
    { redact: { paths: REDACT_PATHS, censor: '[redacted]' } },
    destination({ dest, mkdir: true, sync: true }),
  )
}
