import { describe, expect, test } from "bun:test"
import { isStagingHost, scrub } from "./debugLog"

describe("isStagingHost", () => {
  test("staging widget, qismo staging lanes and the Handlify test app are staging", () => {
    for (const h of [
      "live-widget-staging.qiscus.com",
      "qismo-stag.qiscus.io",
      "qismo-stag2.qiscus.io",
      "live-widget-web-push.handlify.qiscus.io",
    ]) expect(isStagingHost(h)).toBe(true)
  })

  test("production and look-alike hosts are not staging", () => {
    for (const h of [
      "live-widget.qiscus.com",
      "omnichannel.qiscus.com",
      "multichannel.qiscus.com",
      "handlify.qiscus.io",
      "livechat-css-test.handlify.qiscus.io",
      "other-app.handlify.qiscus.io",
      "a.b.handlify.qiscus.io",
      "x.handlify.qiscus.io.evil.com",
      "live-widget-staging.qiscus.com.evil.com",
    ]) expect(isStagingHost(h)).toBe(false)
  })
})

describe("scrub", () => {
  test("bounds a long input before the e-mail regex runs", () => {
    const evil = "!".repeat(20_000) + "@" + "!".repeat(20_000)
    const start = performance.now()
    const out = scrub(evil)
    expect(performance.now() - start).toBeLessThan(100)
    expect(out.length).toBeLessThanOrEqual(400)
  })

  test("still masks e-mails and long tokens", () => {
    expect(scrub("hi a.b@c.de x")).toBe("hi <email> x")
    expect(scrub("t=" + "a".repeat(50))).toBe("t=…")
  })
})
