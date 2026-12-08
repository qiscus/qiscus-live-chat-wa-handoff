/**
 * Register a service worker and immediately ask the browser to re-check its
 * script.
 *
 * `register()` with the same script URL and scope as an existing registration
 * resolves to that registration WITHOUT fetching the script again. The root
 * worker still gets refreshed by navigations inside its scope, but a per-app
 * worker (`/a/<app>/`) controls no page, so nothing ever navigates there: a
 * deployed sw.js only reached it after a push event or the browser's 24h check,
 * and the first push after a deploy ran the old code. Calling `update()` right
 * after `register()` makes every page load pick up a changed worker (sw.js does
 * skipWaiting + clients.claim, so it takes over by itself).
 *
 * The update runs in the background: a failed or slow check must never block
 * or fail the registration the caller is waiting for.
 */
export interface SwContainerLike {
  register(url: string, options: RegistrationOptions): Promise<ServiceWorkerRegistration>
}

export function registerWithUpdate(
  container: SwContainerLike,
  url: string,
  options: RegistrationOptions,
  log: (...args: unknown[]) => void = () => {},
): Promise<ServiceWorkerRegistration> {
  return container.register(url, options).then((reg) => {
    try {
      void Promise.resolve(reg.update())
        .then(() => log("sw update check on register done", reg.scope))
        .catch((e) => log("sw update check on register failed", reg.scope, String(e)))
    } catch (e) {
      log("sw update check on register failed", reg.scope, String(e))
    }
    return reg
  })
}
