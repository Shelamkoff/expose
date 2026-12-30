import { Thumbnails } from '../Thumbnails.js'
import { createFooterSpace } from '../footerSpace.js'

/**
 * Thumbnails plugin — thumbnail strip at the bottom.
 *
 * @param {object} [options]
 * @param {number} [options.width=60]
 * @param {number} [options.height=45]
 * @returns {import('../types').ExposePlugin}
 */
export function createThumbnails(options = {}) {
  /** @type {import('../types').PluginContext | null} */
  let ctx = null
  /** @type {Array<() => void>} */
  let unsubs = []
  /** @type {import('../Thumbnails.js').Thumbnails | null} */
  let thumbnails = null
  let footerSpace = null

  const width = options.width ?? 60
  const height = options.height ?? 45
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new RangeError('Expose thumbnail dimensions must be positive numbers')
  }

  return {
    name: 'thumbnails',

    install(context) {
      ctx = context

      unsubs.push(
        context.on('open', () => {
          const overlay = context.getOverlay()
          if (!overlay || !context.isOpen()) return

          const strip = new Thumbnails(
            {
              goTo: (index) => context.goTo(index),
              onResize: () => { if (thumbnails === strip) footerSpace?.update() },
            },
            { thumbnailWidth: width, thumbnailHeight: height, ownerDocument: overlay.ownerDocument },
          )
          thumbnails = strip
          strip.build(context.getSlides())
          if (thumbnails !== strip || !context.isOpen() || context.getOverlay() !== overlay) {
            strip.destroy()
            return
          }
          // Measure the selected thumbnail only after the strip is mounted.
          overlay.appendChild(strip.element)
          if (thumbnails === strip && context.isOpen() && context.getOverlay() === overlay) {
            footerSpace = createFooterSpace(overlay, strip.element, '--expose-thumbnail-space', { observe: false })
            strip.setActive(context.getIndex())
          }
        }),

        context.on('slide:change', ({ index, slide }) => {
          // An earlier listener can replace the collection and rebuild the strip.
          if (index !== context.getIndex() || slide !== context.getSlide()) return
          thumbnails?.setActive(index)
        }),

        context.on('slides:change', () => {
          const strip = thumbnails
          const context = ctx
          if (strip && context) {
            strip.build(context.getSlides())
            if (thumbnails === strip && ctx === context && context.isOpen()) {
              footerSpace?.update()
              strip.setActive(context.getIndex(), { preserveFocus: true })
            }
          }
        }),

        context.on('close', () => {
          footerSpace?.destroy()
          footerSpace = null
          thumbnails?.destroy()
          thumbnails = null
        }),
      )
    },

    destroy() {
      unsubs.forEach(fn => fn())
      unsubs = []
      footerSpace?.destroy()
      footerSpace = null
      thumbnails?.destroy()
      thumbnails = null
      ctx = null
    },
  }
}
