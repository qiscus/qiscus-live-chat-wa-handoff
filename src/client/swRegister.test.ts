import { describe, expect, test } from "bun:test"
import { registerWithUpdate, type SwContainerLike } from "./swRegister"

function fakeReg(update: () => unknown) {
  return { scope: "https://x.test/a/app1/", update } as unknown as ServiceWorkerRegistration
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe("registerWithUpdate", () => {
  test("re-checks the worker script right after register, with the same url and options", async () => {
    let updates = 0
    const calls: Array<[string, RegistrationOptions]> = []
    const reg = fakeReg(() => {
      updates++
      return Promise.resolve()
    })
    const container: SwContainerLike = {
      register: (url, options) => {
        calls.push([url, options])
        return Promise.resolve(reg)
      },
    }
    const got = await registerWithUpdate(container, "/a/app1/sw.js", { scope: "/a/app1/", updateViaCache: "none" })
    expect(got).toBe(reg)
    expect(calls).toEqual([["/a/app1/sw.js", { scope: "/a/app1/", updateViaCache: "none" }]])
    expect(updates).toBe(1)
  })

  test("a rejected update is logged and does not fail the registration", async () => {
    const logs: unknown[][] = []
    const reg = fakeReg(() => Promise.reject(new Error("offline")))
    const got = await registerWithUpdate({ register: () => Promise.resolve(reg) }, "/sw.js", { scope: "/" }, (...a) => logs.push(a))
    expect(got).toBe(reg)
    await tick()
    expect(logs).toEqual([["sw update check on register failed", reg.scope, "Error: offline"]])
  })

  test("an update that throws synchronously does not fail the registration", async () => {
    const logs: unknown[][] = []
    const reg = fakeReg(() => {
      throw new Error("boom")
    })
    const got = await registerWithUpdate({ register: () => Promise.resolve(reg) }, "/sw.js", { scope: "/" }, (...a) => logs.push(a))
    expect(got).toBe(reg)
    expect(logs).toEqual([["sw update check on register failed", reg.scope, "Error: boom"]])
  })

  test("the registration does not wait for a slow update", async () => {
    const reg = fakeReg(() => new Promise(() => {}))
    const got = await registerWithUpdate({ register: () => Promise.resolve(reg) }, "/sw.js", { scope: "/" })
    expect(got).toBe(reg)
  })

  test("a failed register is passed through and no update is attempted", async () => {
    let updates = 0
    const container: SwContainerLike = { register: () => Promise.reject(new Error("denied")) }
    await expect(registerWithUpdate(container, "/sw.js", { scope: "/" })).rejects.toThrow("denied")
    expect(updates).toBe(0)
  })
})
