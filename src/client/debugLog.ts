/**
 * Staging-only debug log that the customer can send into the chat.
 *
 * The page keeps the last MAX_PAGE entries in memory; the service worker keeps its own
 * trail in IndexedDB (`qiscus-handoff-log`), because a push usually arrives while no page
 * is open. `dumpLog()` merges both into one plain-text block.
 *
 * Active ONLY on a staging origin (`isStagingHost`). Anywhere else nothing is recorded and
 * `window.__handoffLog.enabled` is false, so the composer button never renders.
 * Entries never hold a token, an e-mail or message content (callers already guarantee it;
 * `scrub` is a second line of defence).
 *
 * The SW copy of the constants MUST match public/sw.js (asserted in sw.test.ts).
 */

export const LOG_DB = "qiscus-handoff-log"
export const LOG_STORE = "log"
export const SW_LOG_MAX = 100
const MAX_PAGE = 150
const MAX_DUMP_CHARS = 3500

/**
 * Staging hosts only: the hosted widget, the qismo-api lanes (also serving the /w copy) and the one Handlify
 * test app. Not every *.handlify.qiscus.io: Handlify is a general deploy platform and prod channels can point there.
 */
const STAGING_HOSTS: readonly RegExp[] = [
  /^live-widget-staging\.qiscus\.com$/,
  /^qismo-stag\d*\.qiscus\.io$/,
  /^live-widget-web-push\.handlify\.qiscus\.io$/,
]

export function isStagingHost(hostname: string): boolean {
  return STAGING_HOSTS.some((re) => re.test(hostname))
}

export interface LogEntry {
  t: number
  src: "page" | "sw"
  msg: string
}

/** Token-like runs and e-mail shapes are cut out, and the line is bounded. */
export function scrub(s: string): string {
  return s
    .slice(0, 2000) // bound the input first: the e-mail regex is quadratic on long "@" runs
    .replace(/[A-Za-z0-9_:.\-]{40,}/g, "…")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400)
}

function format(args: unknown[]): string {
  return scrub(
    args
      .map((a) => {
        if (typeof a === "string") return a
        try {
          return JSON.stringify(a)
        } catch {
          return String(a)
        }
      })
      .join(" "),
  )
}

const page: LogEntry[] = []

export function record(args: unknown[], hostname = typeof location === "undefined" ? "" : location.hostname): void {
  if (!isStagingHost(hostname)) return
  page.push({ t: Date.now(), src: "page", msg: format(args) })
  if (page.length > MAX_PAGE) page.splice(0, page.length - MAX_PAGE)
}

export function readSwLog(idb: IDBFactory): Promise<LogEntry[]> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest
    try {
      req = idb.open(LOG_DB, 1)
    } catch {
      return resolve([])
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(LOG_STORE)) req.result.createObjectStore(LOG_STORE, { autoIncrement: true })
    }
    req.onerror = () => resolve([])
    req.onsuccess = () => {
      const db = req.result
      try {
        const get = db.transaction(LOG_STORE, "readonly").objectStore(LOG_STORE).getAll()
        get.onsuccess = () => {
          db.close()
          resolve(Array.isArray(get.result) ? (get.result as LogEntry[]) : [])
        }
        get.onerror = () => {
          db.close()
          resolve([])
        }
      } catch {
        db.close()
        resolve([])
      }
    }
  })
}

function clock(t: number): string {
  const d = new Date(t)
  const p = (n: number, w = 2) => String(n).padStart(w, "0")
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

/** One plain-text block, newest last, cut from the front when too long. */
export function formatDump(entries: LogEntry[], header: string): string {
  const lines = [...entries].sort((a, b) => a.t - b.t).map((e) => `${clock(e.t)} ${e.src} ${e.msg}`)
  let body = lines.join("\n")
  if (header.length + body.length + 1 > MAX_DUMP_CHARS) {
    body = "…\n" + body.slice(body.length - (MAX_DUMP_CHARS - header.length - 3))
  }
  return `${header}\n${body}`
}

export async function dumpLog(idb: IDBFactory, hostname = location.hostname): Promise<string> {
  const sw = await readSwLog(idb)
  const header = `[handoff-debug] host=${hostname} ua=${scrub(navigator.userAgent).slice(0, 120)} permission=${
    "Notification" in window ? Notification.permission : "n/a"
  }`
  return formatDump([...page, ...sw], header)
}

declare global {
  interface Window {
    __handoffLog?: { enabled: boolean; dump(): Promise<string> }
  }
}

/** Expose the dump to the same-origin room iframe, on staging only. */
export function installLogHook(): void {
  if (typeof location === "undefined" || typeof window === "undefined" || !isStagingHost(location.hostname)) return
  window.__handoffLog = { enabled: true, dump: () => dumpLog(indexedDB) }
}
