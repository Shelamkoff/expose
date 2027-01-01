import { svgIcon } from '../toolbarIcons.js'
import { exitOverlayFullscreen, releaseFullscreen } from '../fullscreen.js'
const ICON = svgIcon([["path",{"d":"M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3"}]], 20, false)

/**
 * Fullscreen plugin — toggle fullscreen mode.
 * @returns {import('../types').ExposePlugin}
 */
export function createFullscreen() {
  /** @type {import('../types').PluginContext | null} */
  let ctx = null
  /** @type {Array<() => void>} */
  let unsubs = []

  async function toggle() {
    const owner = ctx
    if (!owner?.isOpen()) return
    const overlay = owner.getOverlay()
    if (!overlay) return
    const ownsOverlay = () => ctx === owner && owner.isOpen() && owner.getOverlay() === overlay
    const document = overlay.ownerDocument ?? globalThis.document

    try {
      if (document.fullscreenElement === overlay) {
        await exitOverlayFullscreen(document, overlay)
      } else {
        if (document.fullscreenElement) {
          await document.exitFullscreen()
          if (!ownsOverlay()) return
          // The browser may have handed fullscreen to another element while we waited.
          if (document.fullscreenElement) return
        }
        await overlay.requestFullscreen()
        // Close or destruction may have run before the browser granted
        // fullscreen. Never exit a replacement overlay's fullscreen session.
        if (!ownsOverlay()) {
          await exitOverlayFullscreen(document, overlay)
        }
      }
    } catch (error) {
      console.error('Expose: fullscreen request failed', error)
    }
  }

  return {
    name: 'fullscreen',

    install(context) {
      ctx = context
      const document = context.options?.ownerDocument ?? globalThis.document

      context.toolbar.add({
        name: 'fullscreen',
        icon: ICON,
        title: 'Fullscreen',
        onClick: () => toggle(),
      })

      unsubs.push(
        context.on('fullscreen:toggle', () => toggle()),

        context.on('close', () => {
          releaseFullscreen(document, context.getOverlay())
        }),
      )

      const onFullscreenChange = () => {
        const overlay = context.getOverlay()
        context.emit('fullscreen:change', { active: Boolean(overlay && document?.fullscreenElement === overlay) })
      }
      document?.addEventListener('fullscreenchange', onFullscreenChange)
      unsubs.push(() => document?.removeEventListener('fullscreenchange', onFullscreenChange))
    },

    destroy() {
      unsubs.forEach(fn => fn())
      unsubs = []
      ctx?.toolbar.remove('fullscreen')
      ctx = null
    },

    toggle,
  }
}
