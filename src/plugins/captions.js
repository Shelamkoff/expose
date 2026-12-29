import { createFooterSpace } from '../footerSpace.js'

/**
 * Captions plugin — displays slide caption at the bottom.
 * @returns {import('../types').ExposePlugin}
 */
export function createCaptions() {
  /** @type {import('../types').PluginContext | null} */
  let ctx = null
  /** @type {Array<() => void>} */
  let unsubs = []
  /** @type {HTMLElement | null} */
  let captionEl = null
  let footerSpace = null

  function update() {
    if (!captionEl || !ctx) return
    const slide = ctx.getSlide()
    if (slide?.caption) {
      captionEl.textContent = slide.caption
      captionEl.style.display = ''
    } else {
      captionEl.style.display = 'none'
    }
    footerSpace?.update()
  }

  function removeCaption() {
    footerSpace?.destroy()
    footerSpace = null
    captionEl?.remove()
    captionEl = null
  }

  return {
    name: 'captions',

    install(context) {
      ctx = context

      unsubs.push(
        context.on('open', () => {
          const overlay = context.getOverlay()
          if (!overlay) return

          captionEl = (overlay.ownerDocument ?? globalThis.document).createElement('div')
          captionEl.className = 'expose__caption'
          overlay.appendChild(captionEl)
          footerSpace = createFooterSpace(overlay, captionEl, '--expose-caption-space')
          update()
        }),

        context.on('slide:change', update),

        context.on('close', removeCaption),
      )
    },

    destroy() {
      unsubs.forEach(fn => fn())
      unsubs = []
      removeCaption()
      ctx = null
    },
  }
}
