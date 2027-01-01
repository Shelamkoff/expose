// A plugin close handler, DOM teardown and another gallery's admission
// can overlap. Share the actual native exit without returning early to a
// caller that needs fullscreen to have really ended.
const exiting = new WeakMap()

export async function exitOverlayFullscreen(document, overlay) {
  if (!overlay) return
  const pending = exiting.get(overlay)
  if (pending) return pending
  if (document?.fullscreenElement !== overlay) return
  let resolve
  let reject
  const operation = new Promise((complete, fail) => { resolve = complete; reject = fail })
  exiting.set(overlay, operation)
  const clear = () => { if (exiting.get(overlay) === operation) exiting.delete(overlay) }
  operation.then(clear, clear)
  // Publish the shared operation before calling the native API so even
  // synchronous host reentry cannot issue a second exit for this overlay.
  try {
    Promise.resolve(document.exitFullscreen()).then(resolve, reject)
  } catch (error) {
    reject(error)
  }
  return operation
}

export function releaseFullscreen(document, overlay) {
  // Inactive documents and partial implementations may throw or reject.
  void exitOverlayFullscreen(document, overlay).catch(() => {})
}
