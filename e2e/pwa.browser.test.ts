/**
 * SYNTHETIC headless end-to-end test of the PWA + push opt-in on the hosted
 * handoff page, in a real Chrome (system install, via playwright-core).
 *
 * REAL in this test: the Hono Worker (src/worker.ts) + public/ assets served
 * as Cloudflare's asset layer would, widget.html, the real QismoFull bundle
 * (qismo-full-v5.js), live-handover-room.html, the built push bundles,
 * sw.js (registered, receiving pushes via CDP ServiceWorker.deliverPushMessage),
 * IndexedDB, localStorage, Notification permission, getNotifications().
 *
 * FAKE (clearly synthetic; see README "Testing limits"):
 *   - qismo.qiscus.com exchange and api3.qiscus.com SDK REST: in-test fakes
 *     that enforce single-use identity tokens, SDK-token auth and room
 *     membership, and record device-token registrations;
 *   - /js/qiscus-sdk.3.2.12.js inside the room: a tiny stub exposing the same
 *     calls the room page makes (the real SDK needs a live Qiscus app + MQTT);
 *   - FCM token minting: window.__HANDOFF_PUSH_TEST__ seam (localhost only),
 *     because headless Chrome cannot obtain a real FCM/push-service token;
 *   - push delivery: CDP injects the push event; no Flash / FCM involved.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { type Browser, type BrowserContext, type CDPSession, type Page, type Route, chromium } from "playwright-core"
import app from "../src/worker"

const CHROME =
  process.env.CHROME_PATH ||
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) =>
    existsSync(p),
  )

const PUBLIC = new URL("../public/", import.meta.url)

// ------------------------------------------------------------ synthetic env

async function syntheticVapid(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair
  return Buffer.from(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))).toString("base64url")
}

const env: Record<string, unknown> = {}
async function configurePush(on: boolean, extra: Record<string, string> = {}) {
  for (const k of Object.keys(env)) if (k !== "ASSETS") delete env[k]
  if (on)
    Object.assign(env, extra, {
      FIREBASE_API_KEY: "AIza" + "S".repeat(35),
      FIREBASE_PROJECT_ID: "synthetic-project",
      FIREBASE_MESSAGING_SENDER_ID: "123456789012",
      FIREBASE_APP_ID: "1:123456789012:web:abcdef0123456789",
      FIREBASE_VAPID_KEY: await syntheticVapid(),
    })
}

// Cloudflare assets first (htmlHandling "none"), then the Worker.
const assets = {
  async fetch(req: Request) {
    const path = decodeURIComponent(new URL(req.url).pathname)
    const file = Bun.file(new URL("." + path, PUBLIC))
    if (path.endsWith("/") || !(await file.exists())) return new Response("Not found", { status: 404 })
    return new Response(file)
  },
} as unknown as Fetcher

let server: ReturnType<typeof Bun.serve>
let ORIGIN = ""

// ------------------------------------------------------- synthetic upstream

const USERS: Record<string, { email: string; token: string; room: string }> = {
  "synthetic-invite-A": { email: "customer-a@example.invalid", token: "synthetic-sdk-A", room: "500" },
  "synthetic-invite-B": { email: "customer-b@example.invalid", token: "synthetic-sdk-B", room: "600" },
}
const upstream = {
  usedIdentityTokens: new Set<string>(),
  verifyCalls: 0,
  deviceCalls: [] as { path: string; app: string; user: string; sdkToken: string; body: Record<string, unknown> }[],
  reset() {
    this.usedIdentityTokens.clear()
    this.verifyCalls = 0
    this.deviceCalls = []
  },
}

function cors(route: Route, status: number, body: unknown) {
  const origin = route.request().headers()["origin"] || "*"
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    },
    body: JSON.stringify(body),
  })
}

async function fakeQismo(route: Route) {
  const req = route.request()
  if (req.method() === "OPTIONS") return cors(route, 204, {})
  const url = new URL(req.url())
  if (url.pathname === "/api/v2/live_handover/exchange") {
    const invite = String((req.postDataJSON() as { token?: string })?.token || "")
    const u = USERS[invite]
    if (!u) return cors(route, 401, { code: "invalid_token", error: "synthetic invalid" })
    return cors(route, 200, {
      data: {
        app_code: "synthapp",
        room_id: Number(u.room),
        identity_token: `synthetic-idt-${invite}-${Date.now()}`,
        name: "Synthetic Customer",
        avatar: "",
        resumed: false,
        history_seeded: false,
      },
    })
  }
  return cors(route, 200, {})
}

function userBySdkToken(token: string | undefined) {
  return Object.values(USERS).find((u) => u.token === token)
}

async function fakeSdkApi(route: Route) {
  const req = route.request()
  if (req.method() === "OPTIONS") return cors(route, 204, {})
  const url = new URL(req.url())
  const h = req.headers()
  if (url.pathname === "/api/v2/sdk/auth/verify_identity_token") {
    upstream.verifyCalls++
    const idt = String((req.postDataJSON() as { identity_token?: string })?.identity_token || "")
    if (upstream.usedIdentityTokens.has(idt)) return cors(route, 401, { error: "identity token already used (synthetic)" })
    upstream.usedIdentityTokens.add(idt)
    const invite = Object.keys(USERS).find((k) => idt.startsWith(`synthetic-idt-${k}-`))
    if (!invite) return cors(route, 401, { error: "invalid" })
    const u = USERS[invite]!
    return cors(route, 200, { results: { user: { email: u.email, token: u.token, refresh_token: "synthetic-refresh", username: "Synthetic" } } })
  }
  const caller = userBySdkToken(h["qiscus-sdk-token"])
  if (!caller || h["qiscus-sdk-user-id"] !== caller.email || h["qiscus-sdk-app-id"] !== "synthapp") {
    return cors(route, 401, { error: "unauthorized (synthetic)" })
  }
  if (url.pathname === "/api/v2/sdk/get_room_by_id") {
    return url.searchParams.get("id") === caller.room ? cors(route, 200, { results: { room: { id: caller.room } } }) : cors(route, 403, {})
  }
  if (url.pathname === "/api/v2/sdk/set_user_device_token" || url.pathname === "/api/v2/sdk/remove_user_device_token") {
    upstream.deviceCalls.push({
      path: url.pathname.split("/").pop()!,
      app: h["qiscus-sdk-app-id"]!,
      user: h["qiscus-sdk-user-id"]!,
      sdkToken: h["qiscus-sdk-token"]!,
      body: req.postDataJSON() as Record<string, unknown>,
    })
    return cors(route, 200, { results: { changed: true } })
  }
  return cors(route, 404, {})
}

// Stub of the calls live-handover-room.html makes on QiscusSDK (SYNTHETIC).
const SDK_STUB = `(function(){
  var BASE='https://api3.qiscus.com';
  var core={selected:{id:0},
    init:function(c){core.cfg=c;core.AppId=c.AppId;BASE=c.baseURL||BASE;},
    verifyIdentityToken:function(t){return fetch(BASE+'/api/v2/sdk/auth/verify_identity_token',{method:'POST',headers:{'Content-Type':'application/json','QISCUS-SDK-APP-ID':core.AppId},body:JSON.stringify({identity_token:t})}).then(function(r){if(!r.ok)throw r.status;return r.json();}).then(function(j){return j.results;});},
    setUserWithIdentityToken:function(e){core.userData=e.user;setTimeout(function(){core.cfg.options.loginSuccessCallback(e);},0);},
    chatGroup:function(id){return fetch(BASE+'/api/v2/sdk/get_room_by_id?id='+encodeURIComponent(id),{headers:{'QISCUS-SDK-APP-ID':core.AppId,'QISCUS-SDK-USER-ID':core.userData.email,'QISCUS-SDK-TOKEN':core.userData.token}}).then(function(r){if(!r.ok)throw r.status;core.selected={id:id};return r.json();});},
    sendComment:function(){window.__sentComments=(window.__sentComments||0)+1;}};
  window.QiscusSDK={core:core,render:function(){document.body.setAttribute('data-synthetic-sdk','rendered');
    if(window.__SYNTH_ROOM_LIST__){var c=document.createElement('div');c.className='qcw-comments';c.style.cssText='height:600px;overflow:auto';
      c.innerHTML='<div class="inner"><ul><li class="qcw-comment">synthetic agent message</li></ul></div>';document.body.appendChild(c);}
    if(window.__SYNTH_SYSTEM_EVENT__){var s=document.createElement('div');s.id='synthetic-thread';
      s.innerHTML='<div class="qcw-comment-container qcw-comment--system_event" id="se1"><div class="qcw-comment-date"><div>Today</div></div><div class="qcw-comment--system-event"><div>Agent A joined this conversation</div></div><div><!----></div></div>'
        +'<div class="qcw-comment-container qcw-comment--text" id="c2"><div class="qcw-comment"><div class="qcw-comment__message">synthetic agent reply</div></div></div>';
      document.body.appendChild(s);}}};
  window.QiscusUI={setCustomColors:function(){}};
})();`

// A remote (cross-origin) room that never hands anything to the page.
const REMOTE_ROOM = "<!doctype html><title>remote room (synthetic)</title><body>remote</body>"

// --------------------------------------------------------------- browser

let browser: Browser

const FCM_SEAM = `window.__HANDOFF_PUSH_TEST__ = { fcm: { getToken: async () => {
  window.__fcmMints = (window.__fcmMints || 0) + 1;
  const reg = await navigator.serviceWorker.ready;
  return 'synthetic-fcm-' + (reg.active ? 'sw' : 'nosw') + '-' + 'A'.repeat(120);
} } };`

async function newContext(opts: { grant?: boolean; userAgent?: string; deny?: boolean; roomList?: boolean; systemEvent?: boolean } = {}): Promise<BrowserContext> {
  const ctx = await browser.newContext({ userAgent: opts.userAgent })
  if (opts.grant) await ctx.grantPermissions(["notifications"], { origin: ORIGIN })
  await ctx.addInitScript(FCM_SEAM)
  // the SDK stub renders a message list like the real room (.qcw-comments .inner)
  if (opts.roomList) await ctx.addInitScript("window.__SYNTH_ROOM_LIST__ = true")
  // the SDK stub also renders a system-event line in the real SDK markup
  if (opts.systemEvent) await ctx.addInitScript("window.__SYNTH_SYSTEM_EVENT__ = true")
  if (opts.deny)
    await ctx.addInitScript(`(() => {
      Object.defineProperty(Notification, 'permission', { get: () => 'denied' });
      Notification.requestPermission = async () => 'denied';
    })();`)
  await ctx.route("https://qismo.qiscus.com/**", fakeQismo)
  await ctx.route("https://api3.qiscus.com/**", fakeSdkApi)
  await ctx.route("https://omnichannel.qiscus.com/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: REMOTE_ROOM }))
  await ctx.route(`${ORIGIN}/js/qiscus-sdk.3.2.12.js`, (r) => r.fulfill({ status: 200, contentType: "application/javascript", body: SDK_STUB }))
  return ctx
}

// Serve this Worker under an https host that is not localhost, the way it is
// deployed (some behaviour, e.g. the Safari hand-off link, is https-only).
const HOST = "https://handoff.example"
async function onHttpsHost(opts: Parameters<typeof newContext>[0] = {}): Promise<BrowserContext> {
  const ctx = await newContext(opts)
  await ctx.route(`${HOST}/**`, async (r) => {
    if (new URL(r.request().url()).pathname === "/js/qiscus-sdk.3.2.12.js")
      return r.fulfill({ status: 200, contentType: "application/javascript", body: SDK_STUB })
    const res = await r.fetch({ url: r.request().url().replace(HOST, ORIGIN) })
    await r.fulfill({ response: res })
  })
  return ctx
}
const hostInvite = (token: string) => `${HOST}/widget.html?iframeUrl=${encodeURIComponent(HOST)}#t=${token}`

const pushState = (page: Page) => page.evaluate(() => document.documentElement.dataset.handoffPush || null)
async function waitPushState(page: Page, kind: string) {
  await page.waitForFunction((k) => document.documentElement.dataset.handoffPush === k, kind, { timeout: 15_000 })
}
const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key)
const SESSION_KEY = "qiscus-handoff:session:v1"
const REG_KEY = "qiscus-handoff:push-registration:v1"

async function swRegistrationId(cdp: CDPSession): Promise<string> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no SW registration seen")), 10_000)
    cdp.on("ServiceWorker.workerRegistrationUpdated", (e: { registrations: { registrationId: string; scopeURL: string; isDeleted: boolean }[] }) => {
      const r = e.registrations.find((x) => x.scopeURL === ORIGIN + "/" && !x.isDeleted)
      if (r) {
        clearTimeout(t)
        resolve(r.registrationId)
      }
    })
    void cdp.send("ServiceWorker.enable")
  })
}

function sdkPush(comment: Record<string, unknown>) {
  return JSON.stringify({
    from: "123456789012",
    data: { qiscus_sdk: "post_comment", qiscus_room_id: String(comment.room_id), payload: JSON.stringify(comment) },
  })
}

// ------------------------------------------------------------------ suite

const run = CHROME ? describe : describe.skip

run("PWA + push on the hosted handoff page (SYNTHETIC, headless Chrome)", () => {
  beforeAll(async () => {
    env.ASSETS = assets
    await configurePush(true)
    server = Bun.serve({ port: 0, hostname: "localhost", fetch: (req) => assets.fetch(req).then((r) => (r.status === 404 ? app.fetch(req, env) : r)) })
    ORIGIN = `http://localhost:${server.port}`
    browser = await chromium.launch({ executablePath: CHROME, headless: true })
    // A cold Chrome start alone can exceed bun's 5 s hook default.
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
    server?.stop(true)
  })

  const invite = (t: string, selfRoom = true) =>
    `${ORIGIN}/widget.html?iframeUrl=${encodeURIComponent(selfRoom ? ORIGIN : "https://omnichannel.qiscus.com")}#t=${t}`

  test("hosted staging page exchanges with the selected qismo lane and keeps the room on the widget host", async () => {
    for (const n of [1, 2, 4, 8]) {
      upstream.reset()
      const api = `https://qismo-stag${n}.qiscus.io`
      const ctx = await onHttpsHost()
      const exchanges: string[] = []
      await ctx.route(api + '/**', async (route) => {
        if (new URL(route.request().url()).pathname === '/api/v2/live_handover/exchange') exchanges.push(api)
        await fakeQismo(route)
      })
      try {
        const page = await ctx.newPage()
        const query = new URLSearchParams({ baseUrl: api, iframeUrl: HOST })
        await page.goto(`${HOST}/widget.html?${query}#t=synthetic-invite-A`)
        await page.locator('#qcw-iframe').waitFor()
        expect(exchanges).toEqual([api])
        const src = new URL((await page.locator('#qcw-iframe').getAttribute('src'))!)
        expect(src.origin).toBe(HOST)
        expect(src.pathname).toBe('/iframes/v5/synthapp/live-handover-room')
      } finally {
        await ctx.unrouteAll({ behavior: 'ignoreErrors' })
        await ctx.close()
      }
    }
  }, 60_000)

  test("manifest + service worker are served and the page is installable-shaped", async () => {
    const res = await fetch(`${ORIGIN}/manifest.webmanifest`)
    expect(res.status).toBe(200)
    // Relative since the page can be served under a prefix; resolves against the manifest URL.
    const startUrl = ((await res.json()) as { start_url: string }).start_url
    expect(new URL(startUrl, res.url).href).toBe(`${ORIGIN}/widget.html?source=pwa`)
    expect((await fetch(`${ORIGIN}/sw.js`)).status).toBe(200)
    const cfg = (await (await fetch(`${ORIGIN}/push/config`)).json()) as { status: string }
    expect(cfg.status).toBe("configured")
  })

  test(
    "full flow: invite -> opt-in -> push -> resume -> switch customer -> conversation closed",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true })
      const page = await ctx.newPage()

      // 1. invite A, same-origin room: offer appears, nothing registered yet
      await page.goto(invite("synthetic-invite-A"))
      await waitPushState(page, "offer")
      expect(upstream.deviceCalls).toEqual([])
      // the link survives the exchange: a refresh or "open in browser" re-uses it
      expect(new URL(page.url()).hash).toBe("#t=synthetic-invite-A")
      const session = JSON.parse((await stored(page, SESSION_KEY))!)
      expect(session).toMatchObject({ appId: "synthapp", roomId: "500", user: { email: "customer-a@example.invalid" } })
      const storageDump = await page.evaluate(() => JSON.stringify({ ...localStorage }))
      expect(storageDump).not.toContain("synthetic-invite-A")
      expect(storageDump).not.toContain("synthetic-idt-")

      // 2. explicit opt-in
      await page.getByRole("button", { name: "Aktifkan notifikasi" }).click()
      await waitPushState(page, "enabled")
      expect(upstream.deviceCalls).toHaveLength(1)
      expect(upstream.deviceCalls[0]).toMatchObject({
        path: "set_user_device_token",
        app: "synthapp",
        user: "customer-a@example.invalid",
        sdkToken: "synthetic-sdk-A",
        body: { device_platform: "web", is_development: false },
      })
      expect(String(upstream.deviceCalls[0]!.body.device_token)).toStartWith("synthetic-fcm-sw-") // minted after the real SW was active

      // 3. pushes into the real service worker
      const viewer = await ctx.newPage()
      await viewer.goto(`${ORIGIN}/offline.html`)
      const cdp = await ctx.newCDPSession(viewer)
      const registrationId = await swRegistrationId(cdp)
      const sw = ctx.serviceWorkers().find((w) => w.url() === `${ORIGIN}/sw.js`)!
      const deliver = (c: Record<string, unknown>) =>
        cdp.send("ServiceWorker.deliverPushMessage", { origin: ORIGIN, registrationId, data: sdkPush(c) })
      const notifications = () =>
        viewer.evaluate(async () =>
          (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag })),
        )
      const settle = () => viewer.waitForTimeout(700)
      const chatClients = () =>
        sw.evaluate(async () =>
          (await (self as any).clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
            (c: { url: string }) => new URL(c.url).pathname === "/widget.html",
          ).length,
        )

      // 3a. chat page open and focused: the page shows the reply, no notification
      await page.bringToFront()
      await deliver({ id: 0, room_id: 500, type: "text", message: "seen live", email: "agent@example.invalid" })
      await settle()
      expect(await notifications()).toEqual([])

      // 3b. chat page closed (app in background)
      await page.close()
      for (let i = 0; i < 50 && (await chatClients()) > 0; i++) await viewer.waitForTimeout(100)
      expect(await chatClients()).toBe(0)
      await deliver({ id: 1, room_id: 500, type: "text", message: "secret", email: "agent@example.invalid" })
      await deliver({ id: 1, room_id: 500, type: "text", message: "secret", email: "agent@example.invalid" }) // duplicate credential
      await deliver({ id: 2, room_id: 77, type: "text", message: "wa room", email: "agent@example.invalid" }) // WhatsApp room
      await deliver({ id: 3, room_id: 500, type: "text", message: "me", email: "customer-a@example.invalid" }) // own
      await deliver({ id: 4, room_id: 500, type: "system_event", message: "x joined", email: "system@example.invalid" })
      await settle()
      const shown = await notifications()
      expect(shown).toEqual([
        { title: "Live Chat", body: "secret", tag: "handoff-500-1" },
      ])

      // 4. resume (notification click / relaunch target), no invite in URL
      const before = upstream.verifyCalls
      const resumed = await ctx.newPage()
      await resumed.goto(`${ORIGIN}/widget.html?source=notification`)
      await waitPushState(resumed, "enabled")
      const src = await resumed.evaluate(() => (document.getElementById("qcw-iframe") as HTMLIFrameElement).src)
      expect(src).toBe(`${ORIGIN}/iframes/v5/synthapp/live-handover-room?resume=1&app_id=synthapp`)
      expect(upstream.verifyCalls).toBe(before) // consumed identity token never replayed
      expect(upstream.deviceCalls).toHaveLength(1) // idempotent, no re-registration

      // 5. forged messages from the top page are ignored
      await resumed.evaluate(() => window.postMessage({ event_name: "qiscus:session-closed" }, "*"))
      await resumed.waitForTimeout(300)
      expect(await stored(resumed, SESSION_KEY)).not.toBeNull()

      // 6. a different customer's invite on the same device
      await resumed.goto(invite("synthetic-invite-B"))
      await resumed.waitForFunction(() => JSON.parse(localStorage.getItem("qiscus-handoff:session:v1") || "{}").roomId === "600")
      await waitPushState(resumed, "enabled")
      expect(upstream.deviceCalls.map((c) => [c.path, c.user, c.sdkToken])).toEqual([
        ["set_user_device_token", "customer-a@example.invalid", "synthetic-sdk-A"],
        ["remove_user_device_token", "customer-a@example.invalid", "synthetic-sdk-A"],
        ["set_user_device_token", "customer-b@example.invalid", "synthetic-sdk-B"],
      ])
      // SW now filters for B's room (chat page in the background)
      await viewer.bringToFront()
      await deliver({ id: 10, room_id: 500, type: "text", message: "old room", email: "agent@example.invalid" })
      await deliver({ id: 11, room_id: 600, type: "text", message: "new room", email: "agent@example.invalid" })
      await settle()
      expect((await notifications()).map((n) => n.tag)).toEqual(["handoff-500-1", "handoff-600-11"])

      // 7. conversation resolved inside the room
      const room = resumed.frame({ url: /live-handover-room/ })!
      await room.evaluate(() =>
        (window as any).QiscusSDK.core.cfg.options.newMessagesCallback([{ type: "system_event", message: "Agent marked this as resolved" }]),
      )
      await resumed.waitForFunction(() => localStorage.getItem("qiscus-handoff:session:v1") === null)
      await resumed.waitForFunction(() => localStorage.getItem("qiscus-handoff:push-registration:v1") === null)
      expect(upstream.deviceCalls.at(-1)).toMatchObject({ path: "remove_user_device_token", user: "customer-b@example.invalid" })

      // 8. after the session ended there is nothing to resume: no room iframe is
      // mounted and the page falls back to the pre-existing no-invite path.
      const after = await ctx.newPage()
      await after.goto(`${ORIGIN}/widget.html?source=pwa`)
      await after.waitForFunction(() => !!document.querySelector('script[src$="/js/qismo-full-v5.js"]'), null, { timeout: 15_000 })
      await after.waitForTimeout(500)
      expect(await after.$("#qcw-iframe")).toBeNull()
      expect(await after.evaluate(() => document.getElementById("handover-status")?.style.display)).not.toBe("none")
      await ctx.close()
    },
    90_000,
  )

  test(
    "resume after expiry is refused and the stale registration removed",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true })
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      await waitPushState(page, "offer")
      await page.getByRole("button", { name: "Aktifkan notifikasi" }).click()
      await waitPushState(page, "enabled")
      // age the stored session past its 48 h cap
      await page.evaluate(() => {
        const k = "qiscus-handoff:session:v1"
        const s = JSON.parse(localStorage.getItem(k)!)
        s.savedAt -= 49 * 3600e3
        s.expiresAt -= 49 * 3600e3
        localStorage.setItem(k, JSON.stringify(s))
      })
      await page.goto(`${ORIGIN}/widget.html?source=pwa`)
      await page.waitForFunction(() => localStorage.getItem("qiscus-handoff:push-registration:v1") === null)
      expect(upstream.deviceCalls.map((c) => c.path)).toEqual(["set_user_device_token", "remove_user_device_token"])
      expect(await stored(page, REG_KEY)).toBeNull()
      await ctx.close()
    },
    60_000,
  )

  test(
    "open in external browser: a fresh browser session re-exchanges the same link and enters the room (deployed host, not localhost)",
    async () => {
      upstream.reset()
      // The token must survive on a deployed (https, non-localhost) host too.
      const onHost = onHttpsHost
      const link = hostInvite("synthetic-invite-A")

      // in-app browser: first exchange; the link stays in the address bar
      const inApp = await onHost({ grant: true })
      const first = await inApp.newPage()
      await first.goto(link)
      await first.waitForFunction(() => !!localStorage.getItem("qiscus-handoff:session:v1"))
      expect(new URL(first.url()).hash).toBe("#t=synthetic-invite-A")
      const handedOver = first.url()
      await inApp.close()

      // external browser: no storage, only the URL it was handed
      const external = await onHost({ grant: true })
      const page = await external.newPage()
      await page.goto(handedOver)
      await page.waitForFunction(() => !!localStorage.getItem("qiscus-handoff:session:v1"))
      expect(JSON.parse((await stored(page, SESSION_KEY))!)).toMatchObject({ roomId: "500", user: { email: "customer-a@example.invalid" } })
      expect(new URL(page.url()).hash).toBe("#t=synthetic-invite-A")

      // a plain refresh there re-exchanges again
      await page.evaluate(() => localStorage.clear())
      await page.reload()
      await page.waitForFunction(() => !!localStorage.getItem("qiscus-handoff:session:v1"))
      expect(new URL(page.url()).hash).toBe("#t=synthetic-invite-A")
      await external.close()
    },
    60_000,
  )

  test(
    "tampered stored session for another room is rejected upstream on resume",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true })
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      await page.waitForFunction(() => !!localStorage.getItem("qiscus-handoff:session:v1"))
      await page.evaluate(() => {
        const k = "qiscus-handoff:session:v1"
        const s = JSON.parse(localStorage.getItem(k)!)
        s.roomId = "600" // B's room
        localStorage.setItem(k, JSON.stringify(s))
      })
      await page.goto(`${ORIGIN}/widget.html?source=pwa`)
      await page.waitForFunction(() => /Sesi percakapan sudah berakhir/.test(document.getElementById("handover-status")?.textContent || ""), null, {
        timeout: 15_000,
      })
      expect(await stored(page, SESSION_KEY)).toBeNull()
      await ctx.close()
    },
    60_000,
  )

  test(
    "same-origin room: guidance is a local-only bubble inside the chat, with an interactive enable button",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true, roomList: true })
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      await waitPushState(page, "offer")
      const room = page.frameLocator("#qcw-iframe")
      const bubble = room.locator("#handoff-bubble")
      await bubble.waitFor()
      expect(await bubble.innerText()).toContain("Hanya terlihat oleh Anda")
      expect(await page.locator("#handoff-push").isHidden()).toBe(true) // no floating banner
      // last item of the message list, after the real messages
      expect(await room.locator(".qcw-comments .inner > :last-child").getAttribute("id")).toBe("handoff-bubble")
      await room.getByRole("button", { name: "Aktifkan notifikasi" }).click()
      await waitPushState(page, "enabled")
      expect(await bubble.innerText()).toContain("Notifikasi aktif")
      expect(upstream.deviceCalls).toHaveLength(1)
      // never sent as a chat message
      const frame = page.frame({ url: /live-handover-room/ })!
      expect(await frame.evaluate(() => (window as any).__sentComments || 0)).toBe(0)
      await ctx.close()
    },
    60_000,
  )

  test(
    "system events are hidden from the customer; messages and their date header stay",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true, systemEvent: true })
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      const room = page.frameLocator("#qcw-iframe")
      await room.locator("#synthetic-thread").waitFor({ state: "attached" })
      expect(await room.locator(".qcw-comment--system-event").isHidden()).toBe(true)
      expect(await room.getByText("Agent A joined this conversation").isVisible()).toBe(false)
      expect(await room.locator("#se1 .qcw-comment-date").isVisible()).toBe(true)
      expect(await room.getByText("synthetic agent reply").isVisible()).toBe(true)
      await ctx.close()
    },
    60_000,
  )

  test(
    "iPhone WhatsApp in-app browser + same-origin room: Safari steps as a bubble in the chat",
    async () => {
      upstream.reset()
      const ctx = await onHttpsHost({
        roomList: true,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.25.1",
      })
      const page = await ctx.newPage()
      await page.goto(hostInvite("synthetic-invite-A"))
      await waitPushState(page, "ios-open-safari")
      const bubble = page.frameLocator("#qcw-iframe").locator("#handoff-bubble")
      await bubble.waitFor()
      const text = await bubble.innerText()
      expect(text).toContain("Kalau ingin mendapatkan notifikasi di Live Chat")
      expect(text).toContain("Safari")
      expect(await bubble.locator("li").count()).toBe(3)
      expect(await page.locator("#handoff-push").isHidden()).toBe(true)
      await ctx.close()
    },
    60_000,
  )

  test(
    "permission denied: denied guidance, nothing registered",
    async () => {
      upstream.reset()
      const ctx = await newContext({ deny: true })
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      await waitPushState(page, "denied")
      expect(await page.locator("#handoff-push").innerText()).toContain("Notifikasi diblokir")
      expect(upstream.deviceCalls).toEqual([])
      await ctx.close()
    },
    60_000,
  )

  test(
    "iPhone Safari tab: Add to Home Screen guidance instead of a button",
    async () => {
      const ctx = await onHttpsHost({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      })
      const page = await ctx.newPage()
      await page.goto(hostInvite("synthetic-invite-A"))
      await waitPushState(page, "ios-install")
      expect(await page.locator("#handoff-push").innerText()).toContain("Tambah ke Layar Utama")
      expect(await page.getByRole("button", { name: "Salin link" }).count()).toBe(1)
      await ctx.close()
    },
    60_000,
  )

  test(
    "iPhone WhatsApp in-app browser: told to open Safari (no dead x-safari button), link can be copied",
    async () => {
      upstream.reset()
      const ctx = await onHttpsHost({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.25.1",
      })
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: HOST })
      const page = await ctx.newPage()
      await page.goto(hostInvite("synthetic-invite-A"))
      await waitPushState(page, "ios-open-safari")
      const text = await page.locator("#handoff-push").innerText()
      expect(text).toContain("Safari")
      expect(text).toContain("Salin link")
      // WhatsApp iOS ignores x-safari-https:// (real iPhone): never offer it
      expect(await page.locator("#handoff-push a").count()).toBe(0)
      expect(await page.content()).not.toContain("x-safari-")
      await page.getByRole("button", { name: "Salin link" }).click()
      await page.getByRole("button", { name: "Link disalin" }).waitFor()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url())
      expect(upstream.deviceCalls).toEqual([])
      await ctx.close()
    },
    60_000,
  )

  test(
    "explicit cross-origin room: reported, nothing stored, no offer",
    async () => {
      const ctx = await newContext({ grant: true })
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A", false))
      await waitPushState(page, "cross-origin-room")
      expect(await stored(page, SESSION_KEY)).toBeNull()
      await ctx.close()
    },
    60_000,
  )

  test(
    "first invite, explicit remote room, app in PUSH_APP_CODES: room moves to this origin and guidance is a bubble",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "synthapp" })
      try {
        upstream.reset()
        const ctx = await newContext({ grant: true, roomList: true })
        let remoteHits = 0
        await ctx.route("https://omnichannel.qiscus.com/**", (r) => {
          remoteHits++
          return r.fulfill({ status: 200, contentType: "text/html", body: REMOTE_ROOM })
        })
        const page = await ctx.newPage()
        await page.goto(invite("synthetic-invite-A", false))
        await waitPushState(page, "offer")
        const src = await page.locator("#qcw-iframe").getAttribute("src")
        expect(new URL(src!).origin).toBe(ORIGIN)
        expect(new URL(src!).pathname).toBe("/iframes/v5/synthapp/live-handover-room")
        expect(remoteHits).toBe(0)
        const room = page.frameLocator("#qcw-iframe")
        await room.locator("#handoff-bubble").waitFor()
        expect(await page.locator("#handoff-push").isHidden()).toBe(true)
        await room.getByRole("button", { name: "Aktifkan notifikasi" }).click()
        await waitPushState(page, "enabled")
        expect(upstream.deviceCalls).toHaveLength(1)
        await ctx.close()
      } finally {
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "Android WhatsApp WebView, first invite (app in PUSH_APP_CODES): open-in-Chrome steps as a bubble",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "synthapp" })
      try {
        const ctx = await onHttpsHost({
          roomList: true,
          userAgent: "Mozilla/5.0 (Linux; Android 14; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/150.0 Mobile Safari/537.36 WhatsApp/2.25",
        })
        const page = await ctx.newPage()
        await page.goto(`${HOST}/widget.html#t=synthetic-invite-A`)
        await waitPushState(page, "android-open-browser")
        const bubble = page.frameLocator("#qcw-iframe").locator("#handoff-bubble")
        await bubble.waitFor()
        const text = await bubble.innerText()
        expect(text).toContain("membukanya di Chrome")
        expect(text).toContain("Buka di Chrome")
        expect(text).not.toContain("Safari")
        expect(await bubble.locator("li").count()).toBe(3)
        expect(await bubble.getByRole("button", { name: "Salin link" }).count()).toBe(1)
        expect(await page.locator("#handoff-push").isHidden()).toBe(true)
        await ctx.close()
      } finally {
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "first invite, explicit remote room, app NOT in PUSH_APP_CODES: room stays remote",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "otherapp" })
      try {
        const ctx = await newContext({ grant: true })
        const page = await ctx.newPage()
        await page.goto(invite("synthetic-invite-A", false))
        await page.waitForFunction(() => /omnichannel\.qiscus\.com/.test(document.getElementById("qcw-iframe")?.getAttribute("src") || ""), null, { timeout: 15_000 })
        await waitPushState(page, "cross-origin-room")
        await ctx.close()
      } finally {
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "WhatsApp in-app browser, first invite with the default room (Weaper-style app in PUSH_APP_CODES): Safari steps as a bubble",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "synthapp" })
      try {
        const ctx = await onHttpsHost({
          roomList: true,
          userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/2.25.1",
        })
        const page = await ctx.newPage()
        await page.goto(`${HOST}/widget.html#t=synthetic-invite-A`)
        await waitPushState(page, "ios-open-safari")
        const bubble = page.frameLocator("#qcw-iframe").locator("#handoff-bubble")
        await bubble.waitFor()
        expect(await bubble.innerText()).toContain("Safari")
        expect(await page.locator("#handoff-push").isHidden()).toBe(true)
        await ctx.close()
      } finally {
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "cross-origin room in PUSH_ROOM_ORIGINS: the page verifies the exchange itself, offers, registers",
    async () => {
      await configurePush(true, { PUSH_ROOM_ORIGINS: "https://omnichannel.qiscus.com" })
      try {
        upstream.reset()
        const ctx = await newContext({ grant: true })
        const page = await ctx.newPage()
        const logs: string[] = []
        page.on("console", (m) => logs.push(m.text()))
        await page.goto(invite("synthetic-invite-A", false))
        await waitPushState(page, "offer")
        expect(upstream.verifyCalls).toBe(1)
        const session = JSON.parse((await stored(page, SESSION_KEY))!)
        expect(session).toMatchObject({ appId: "synthapp", roomId: "500", user: { email: "customer-a@example.invalid" } })
        const storageDump = await page.evaluate(() => JSON.stringify({ ...localStorage }))
        expect(storageDump).not.toContain("synthetic-idt-")
        await page.getByRole("button", { name: "Aktifkan notifikasi" }).click()
        await waitPushState(page, "enabled")
        expect(upstream.deviceCalls).toHaveLength(1)
        expect(upstream.deviceCalls[0]).toMatchObject({ path: "set_user_device_token", user: "customer-a@example.invalid", body: { device_platform: "web" } })
        const trail = logs.join("\n")
        expect(trail).toContain("[handoff-push] exchange seen")
        expect(trail).not.toContain("synthetic-idt-")
        expect(trail).not.toContain("synthetic-sdk-A")
        expect(trail).not.toContain("customer-a@example.invalid")
        await ctx.close()
      } finally {
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "enable fails (unsupported device): an informational bubble in the chat, check replies manually, numeric code, no retry (README: Push error codes)",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true, roomList: true })
      await ctx.addInitScript(`window.__HANDOFF_PUSH_TEST__.fcm.getToken = async () => {
        throw Object.assign(new Error('Registration failed - push service error'), { name: 'AbortError' });
      };`)
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      await waitPushState(page, "offer")
      const room = page.frameLocator("#qcw-iframe")
      const bubble = room.locator("#handoff-bubble")
      await bubble.waitFor()
      await room.getByRole("button", { name: "Aktifkan notifikasi" }).click()
      await waitPushState(page, "error")
      await bubble.getByText("belum di-support").waitFor()
      const text = await bubble.innerText()
      expect(text).toContain("Notifikasi belum di-support di device ini, pastikan Anda tetap cek balasan secara berkala.")
      expect(text).toContain("Kode: 1099")
      expect(text).not.toContain("AbortError")
      expect(await bubble.getByRole("button", { name: "Coba lagi" }).count()).toBe(0)
      expect(await page.locator("#handoff-push").isHidden()).toBe(true)
      // the chat itself stays usable: the room is still there under the bubble
      expect(await room.locator(".qcw-comments .inner > :last-child").getAttribute("id")).toBe("handoff-bubble")
      expect(upstream.deviceCalls).toEqual([])
      await ctx.close()
    },
    60_000,
  )

  test(
    "enable blocked by a content blocker (googleapis unreachable): steps to turn the blocker off",
    async () => {
      upstream.reset()
      const ctx = await newContext({ grant: true })
      await ctx.addInitScript(`window.__HANDOFF_PUSH_TEST__.fcm.getToken = async () => {
        throw Object.assign(new Error('installations (retried, googleapis unreachable) — TypeError: Load failed'), { name: 'PushStageError' });
      };`)
      const page = await ctx.newPage()
      await page.goto(invite("synthetic-invite-A"))
      await waitPushState(page, "offer")
      await page.getByRole("button", { name: "Aktifkan notifikasi" }).click()
      await waitPushState(page, "error")
      const notice = page.locator("#handoff-push")
      const text = await notice.innerText()
      expect(text).toContain("diblokir oleh pemblokir konten/iklan")
      expect(text).toContain("Settings → Safari → Extensions")
      expect(text).not.toContain("tidak didukung")
      expect(await notice.locator("li").count()).toBe(3)
      expect(text).toContain("Kode: 1004")
      expect(upstream.deviceCalls).toEqual([])
      await ctx.close()
    },
    60_000,
  )

  test(
    "unconfigured Worker: push stays off and says why in the console",
    async () => {
      await configurePush(false)
      try {
        const ctx = await newContext({ grant: true })
        const page = await ctx.newPage()
        const logs: string[] = []
        page.on("console", (m) => logs.push(m.text()))
        await page.goto(invite("synthetic-invite-A"))
        await waitPushState(page, "unconfigured")
        expect(await page.locator("#handoff-push").isHidden()).toBe(true)
        expect(logs.join("\n")).toContain("FIREBASE_VAPID_KEY")
        await ctx.close()
      } finally {
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "a crafted link naming a host outside the allowlist contacts nobody and says so",
    async () => {
      upstream.reset()
      for (const q of <Record<string, string>[]>[
        { baseUrl: "https://someone.handlify.qiscus.io" },
        { sdkBaseUrl: "https://evil.example" },
        { iframeUrl: "https://evil.example" },
        { scriptUrl: "https://evil.example/x.js", baseUrl: "https://evil.example" },
      ]) {
        const ctx = await newContext()
        const contacted: string[] = []
        let exchanges = 0
        ctx.on("request", (r) => {
          const u = new URL(r.url())
          if (u.hostname.endsWith("evil.example") || u.hostname.endsWith("handlify.qiscus.io")) contacted.push(r.url())
          if (u.pathname === "/api/v2/live_handover/exchange") exchanges++
        })
        const page = await ctx.newPage()
        await page.goto(`${ORIGIN}/widget.html?${new URLSearchParams(q)}#t=synthetic-invite-A`)
        await page.waitForFunction(() => document.getElementById("handover-status")!.textContent === "Konfigurasi widget tidak valid.", null, {
          timeout: 10_000,
        })
        expect(contacted).toEqual([])
        expect(exchanges).toBe(0)
        expect(await page.locator("#qcw-iframe").count()).toBe(0)
        await ctx.close()
      }
    },
    60_000,
  )

  test(
    "region MY: the room logs in against sdkBaseUrl, and a resume stays on that host",
    async () => {
      upstream.reset()
      const MY = "https://api-my.qiscus.com"
      const ctx = await newContext()
      await ctx.route(`${MY}/**`, fakeSdkApi)
      const sdkHosts: string[] = []
      ctx.on("request", (r) => {
        const u = new URL(r.url())
        if (u.pathname.startsWith("/api/v2/sdk/")) sdkHosts.push(u.origin)
      })
      try {
        const page = await ctx.newPage()
        await page.goto(`${ORIGIN}/widget.html?sdkBaseUrl=${encodeURIComponent(MY)}#t=synthetic-invite-A`)
        await page.frameLocator("#qcw-iframe").locator('body[data-synthetic-sdk="rendered"]').waitFor({ timeout: 15_000 })
        const src = new URL((await page.locator("#qcw-iframe").getAttribute("src"))!, ORIGIN)
        expect(src.searchParams.get("sdk_base_url")).toBe(MY)
        await page.waitForFunction(() => !!localStorage.getItem("qiscus-handoff:session:v1"))
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("qiscus-handoff:session:v1")!))
        expect(stored.sdk).toBe(MY)

        // resume: no invite, no query; the stored login keeps its own host
        await page.goto(`${ORIGIN}/widget.html`)
        await page.frameLocator("#qcw-iframe").locator('body[data-synthetic-sdk="rendered"]').waitFor({ timeout: 15_000 })
        expect(new URL((await page.locator("#qcw-iframe").getAttribute("src"))!, ORIGIN).searchParams.get("resume")).toBe("1")
        expect(sdkHosts.length).toBeGreaterThanOrEqual(3) // verify + room, then room again on resume
        expect([...new Set(sdkHosts)]).toEqual([MY])
      } finally {
        await ctx.unrouteAll({ behavior: "ignoreErrors" })
        await ctx.close()
      }
    },
    60_000,
  )

  // ---------------------------------------------------- per-app push config
  // qismo-api's GET /api/v2/live_handover/push_config (CONTRACT.md) is a fake
  // here too. The FCM seam records which worker scope and config it was given.

  const BACKEND_FIREBASE = {
    apiKey: "AIza" + "B".repeat(35),
    projectId: "synthetic-backend",
    messagingSenderId: "222222222222",
    appId: "1:222222222222:web:0123456789abcdef",
  }
  const SCOPE_SEAM = `window.__HANDOFF_PUSH_TEST__.fcm.getToken = async (cfg, reg) => {
    const scope = new URL(reg.scope).pathname;
    window.__fcmMints = (window.__fcmMints || []).concat([{ scope, active: !!reg.active, hasVapid: 'vapidKey' in cfg, projectId: cfg.firebase.projectId }]);
    return 'synthetic-fcm-' + (scope === '/' ? 'root' : 'app') + '-' + 'A'.repeat(120);
  };`

  async function routePushConfig(ctx: BrowserContext, api: string, configured: () => boolean, seen: string[]) {
    await ctx.route(`${api}/api/v2/live_handover/push_config**`, (route) => {
      seen.push(route.request().url())
      return configured()
        ? cors(route, 200, { status: "configured", firebase: BACKEND_FIREBASE })
        : cors(route, 200, { status: "unconfigured" })
    })
  }

  const swContextEntries = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          const req = indexedDB.open("qiscus-handoff-push", 1)
          req.onupgradeneeded = () => req.result.createObjectStore("ctx")
          req.onsuccess = () => {
            const out: Record<string, unknown> = {}
            const cur = req.result.transaction("ctx", "readonly").objectStore("ctx").openCursor()
            cur.onsuccess = () => {
              const c = cur.result
              if (!c) {
                req.result.close()
                return resolve(out)
              }
              out[String(c.key)] = c.value
              c.continue()
            }
          }
        }),
    )

  /** Registration ids by scope URL, from ONE ServiceWorker.enable (a second enable re-emits nothing). */
  async function registrationIdsFor(cdp: CDPSession, scopeURLs: string[]): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const found = new Map<string, string>()
      const t = setTimeout(() => reject(new Error(`no SW registration for ${scopeURLs.filter((s) => !found.has(s))}`)), 10_000)
      cdp.on("ServiceWorker.workerRegistrationUpdated", (e: { registrations: { registrationId: string; scopeURL: string; isDeleted: boolean }[] }) => {
        for (const r of e.registrations) if (!r.isDeleted && scopeURLs.includes(r.scopeURL)) found.set(r.scopeURL, r.registrationId)
        if (scopeURLs.every((s) => found.has(s))) {
          clearTimeout(t)
          resolve(scopeURLs.map((s) => found.get(s)!))
        }
      })
      void cdp.send("ServiceWorker.enable")
    })
  }

  const notificationsOf = (viewer: Page, scopeURL: string) =>
    viewer.evaluate(async (s) => {
      const reg = (await navigator.serviceWorker.getRegistrations()).find((r) => r.scope === s)
      return reg ? (await reg.getNotifications()).map((n) => ({ body: n.body, tag: n.tag })) : null
    }, scopeURL)

  test(
    "per-app config from qismo-api wins over env (app not in PUSH_APP_CODES), default VAPID, own /a/<app>/ worker; a resume asks the stored lane",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "other-app" })
      const LANE = "https://qismo-stag4.qiscus.io"
      const asked: string[] = []
      const ctx = await newContext({ grant: true })
      try {
        upstream.reset()
        await ctx.addInitScript(SCOPE_SEAM)
        await ctx.route(`${LANE}/**`, fakeQismo)
        await routePushConfig(ctx, LANE, () => true, asked)
        await ctx.route("https://qismo.qiscus.com/api/v2/live_handover/push_config**", (r) => {
          asked.push(r.request().url())
          return cors(r, 200, { status: "unconfigured" })
        })
        const page = await ctx.newPage()
        await page.goto(`${ORIGIN}/widget.html?${new URLSearchParams({ baseUrl: LANE, iframeUrl: ORIGIN })}#t=synthetic-invite-A`)
        await waitPushState(page, "offer")
        expect(asked).toEqual([`${LANE}/api/v2/live_handover/push_config?app_code=synthapp`])
        expect(JSON.parse((await stored(page, SESSION_KEY))!).api).toBe(LANE)

        await page.getByRole("button", { name: "Aktifkan notifikasi" }).click()
        await waitPushState(page, "enabled")
        expect(await page.evaluate(() => (window as any).__fcmMints)).toEqual([
          { scope: "/a/synthapp/", active: true, hasVapid: false, projectId: "synthetic-backend" },
        ])
        expect(JSON.parse((await stored(page, REG_KEY))!)).toMatchObject({ scope: "/a/synthapp/", appId: "synthapp" })
        expect(upstream.deviceCalls.map((c) => [c.path, String(c.body.device_token).slice(0, 18)])).toEqual([["set_user_device_token", "synthetic-fcm-app-"]])
        const ctxEntries = await swContextEntries(page)
        expect(Object.keys(ctxEntries)).toEqual(["/a/synthapp/"])
        expect(ctxEntries["/a/synthapp/"]).toMatchObject({ appId: "synthapp", roomId: "500" })

        // a push into the per-app worker, chat page closed
        const viewer = await ctx.newPage()
        await viewer.goto(`${ORIGIN}/offline.html`)
        const cdp = await ctx.newCDPSession(viewer)
        const [appReg] = await registrationIdsFor(cdp, [`${ORIGIN}/a/synthapp/`])
        expect(ctx.serviceWorkers().some((w) => w.url() === `${ORIGIN}/a/synthapp/sw.js`)).toBe(true)
        await page.close()
        await cdp.send("ServiceWorker.deliverPushMessage", {
          origin: ORIGIN,
          registrationId: appReg,
          data: sdkPush({ id: 21, room_id: 500, type: "text", message: "per-app reply", email: "agent@example.invalid" }),
        })
        await viewer.waitForTimeout(700)
        expect(await notificationsOf(viewer, `${ORIGIN}/a/synthapp/`)).toEqual([{ body: "per-app reply", tag: "handoff-500-21" }])

        // notification click / Home Screen launch: no baseUrl in the URL, the
        // config still comes from the lane stored with the session
        asked.length = 0
        const resumed = await ctx.newPage()
        await resumed.goto(`${ORIGIN}/widget.html?source=notification`)
        await waitPushState(resumed, "enabled")
        expect(asked).toEqual([`${LANE}/api/v2/live_handover/push_config?app_code=synthapp`])
        expect(upstream.deviceCalls).toHaveLength(1) // same token, no re-registration
      } finally {
        await ctx.close()
        await configurePush(true)
      }
    },
    90_000,
  )

  test(
    "first invite, explicit remote room, app enabled only by qismo-api config: room moves to this origin",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "other-app" })
      const ctx = await newContext({ grant: true })
      try {
        let remoteHits = 0
        await ctx.route("https://omnichannel.qiscus.com/**", (r) => {
          remoteHits++
          return r.fulfill({ status: 200, contentType: "text/html", body: REMOTE_ROOM })
        })
        await routePushConfig(ctx, "https://qismo.qiscus.com", () => true, [])
        const page = await ctx.newPage()
        await page.goto(invite("synthetic-invite-A", false))
        await waitPushState(page, "offer")
        expect(new URL((await page.locator("#qcw-iframe").getAttribute("src"))!).origin).toBe(ORIGIN)
        expect(remoteHits).toBe(0)
      } finally {
        await ctx.close()
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "qismo-api failing: env behaviour unchanged (app gate from PUSH_APP_CODES)",
    async () => {
      await configurePush(true, { PUSH_APP_CODES: "other-app" })
      const ctx = await newContext({ grant: true })
      try {
        await ctx.route("https://qismo.qiscus.com/api/v2/live_handover/push_config**", (r) => cors(r, 500, { error: "synthetic" }))
        const page = await ctx.newPage()
        await page.goto(invite("synthetic-invite-A"))
        await waitPushState(page, "app-not-enabled")
      } finally {
        await ctx.close()
        await configurePush(true)
      }
    },
    60_000,
  )

  test(
    "migration: a root-scope (env) registration moves to /a/<app>/ when qismo-api starts serving the app; the root one stops announcing",
    async () => {
      await configurePush(true)
      let backend = false
      const ctx = await newContext({ grant: true })
      try {
        upstream.reset()
        await ctx.addInitScript(SCOPE_SEAM)
        await routePushConfig(ctx, "https://qismo.qiscus.com", () => backend, [])
        const page = await ctx.newPage()
        await page.goto(invite("synthetic-invite-A"))
        await waitPushState(page, "offer")
        await page.getByRole("button", { name: "Aktifkan notifikasi" }).click()
        await waitPushState(page, "enabled")
        expect(JSON.parse((await stored(page, REG_KEY))!).scope).toBeUndefined()
        expect(Object.keys(await swContextEntries(page))).toEqual(["current"])

        // qismo-api now has this app's config; the next load (a resume) moves it
        backend = true
        const debugLines: string[] = []
        page.on("console", (m) => {
          if (m.type() === "debug") debugLines.push(m.text())
        })
        await page.goto(`${ORIGIN}/widget.html?source=notification`)
        await page.waitForFunction(() => JSON.parse(localStorage.getItem("qiscus-handoff:push-registration:v1") || "{}").scope === "/a/synthapp/", null, {
          timeout: 15_000,
        })
        await waitPushState(page, "enabled")
        expect(upstream.deviceCalls.map((c) => [c.path, String(c.body.device_token).slice(0, 19)])).toEqual([
          ["set_user_device_token", "synthetic-fcm-root-"],
          ["set_user_device_token", "synthetic-fcm-app-A"],
          ["remove_user_device_token", "synthetic-fcm-root-"],
        ])
        const entries = await swContextEntries(page)
        expect(Object.keys(entries)).toEqual(["/a/synthapp/"]) // root context cleared
        expect(debugLines.some((l) => l.includes("push subscription moved"))).toBe(true)
        expect(debugLines.some((l) => l.includes("push subscription removed"))).toBe(true)

        // a push still arriving at the root worker is not announced; the per-app one is
        const viewer = await ctx.newPage()
        await viewer.goto(`${ORIGIN}/offline.html`)
        const cdp = await ctx.newCDPSession(viewer)
        const [rootReg, appReg] = await registrationIdsFor(cdp, [`${ORIGIN}/`, `${ORIGIN}/a/synthapp/`])
        await page.close()
        const reply = sdkPush({ id: 31, room_id: 500, type: "text", message: "after move", email: "agent@example.invalid" })
        await cdp.send("ServiceWorker.deliverPushMessage", { origin: ORIGIN, registrationId: rootReg, data: reply })
        await cdp.send("ServiceWorker.deliverPushMessage", { origin: ORIGIN, registrationId: appReg, data: reply })
        await viewer.waitForTimeout(700)
        expect(await notificationsOf(viewer, `${ORIGIN}/`)).toEqual([])
        expect(await notificationsOf(viewer, `${ORIGIN}/a/synthapp/`)).toEqual([{ body: "after move", tag: "handoff-500-31" }])
      } finally {
        await ctx.close()
        await configurePush(true)
      }
    },
    90_000,
  )

  test("GET /a/:appCode/sw.js through the Worker: scoped header, no-cache, 404 for a bad code", async () => {
    const ok = await fetch(`${ORIGIN}/a/synthapp/sw.js`)
    expect(ok.status).toBe(200)
    expect(ok.headers.get("service-worker-allowed")).toBe("/a/synthapp/")
    expect(ok.headers.get("cache-control")).toBe("no-cache")
    expect((await fetch(`${ORIGIN}/a/bad.code/sw.js`)).status).toBe(404)
  })
})
