import { describe, expect, test } from "bun:test"
import { PUSH_ERROR_CODES as C, pushErrorCode } from "./errorCodes"

describe("pushErrorCode", () => {
  test("FCM stages each get their own code", () => {
    expect(pushErrorCode("fcm", "PushStageError: messaging — Error: messaging-unsupported")).toBe(C.FCM_MESSAGING)
    expect(pushErrorCode("fcm", "PushStageError: installations — FirebaseError: x")).toBe(C.FCM_INSTALLATIONS)
    // iOS Simulator, Home Screen app, permission granted: subscribe() refused
    expect(pushErrorCode("fcm", "PushStageError: token — NotAllowedError: User denied push permission")).toBe(C.FCM_TOKEN)
  })
  test("blocked googleapis wins over the stage", () => {
    expect(pushErrorCode("fcm", "PushStageError: installations (retried, googleapis unreachable) — TypeError: Load failed")).toBe(C.FCM_BLOCKED)
  })
  test("other FCM failures", () => {
    expect(pushErrorCode("fcm", "AbortError: Registration failed - push service error")).toBe(C.FCM_OTHER)
    expect(pushErrorCode("fcm")).toBe(C.FCM_OTHER)
  })
  test("registration failures", () => {
    expect(pushErrorCode("invalid-token")).toBe(C.REGISTER_INVALID_TOKEN)
    expect(pushErrorCode("invalid-sdk-host")).toBe(C.REGISTER_INVALID_SDK_HOST)
    expect(pushErrorCode("network")).toBe(C.REGISTER_NETWORK)
    expect(pushErrorCode("http-401")).toBe(C.REGISTER_UNAUTHORIZED)
    expect(pushErrorCode("http-403")).toBe(C.REGISTER_UNAUTHORIZED)
    expect(pushErrorCode("http-500")).toBe(C.REGISTER_HTTP)
    expect(pushErrorCode("register")).toBe(C.REGISTER_HTTP)
  })
  test("unknown", () => {
    expect(pushErrorCode("something-new")).toBe(C.UNKNOWN)
  })
  test("codes are unique", () => {
    const v = Object.values(C)
    expect(new Set(v).size).toBe(v.length)
  })
})
