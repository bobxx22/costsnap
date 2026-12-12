import type { ReceiptFields } from '../design/contract'

/** What the server would refuse, said about the field itself. */
export function fieldProblem(f: ReceiptFields): string | null {
  if (!(f.amount > 0)) return 'Type the total paid on the receipt.'
  if (!/^[A-Za-z]{3}$/.test(f.currency.trim())) return 'The currency is a three-letter code, like UAH, EUR or USD.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || Number.isNaN(Date.parse(`${f.date}T12:00:00Z`))) {
    return 'The date is written as YYYY-MM-DD, for example 2026-12-10.'
  }
  const time = f.time?.trim()
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    return 'The time is written as HH:MM in 24 hours, for example 21:14.'
  try {
    new Intl.DateTimeFormat('en', { timeZone: f.timeZone })
  } catch {
    return 'The time zone is not known. Use one like Europe/Kyiv.'
  }
  return null
}
