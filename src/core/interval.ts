/** ISO 8601 duration such as P1W, P1D, PT12H, P1M or P1DT12H. */
export const DURATION_RE =
  /^P(?=\d|T\d)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/

/**
 * Adds an ISO 8601 duration in UTC. Years and months go first and clamp the day to the
 * target month's last day (Jan 31 + P1M = Feb 28), like luxon, which Rafiki uses.
 */
export function addDuration(date: Date, duration: string): Date {
  const m = DURATION_RE.exec(duration)
  if (!m) throw new Error(`Invalid ISO 8601 duration "${duration}"`)
  const [years = 0, months = 0, weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = m
    .slice(1)
    .map((v) => Number(v ?? 0))
  const out = new Date(date.getTime())
  const totalMonths = out.getUTCMonth() + years * 12 + months
  const year = out.getUTCFullYear() + Math.floor(totalMonths / 12)
  const month = totalMonths % 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  out.setUTCFullYear(year, month, Math.min(out.getUTCDate(), lastDay))
  out.setUTCDate(out.getUTCDate() + weeks * 7 + days)
  return new Date(out.getTime() + ((hours * 60 + minutes) * 60 + seconds) * 1000)
}

/**
 * Counts whole intervals that fit in period, stepping each interval from the previous
 * end (as Rafiki does). end is where the last whole interval ends, or start if none fit.
 */
export function countIntervals(start: Date, interval: string, period: string): { count: number; end: Date } {
  const limit = addDuration(start, period).getTime()
  let count = 0
  let end = start
  for (;;) {
    const next = addDuration(end, interval)
    // A zero-length interval (P0D) would never reach the limit.
    if (next.getTime() > limit || next.getTime() === end.getTime()) return { count, end }
    count++
    end = next
  }
}

const BOUNDED_RE = /^R(\d+)\/([^/]+)\/([^/]+)$/

/**
 * End of a bounded repeating interval `R<n>/<start>/<duration>` (n+1 intervals, per Rafiki).
 * undefined for null, unbounded (`R/...`, `R-1/...`) or unparseable input. Never throws.
 */
export function intervalEnd(interval: string | null): Date | undefined {
  const m = interval === null ? null : BOUNDED_RE.exec(interval)
  if (!m) return undefined
  const [, reps, rawStart, duration] = m as unknown as [string, string, string, string]
  const start = new Date(rawStart)
  if (Number.isNaN(start.getTime()) || !DURATION_RE.test(duration)) return undefined
  let end = start
  for (let i = 0; i <= Number(reps); i++) end = addDuration(end, duration)
  return end
}
