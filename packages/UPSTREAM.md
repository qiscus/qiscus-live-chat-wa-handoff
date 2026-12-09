# Forked sources

The handoff page bundles two front-end projects that originally live in
`multichannel-frontend` (MCF, Bitbucket `qiscus/multichannel-frontend`). They are
copied here so the handoff widget builds and deploys without MCF.

| Package | Output used here | MCF path | Forked from |
| --- | --- | --- | --- |
| `qiscus-ui-vue` 3.2.12 | `public/js/qiscus-sdk.<v>.js(.map)`, `public/css/qiscus-sdk.<v>.css` | `qiscus-ui-vue/` | `e33d0a9a2` (master, 2026-10-22) |
| `qismo-widget` | `public/js/qismo-full-v5.js(.map)` | `qismo-widget/` | `e33d0a9a2` (master, 2026-10-22) |

At the fork commit, a build of either package here is byte-identical to the
artefact MCF commits in its own `public/` (`qiscus-sdk.3.2.12.js/.css`,
`qismo-full-v5.js`).

Removed from the copy: `qiscus-ui-vue/screenshots/` and `qiscus-ui-vue/.claude/`.
Nothing else was changed.

## Rules

- From the fork commit on, handoff changes to these packages are made here.
  MCF keeps its own copy for the general widget (`qismo-v5.js`), so the two
  copies diverge.
- Fixes that land in MCF (for example security fixes) are NOT picked up
  automatically. Port them by hand and add a row to the log below.
- Build with `bun run build:vendor` (see `scripts/build-vendor.ts`). It runs the
  packages' own build scripts unchanged under Node 16.15.1 (`.nvmrc`) and
  copies only the files above into `public/`.

## Port log

| Date | MCF commit | What |
| --- | --- | --- |
| 2026-10-22 | `e33d0a9a2` | Initial fork (includes PR #2436, qiscus-sdk 3.2.10–3.2.12, iOS composer fixes). |
| 2026-10-23 | — | Scrubbed demo credentials versus upstream. Deleted unreferenced `qiscus-ui-vue/indexOLD.html` (SDK `setUser` logins). In the remaining demo pages and docs, replaced `@qiscus.com` user ids, literal user keys, the ads-tracker secret, assistant authorization values, and identity-token samples with placeholders (`user@example.com`, `YOUR_USER_KEY`, `YOUR_SECRET_TOKEN`, `YOUR_AUTHORIZATION`, `YOUR_IDENTITY_TOKEN`). History was not rewritten, so the fork commit still has the old text. |
| 2026-10-26 | `1b09dca09` (PR #2448 `fix/widget-interactive-button-wrap`, not merged in MCF) | Buttons-message wordwrap: `CommentButtons.vue` uses `min-height 48px`, padding, `line-height 20px`, `white-space pre-wrap`, `overflow-wrap anywhere` so long labels grow the row instead of overlapping. Ported the source change and `test/comment-buttons-wrap.test.js` + `helpers/sfc.js`; `public/css` and `public/js` rebuilt, not copied. NOT ported: MCF `3.2.12.css`/`3.2.13.css` artefacts and `comment-buttons-artifacts.test.js` (they read MCF Blade templates). Other components (`CommentInteractive`, `CommentCtaInteractive`, `CommentFlowInteractive`, `CommentButtonQuickReply`, carousels) untouched and unchecked. |
| 2026-11-06 | `feat/livechat-omniform-embed` (MCF PR #2464, not merged) | OmniForm embed in the room: `lib/omniForm.js`, `OmniFormSheet.vue`, `CommentOmniFormAnswer.vue`, and the `App.vue` / `ChatWindow.vue` / `Comment.vue` / `CommentList.vue` changes, with their tests. Version stays `3.2.12` (MCF bumps to 3.2.15; the file name here is referenced by `sw.js`, the room page and tests). Blade config partial replaced by `src/omniform-config.ts` + injection in `src/worker.ts`; the Blade test became a check on `live-handover-room.html`. NOT ported: MCF `comment-buttons-artifacts.test.js`, the other v5 pages. `public/js|css` rebuilt with `bun run build:vendor`; `qismo-full-v5.js` is byte-identical. |
| 2026-11-10 | `4b8ff7206` (MCF PR #2466, merged) | OmniForm answer card: `CommentOmniFormAnswer.vue` reuses the WA Flow reply markup/classes (`qcw-flow-response`, `flow-response-container`, `flow-response-detail`) and wraps long questions above their answers; `maskValues` follows `core.UI.maskFlowResponse` (off in the room); `Comment.vue` masks a malformed `omniform` reply when masking is on and stops treating an answer with uploads as an image message. Ported with tests `omniform-answer-{flow-parity,layout,stack}.test.js`. NOT ported: MCF `public/*3.2.15*` artefacts; `public/js|css` rebuilt with `bun run build:vendor`. |
| 2026-11-10 | — (handoff-only, no MCF counterpart) | `qismo-widget` `FullWidget.svelte`: the `sdkBaseUrl` option (set by `src/client/page.ts`, already allowlisted there) is passed to the room as `sdk_base_url`, so a region with its own SDK host (MY: `api-my.qiscus.com`) logs in there. `Object.assign` instead of spread (Svelte 3.17 parser). `public/js/qismo-full-v5.js` rebuilt, not copied. |
| 2026-11-26 | `7023fcc` (MCF branch `chore/qiscus-sdk-core-2.17.0`) | `qiscus-ui-vue`: `qiscus-sdk-core` `^2.16.8` → `^2.17.0` (resolves 2.17.0): authenticated MQTT via `GET api/v2/sdk/mqtt_config` (Security Finding #243), plus the 2.16.9 sync-policy and realtime-LB fixes. `build/webpack.prod.conf.js` gets `compress.collapse_vars: false` because uglify-es 3.3.10 crashes (`sym.definition is not a function`) on the 2.17.0 `min.js`. Version stays `3.2.12`. `public/js/qiscus-sdk.3.2.12.js(.map)` rebuilt with `bun run build:vendor`, not copied; per the source map only the embedded sdk-core module changed. |
| 2026-12-07 | `dd16a9b57`, `ede934cfa`, `e4d315f8a`, `1a9cb2c24`, `9bf5ebb4e` (MCF PR #2500 `hermes/s1796369626.118259-widget-text-formatting`, approved at `1a9cb2c24`, not merged; synced up to `9bf5ebb4e`) | WhatsApp-style `*bold*` `_italic_` `~strike~` ```` ```mono``` ```` in chat bubbles, plus block markers `- item` / `* item` (bullets), `1. item` (numbering) and `> quote` (handoff-and-MCF addition on top of #2500, ported together with it): `lib/textFormatting.js` (new), `lib/textparser.js` (`escapeText` turns `"` into `&quot;` so a URL cannot break out of `href`; link patterns stop at `<`, `youtubeLink` `[^\s<]*?`, `parseOtpButton` keeps list/quote tags), `test/helpers/esm.js` (`stage-2` preset so the class-property parser loads), `CommentRender.vue`, `CommentList.vue` (inline and list/quote styles), test `text-formatting.test.js`. Version stays `3.2.12` (MCF bumps to 3.2.20; the file name here is referenced by `sw.js`, the room page and tests). Handoff-only: `origins.ts`/`page.ts` accept `sdk-api-stag<N>` (N max 2 digits) only with `baseUrl` `qismo-stag<N>`. Known cosmetic nit shared with MCF: an OTP link right before `<ol start=N>` leaves a stray `start=N>` text. NOT ported: MCF Blade templates, `package.json` bump, `comment-buttons-artifacts` / `omniform-components` test edits and `public/*3.2.20*` artefacts. `public/js|css` rebuilt with `bun run build:vendor`; `qismo-full-v5.js` unchanged. |
