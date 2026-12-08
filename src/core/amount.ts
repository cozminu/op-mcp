import { UserError } from './errors.js'

const AMOUNT_RE = /^(\d+)?(\.\d+)?$/

/** Convert a decimal amount string to a minor-unit integer string. String/BigInt math only. */
export function toMinorUnits(amount: string, scale: number): string {
  const s = amount.trim()
  const m = AMOUNT_RE.exec(s)
  if (!m || !/\d/.test(s)) {
    throw new UserError(`Invalid amount "${amount}". Use a plain decimal number like 2.50.`)
  }
  const whole = m[1] ?? '0'
  const frac = m[2] ? m[2].slice(1) : ''
  if (frac.length > scale) {
    throw new UserError(`Amount "${s}" has too many decimals; at most ${scale} decimal places are allowed.`)
  }
  const minor = BigInt(whole + frac.padEnd(scale, '0'))
  if (minor <= 0n) {
    throw new UserError('Amount must be greater than zero.')
  }
  return minor.toString()
}

/** Convert a minor-unit integer string to a decimal string with `scale` decimals. */
export function fromMinorUnits(value: string, scale: number): string {
  if (!/^\d+$/.test(value)) {
    throw new UserError(`Invalid minor-unit value "${value}".`)
  }
  if (scale === 0) return BigInt(value).toString()
  const digits = BigInt(value).toString().padStart(scale + 1, '0')
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}
