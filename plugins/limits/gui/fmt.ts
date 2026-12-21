// Manual formatting: the desktop plugin runtime ignores locale formatting options, so nothing here uses them.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

const pad = (n: number) => String(n).padStart(2, "0")

export const monthShort = (d: Date) => MONTHS[d.getMonth()]
/** "Dec 18" */
export const dateShort = (d: Date) => `${monthShort(d)} ${d.getDate()}`
/** "Dec 18, 2026" */
export const dateLong = (d: Date) => `${dateShort(d)}, ${d.getFullYear()}`
/** 24h "15:04" */
export const time = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
/** "Dec 18, 2026 15:04" */
export const dateTime = (d: Date) => `${dateLong(d)} ${time(d)}`
