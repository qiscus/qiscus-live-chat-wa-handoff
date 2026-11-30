/**
 * Numeric codes for push opt-in failures, shown to the customer as
 * "Kode: <n>". The customer only needs something short to quote to support;
 * the technical reason stays in the console (`[handoff-push] error`).
 *
 * The list is documented in README.md ("Push error codes"). Never renumber
 * or reuse a code: QA reports and support tickets refer to them.
 */
export const PUSH_ERROR_CODES = {
  /** FCM: firebase/messaging is not supported in this browser (stage "messaging"). */
  FCM_MESSAGING: 1001,
  /** FCM: creating the Firebase Installation failed (stage "installations"). */
  FCM_INSTALLATIONS: 1002,
  /** FCM: the browser refused the push subscription (stage "token"), e.g. iOS Simulator. */
  FCM_TOKEN: 1003,
  /** FCM: googleapis unreachable after a retry: content blocker, DNS filter or VPN. */
  FCM_BLOCKED: 1004,
  /** FCM: any other token minting failure. */
  FCM_OTHER: 1099,
  /** Registration: the FCM token had an unexpected format. */
  REGISTER_INVALID_TOKEN: 2001,
  /** Registration: the SDK host is not in the allowed list (origins.ts). */
  REGISTER_INVALID_SDK_HOST: 2002,
  /** Registration: network error calling set_user_device_token. */
  REGISTER_NETWORK: 2003,
  /** Registration: set_user_device_token answered 401/403 (SDK login rejected). */
  REGISTER_UNAUTHORIZED: 2004,
  /** Registration: set_user_device_token answered another non-2xx status. */
  REGISTER_HTTP: 2005,
  /** Anything not listed above. */
  UNKNOWN: 9999,
} as const

export type PushErrorCode = (typeof PUSH_ERROR_CODES)[keyof typeof PUSH_ERROR_CODES]

const FCM_STAGES: Record<string, PushErrorCode> = {
  messaging: PUSH_ERROR_CODES.FCM_MESSAGING,
  installations: PUSH_ERROR_CODES.FCM_INSTALLATIONS,
  token: PUSH_ERROR_CODES.FCM_TOKEN,
}

/** True when the device blocks Google's push endpoints (content blocker, DNS filter). */
export function isBlocked(reason: string, detail?: string): boolean {
  return reason === "fcm" && !!detail?.includes("googleapis unreachable")
}

/** Maps a controller error state ({reason, detail}) to its numeric code. */
export function pushErrorCode(reason: string, detail?: string): PushErrorCode {
  if (reason === "fcm") {
    if (isBlocked(reason, detail)) return PUSH_ERROR_CODES.FCM_BLOCKED
    const stage = /PushStageError: (\w+)/.exec(detail ?? "")?.[1]
    return (stage && FCM_STAGES[stage]) || PUSH_ERROR_CODES.FCM_OTHER
  }
  if (reason === "invalid-token") return PUSH_ERROR_CODES.REGISTER_INVALID_TOKEN
  if (reason === "invalid-sdk-host") return PUSH_ERROR_CODES.REGISTER_INVALID_SDK_HOST
  if (reason === "network") return PUSH_ERROR_CODES.REGISTER_NETWORK
  if (reason === "http-401" || reason === "http-403") return PUSH_ERROR_CODES.REGISTER_UNAUTHORIZED
  if (/^http-\d+$/.test(reason) || reason === "register") return PUSH_ERROR_CODES.REGISTER_HTTP
  return PUSH_ERROR_CODES.UNKNOWN
}
