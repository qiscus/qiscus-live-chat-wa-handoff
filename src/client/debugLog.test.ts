import { describe, expect, test } from "bun:test"
import { isStagingHost } from "./debugLog"

describe("isStagingHost", () => {
  test("staging widget, qismo staging lanes and Handlify test apps are staging", () => {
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
      "a.b.handlify.qiscus.io",
      "x.handlify.qiscus.io.evil.com",
      "live-widget-staging.qiscus.com.evil.com",
    ]) expect(isStagingHost(h)).toBe(false)
  })
})
