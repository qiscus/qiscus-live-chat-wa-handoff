# Qiscus WhatsApp → Live Chat Handoff — Sample

This repository is a **sample client page** for continuing a WhatsApp conversation
in a Qiscus Live Chat widget after a handoff. It demonstrates how to receive the
handoff token, exchange it with the Qiscus API, and show the resulting Live Chat
room in a full-page iframe.

This is an implementation sample, not a complete handoff product or a production
deployment for a specific customer. It does **not** create invites, send WhatsApp
messages, configure channels, or replace the backend/bot integration. Those parts
must already be implemented and enabled in the selected Qiscus environment.

## Flow

1. The backend creates a one-time handoff invite and sends the customer to this
   page with the token in the URL fragment (`#t=...`).
2. The page exchanges that token through `POST /api/v2/live_handover/exchange`.
3. On success, the page opens the existing Live Chat room in a full-page iframe.

The backend adds the token fragment to the configured `page_url`; do not add or
copy a token into the page URL yourself. The fragment is not sent in HTTP requests.

## Page URL configuration

`widget.html` carries no inline script (CSP `script-src 'self'`). The page is
`public/js/handoff-page.js` (built from `src/client/page.ts`), which reads its
settings from the URL, mounts this deployment's own `public/js/qismo-full-v5.js`
and wires push + resume:

```text
https://<widget-host>/widget.html?baseUrl=<qismo API>&sdkBaseUrl=<Qiscus SDK API>&iframeUrl=<room host>#t=<invite>
```

| parameter | default | allowed (`src/client/origins.ts`) |
|---|---|---|
| `baseUrl` | `https://qismo.qiscus.com` | `qismo`, `multichannel-api`, `multichannel-api-latest`, `multichannel`, `omnichannel`, `omnichannel-my` `.qiscus.com`; `qismo-stag<N>.qiscus.io` |
| `sdkBaseUrl` | `https://api3.qiscus.com` (ID) | `api3.qiscus.com`, `api-my.qiscus.com` (MY); `sdk-api-stag<N>.qiscus.io` (staging) |
| `iframeUrl` | this deployment (room + UI bundle released together) | this origin, or a `baseUrl` host |

Each value must be one of these exact origins (only the origin is kept): a
wildcard over `*.qiscus.com` / `*.qiscus.io` would also trust subdomains that
host other people's content, and `baseUrl` receives the invite while
`sdkBaseUrl` receives the identity token and the conversation. An unknown host
stops the page ("Konfigurasi widget tidak valid.") without contacting it.
Loopback hosts are accepted only while the page itself runs on loopback. There
is no `scriptUrl` override any more. The lists are code, not config: a new
region or lane is a one-line change, deployed like any other.

`sdkBaseUrl` follows the customer's login: QismoFull passes it to the room as
`sdk_base_url`, the room logs in against it, and the stored session keeps it, so
a resume, push registration and identity verification stay on that region's
SDK host.

### Qiscus-hosted handoff (qismo-api)

qismo-api builds this URL from its deployment config, opt-in per deployment
(unset `LIVE_HANDOVER_HOSTED_WIDGET_URL` keeps qismo's own page); a channel's own
`page_url` (client self-hosting) still wins:

```dotenv
# qismo-stag4.qiscus.io
LIVE_HANDOVER_HOSTED_WIDGET_URL=https://live-widget-staging.qiscus.com
LIVE_HANDOVER_HOSTED_API_BASE_URL=https://qismo-stag4.qiscus.io
# outside ID: LIVE_HANDOVER_HOSTED_SDK_BASE_URL=<that region's SDK host> (sent as sdkBaseUrl)
```

These are qismo-api env variables, not widget container variables.

`public/js/qismo-full-v5.js` is built from the fork in `packages/qismo-widget`
(`bun run build:vendor`, see `packages/UPSTREAM.md`). The page always mounts it
with `readQueryParams: false`, so the bundle does not read `baseUrl` /
`iframeUrl` / identity fields from the query around the checks above.

Never put an app secret or a raw invite token in query parameters.

The selected backend must have the handoff exchange endpoint enabled and must
allow the deployed page origin through CORS. Deploying this Worker alone does not
enable the backend feature.

## PWA and push notifications for agent replies

The hosted page can be installed as a PWA and can notify the customer when an
agent replies, even with the page closed. It reuses **Qiscus's existing push
pipeline**: this Worker sends nothing, polls nothing, and holds no sender
credential.

```text
customer clicks "Aktifkan notifikasi" (explicit opt-in, top page)
  -> Notification permission
  -> FCM web token: firebase/messaging getToken() with the PUBLIC Firebase web
     config (+ VAPID public key when there is one) of this app:
       qismo-api GET /api/v2/live_handover/push_config?app_code=<app>
         -> minted against /a/<app>/sw.js (scope /a/<app>/)
       otherwise this deployment's env, GET /push/config
         -> minted against /sw.js (scope /)
  -> POST <sdkBaseUrl, default https://api3.qiscus.com>/api/v2/sdk/set_user_device_token
       {device_token, device_platform: "web", is_development: false}
     authenticated as the handoff CUSTOMER (their own SDK session)

agent replies in the Omnichannel dashboard
  -> qiscus-sdk-api post_comment -> sendPN() -> Flash POST /v1/pn/room
  -> FCM -> browser push service -> /sw.js "push" event
  -> notification "Live Chat" with the agent's message as body, click opens /widget.html
```

- `device_platform: "web"` (ClientPlatformWeb = 5) is accepted by qiscus-sdk-api
  since `1.79.1-qismo-stable`.
- **Delivery to `web` tokens by Flash is unverified.** Flash's source was not
  available to check. Note that `pushnotif/default.go` in qiscus-sdk-api is not
  the live sender: `Push()` has no call sites, and the comment paths call
  `flash.PostPNRoomV1`. The omnichannel-fe-monorepo notes report web push
  working in production with `web` tokens (2026-08-05). Confirm it end-to-end
  with an internal app before relying on it.
- The FCM token must come from the **same Firebase project** as an FCM
  service-account JSON uploaded to that Qiscus app (Settings → Notifications,
  or the Omnichannel mobile-PN activation, which uploads Qiscus's own
  `mulchanfcm.json`). Otherwise the token registers but never delivers.

### Per-app config from qismo-api

Each Qiscus app can bring its own Firebase project. Once the app code is known
(from the invite exchange, or from the stored session on a resume), the page
asks qismo-api:

```text
GET {baseUrl}/api/v2/live_handover/push_config?app_code=<app>   credentials omitted, 4 s timeout
200 {"status":"configured","firebase":{apiKey,authDomain?,projectId,messagingSenderId,appId},"vapidKey"?:"..."}
200 {"status":"unconfigured"}        400 {"status":"invalid"}
```

- `baseUrl` is the page's own validated qismo origin (the `origins.ts` exact
  allowlist, re-checked before the request) or, on a resume, the origin stored
  with the session (`api` in `qiscus-handoff:session:v1`, stamped when the
  invite was exchanged): a notification click or a Home Screen launch has no
  `baseUrl` in its URL. Never a raw query value.
- The answer is validated with the same rules as the env below
  (`src/push/config.ts`). A valid `configured` answer **wins** over the env for
  that app and counts as enabled (no `PUSH_APP_CODES` entry needed).
  Anything else (unconfigured, 400, 5xx, timeout, network error, a malformed
  field) falls back to the env exactly as before.
- `vapidKey` is optional: without it `getToken` is called without `vapidKey`
  and Firebase uses its default key. Firebase notes some push services (e.g.
  Chrome) may need the project's own key; the dashboard asks for it as an
  optional field. Not verified here.
- **One service worker per app.** An app with qismo-api config registers
  `GET /a/<app>/sw.js` (the same `public/sw.js`, served by the Hono app, so by
  the Worker and the Bun container alike; `Service-Worker-Allowed: /a/<app>/`,
  `Cache-Control: no-cache`, 404 for a code outside `^[A-Za-z0-9_-]{1,64}$`)
  with scope `/a/<app>/`. A push subscription belongs to one registration, so
  two apps with different Firebase projects in one browser never overwrite
  each other's. That worker caches nothing and controls no page; it reads only
  its own app's context and a click opens `/widget.html?source=notification`
  like the root worker. Env-config apps keep the root `/sw.js` as before.
- **Moving between scopes.** The stored registration remembers its scope. When
  an app's config source changes (env -> qismo-api or back), the next load
  with a session (refresh, notification click, Home Screen) mints a token in
  the new scope, registers it, removes the old token upstream
  (`remove_user_device_token` with the customer's own credentials),
  unsubscribes the old scope's push subscription and clears that worker's
  context, so the old subscription cannot deliver a second copy. Teardown
  always uses the scope stored with the registration, not today's config.
- qismo-api answers with `Cache-Control: public, max-age=300`, so a config
  change can take up to 5 minutes to reach a browser that just asked.

### Env configuration (fallback; public values, names only)

Set these in the environment when running `alchemy deploy`. Each one that is
set is bound to the Worker as `plain_text`. None of them is secret: they are the
Firebase **web app** config and the Web Push certificate **public** key. Never
put the Firebase service-account JSON (or any private key) here, in the page,
or in the Worker.

| Env var                        | Where it comes from                                                   |
| ------------------------------ | --------------------------------------------------------------------- |
| `FIREBASE_API_KEY`             | Firebase console → Project settings → General → your **web** app      |
| `FIREBASE_PROJECT_ID`          | same                                                                  |
| `FIREBASE_MESSAGING_SENDER_ID` | same (project number; must match the one inside `FIREBASE_APP_ID`)    |
| `FIREBASE_APP_ID`              | same (`1:<number>:web:<hex>`)                                         |
| `FIREBASE_VAPID_KEY`           | Project settings → Cloud Messaging → Web Push certificates (public key) |
| `FIREBASE_AUTH_DOMAIN`         | optional                                                              |
| `PUSH_APP_CODES`               | optional, comma-separated Qiscus app codes allowed to enable push with THIS config (apps with qismo-api config do not need it) |
| `PUSH_ROOM_ORIGINS`            | optional, TEMPORARY: comma-separated origins of a cross-origin room iframe for which push is still allowed (see Limitations) |

If any required value is missing or malformed, the env config is off (apps with
a qismo-api config still work). `GET
/push/config` returns `{"status":"unconfigured","missing":[…],"invalid":[…]}`
(names only), and the page logs the same to the console. No new Cloudflare
resource or storage binding is needed.

**Console trail.** `push config` names the source per app (qismo-api or worker
env, VAPID custom/default). Every reason push stays off (`unconfigured`,
`cross-origin-room`, `app-not-enabled`, `unsupported`) is logged with
`console.info("[handoff-push] …")`. Each step (start, exchange seen, state
changes, permission, FCM token, `set_user_device_token` status, service worker
registration/updates) is logged with `console.debug`, so enable the **Verbose**
level in DevTools. No token, e-mail or message text is ever logged.

### Service worker updates

The page registers `/sw.js` (and `/a/<app>/sw.js` for an app with qismo-api
config) with `updateViaCache: "none"` and calls `registration.update()` on each
when it becomes visible again (at most every 30
minutes); the browser also re-checks on every navigation. A changed `sw.js`
installs with `skipWaiting()` and takes over with `clients.claim()`, without
waiting for tabs to close. The shell (offline page, manifest, icons) is
network-first and only falls back to the cache offline, so a deploy is never
pinned by an old cache. Bump `SHELL_CACHE` only to force old shell copies out.

### Session resume

The invite token stays in the address bar (`#t=`, a fragment, so it never
reaches a server): `widget.html` puts it back after QismoFull strips it. A
refresh, or "open in browser" from WhatsApp's in-app browser (a new browser
session with no stored login), re-exchanges the same link and qismo-api answers
`resumed` until the session ends; after that the link is refused
(`session_over`). Neither the invite token nor the 120-second `identity_token`
is ever written to storage. After the room iframe logs in with the identity token **and**
loads the room, it stores the customer's Qiscus SDK login in `localStorage` on
this origin (`qiscus-handoff:session:v1`, max 48 h, the longest qismo-api
session window). The standard Qiscus widget keeps the same login there. A
refresh, a notification click, or a Home Screen launch (`/widget.html` without
`#t=`) mounts the room with `?resume=1` and reuses that login. Nothing sensitive
is put in a URL, the manifest or a cache.

- A **new invite** moves the previous identity aside before the exchange. If it
  turns out to be a different customer, or the exchange fails, that identity's
  push registration is removed **with its own credentials** before anything new
  is registered.
- **Conversation resolved**, **expiry**, an upstream rejection on resume,
  **revoked/denied permission**, or the user turning push off all remove the
  registration (`remove_user_device_token`) and unsubscribe the push
  subscription.
- The customer's SDK user is the **same one as their WhatsApp room**, so Flash
  also pushes WhatsApp-room messages to the token. The service worker only
  announces messages in the handoff room that are neither the customer's own nor
  `system_event`, and dedupes per comment id (duplicates appear when an app has
  several FCM credentials). Any other push is shown silently and closed at once,
  because browsers penalise pushes that show nothing.

### Push error codes

When enabling notifications fails, the notice shows only a number
(`Kode: 1003`). The technical reason is logged as
`[handoff-push] error <code> <reason> <detail>` in the console. Codes live in
`src/client/errorCodes.ts`; never renumber or reuse one.

| Code | Meaning | Customer text |
|---|---|---|
| 1001 | FCM stage `messaging`: firebase/messaging not supported in this browser | Notifikasi belum di-support di device ini, pastikan Anda tetap cek balasan secara berkala. (close only) |
| 1002 | FCM stage `installations`: creating the Firebase Installation failed | Notifikasi belum di-support di device ini, pastikan Anda tetap cek balasan secara berkala. (close only) |
| 1003 | FCM stage `token`: the browser refused the push subscription (`pushManager.subscribe`), e.g. the iOS Simulator after permission was granted | Notifikasi belum di-support di device ini, pastikan Anda tetap cek balasan secara berkala. (close only) |
| 1004 | googleapis unreachable after a retry: content blocker, DNS filter or VPN | blocker steps (Settings → Safari → Extensions, …) |
| 1099 | Other FCM token failure | Notifikasi belum di-support di device ini, pastikan Anda tetap cek balasan secara berkala. (close only) |
| 2001 | `set_user_device_token` not called: FCM token has an unexpected format | Notifikasi belum bisa diaktifkan. Coba lagi nanti. |
| 2002 | SDK host not in the allowed list (`src/client/origins.ts`) | same |
| 2003 | Network error calling `set_user_device_token` | same |
| 2004 | `set_user_device_token` answered 401/403 (SDK login rejected) | same |
| 2005 | `set_user_device_token` answered another non-2xx status | same |
| 9999 | Unknown | same |

### Limitations

- **Cross-origin room (TEMPORARY allowance).** With the default `iframeUrl`
  (`https://omnichannel.qiscus.com`) the room's own login is unreachable. When
  that origin is listed in `PUSH_ROOM_ORIGINS`, the page reads QismoFull's own
  exchange response once (in memory), calls `verify_identity_token` itself, and
  stores the session as the same-origin room would. The nonce is not consumed
  and an existing user's SDK token is not rotated, so the room's login is
  unaffected. Resume after a refresh or notification click mounts the
  same-origin room. The room cannot report "resolved" across origins, so the
  session then ends only by TTL or a new invite. Without the allowance the page
  reports `cross-origin-room`. Intended source of the list: the WA handoff
  **Allowed domains** setting (`frame_ancestors`), which qismo-api exposes only
  to authenticated callers today.
- **Push guidance is a local-only chat bubble.** With the room on this origin
  (our `live-handover-room`), the offer / iOS steps / enable button are drawn
  as the last item of the room's message list, labelled "Hanya terlihat oleh
  Anda". It is plain DOM in this browser: never sent with `sendComment`, never
  stored in Omnichannel, invisible to the agent. With a cross-origin room
  (`omnichannel.qiscus.com`) the page cannot touch the frame, so the same
  content is shown as a floating banner instead. For apps with a qismo-api
  push config, or in `PUSH_APP_CODES`, the page moves a first invite's room from the default
  `omnichannel.qiscus.com` to this origin (same path and query; the remote
  frame is held on `about:blank` until `/push/config` answers, so it never
  spends the identity token), so the bubble also shows on the first visit,
  e.g. in WhatsApp's in-app browser. Other apps keep the remote room.
- **Android in-app browsers** (WhatsApp/Instagram/Facebook WebView, UA
  `; wv)` or an app token) have no Web Push: the bubble tells the customer to
  open the link in Chrome (menu ⋮ → open in Chrome, or "Salin link"). There is
  no `intent://` button: the invite token is in the URL fragment, which an
  intent URL cannot carry. Chrome itself (and a Chrome Custom Tab) gets the
  normal "Aktifkan notifikasi" offer; no install is needed on Android.
- **iOS/iPadOS:** Web Push only works in a Home Screen web app (iOS 16.4+), and
  "Add to Home Screen" exists only in Safari's share sheet, never in an in-app
  browser such as WhatsApp's. So:
  - an in-app browser (UA has an app token such as `WhatsApp`, or lacks
    `Safari/`) gets instructions: the ⋯ menu → open in Safari/browser, or
    "Salin link" and paste it into Safari (the copied link keeps the invite
    fragment). There is no "open in Safari" button: WhatsApp iOS ignores
    `x-safari-https://` (tested on a real iPhone), and a page cannot leave an
    in-app WKWebView any other way;
  - a Safari tab gets numbered steps: copy the link, add to Home Screen, open
    the app and tap "Tempel";
  - the Home Screen app does not share storage with Safari, so it offers a
    paste form with a "Tempel" button (clipboard read, falls back to typing).
  This relies on qismo-api resuming a reused invite within its session window.
  A Home Screen app cannot capture links on iOS: a WhatsApp invite always
  opens in WhatsApp/Safari first.
- The stored SDK login is not refreshed when the SDK rotates its token. If the
  upstream rejects it on resume, the customer is asked for a new link.
- Whether Flash removes FCM tokens that come back `UNREGISTERED` is not visible
  from here. The page removes its own registration on every teardown path.
- The notification body is the agent's message as plain text (whitespace
  collapsed, cut to 120 characters with "…", no agent name); attachments show
  "Mengirim gambar" / "Mengirim file"; an empty or unreadable payload falls back
  to "Ada balasan baru dari agen…". The message text is therefore visible on
  the lock screen.

### Testing limits

`bun test` runs the unit tests and, when Chrome is installed, the headless
end-to-end test `e2e/pwa.browser.test.ts`. Everything external is
**synthetic**: the qismo exchange and the api3 SDK REST are in-test fakes
(single-use identity tokens, SDK-token auth, room membership). A stub stands in
for the Qiscus SDK inside the room, and qismo-api's `push_config` is a fake
answer. FCM token minting is replaced through a localhost-only seam
(`window.__HANDOFF_PUSH_TEST__`), and pushes are injected into the real service
workers (root and `/a/<app>/`) via CDP. No real Qiscus app, Firebase project,
FCM or Flash was exercised, so neither Firebase's default VAPID key nor a real
push subscription's unsubscribe was. Without Google Chrome, point `CHROME_PATH`
at a Chromium (e.g. Playwright's `Google Chrome for Testing`); its headless
focus emulation reports every page as focused, which makes one step of the
"full flow" test fail there (the open chat page suppresses the notification).

### Rebuilding the browser bundles

`src/client/*` is bundled into `public/js/push/` by `bun run build:client`. The
outputs are committed, like `qismo-full-v5.js`, and a test fails if they are
stale. `bun run icons` regenerates `public/img/pwa/`.

## OmniForm in the room (optional)

The room page can open an OmniForm link (`<form origin>/e/<token>`) in a bottom
sheet instead of a new tab, and shows the submitted answers as a table. It is the
same feature as multichannel-frontend PR #2464 and is **off by default**. Set these
Worker variables (bound by `alchemy.run.ts` when set in the deploying shell):

| Variable | Value |
| --- | --- |
| `OMNIFORM_WIDGET_ENABLED` | `true` to turn it on (`1`/`on`/`yes` also work) |
| `OMNIFORM_ALLOWED_ORIGINS` | comma-separated canonical https origins of the form host, e.g. `https://form.example.com`. Empty allows none; one malformed entry makes the widget allow none |

On Kubernetes, set the same two names as container env: `src/server.ts` passes
them to the app with the push keys.

The Worker writes them into `window.qiscusOmniForm` of
`/iframes/v5/:app_code/live-handover-room` before the SDK script loads. Submissions
reach the room through qismo-api (`POST /api/v2/internal/form/submissions`, BE PR
#2151); nothing else is needed here. The answers show in the same card as a WA
Flow reply (MCF PR #2466): long questions wrap above their answers.

## Develop and deploy

Prerequisites: Bun for dependency installation/typechecking, Node.js for the
Alchemy CLI, and a Cloudflare account configured for Alchemy.

```bash
bun install
bun run typecheck
bun test            # unit tests + headless Chrome e2e (skipped without Chrome)
node node_modules/.bin/alchemy dev
```

The local dev command prints the local Worker URL. To deploy to your own
Cloudflare account, first review the Alchemy plan, then deploy:

```bash
node node_modules/.bin/alchemy plan --detailed
node node_modules/.bin/alchemy deploy --yes --no-input
```

The existing deployment also uses `handoff.zroconf.web.id` as a sample alias.
Before deploying your own copy, replace that domain and zone in `alchemy.run.ts`
with a domain in a Cloudflare zone you control, or remove the `domain` property.
