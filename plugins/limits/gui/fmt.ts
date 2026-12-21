// Manual formatting: the desktop plugin runtime ignores locale formatting options, so nothing here uses them.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

const pad = (n: number) => String(n).padStart(2, "0")
const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")

/** Thousands-grouped integer, e.g. 1234567 -> "1,234,567". */
export function int(value: number): string {
  if (!Number.isFinite(value)) return "—"
  const rounded = Math.round(value)
  return `${rounded < 0 ? "-" : ""}${group(String(Math.abs(rounded)))}`
}

/** Dollars with exactly two decimals and thousands separators. "<$0.01" for nonzero amounts that round to nothing. */
export function money(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "—"
  const abs = Math.abs(value)
  if (abs > 0 && abs < 0.01) return value > 0 ? "<$0.01" : "-<$0.01"
  const [whole, cents] = abs.toFixed(2).split(".")
  const negative = value < 0 && abs.toFixed(2) !== "0.00"
  return `${negative ? "-" : ""}$${group(whole)}.${cents}`
}

export const monthShort = (d: Date) => MONTHS[d.getMonth()]
export const weekdayShort = (d: Date) => WEEKDAYS[d.getDay()]
/** "Dec 18" */
export const dateShort = (d: Date) => `${monthShort(d)} ${d.getDate()}`
/** "Dec 18, 2026" */
export const dateLong = (d: Date) => `${dateShort(d)}, ${d.getFullYear()}`
/** 24h "15:04" */
export const time = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
/** "Dec 18, 2026 15:04" */
export const dateTime = (d: Date) => `${dateLong(d)} ${time(d)}`
