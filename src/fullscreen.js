// A plugin close handler and DOM teardown can run before the browser
// updates fullscreenElement. Only issue one exit for that overlay at a time.
const exiting = new WeakSet()

export async function exitOverlayFullscreen(document, overlay) {
  if (!overlay || exiting.has(overlay) || document?.fullscreenElement !== overlay) return
  exiting.add(overlay)
  try {
    await document.exitFullscreen()
  } finally {
    exiting.delete(overlay)
  }
}

export function releaseFullscreen(document, overlay) {
  // Inactive documents and partial implementations may throw or reject.
  void exitOverlayFullscreen(document, overlay).catch(() => {})
}
