import { resolveType, extractUrl, safeImageSrcset, safeMediaUrl } from './utils.js'

const ownedCustomElements = new WeakSet()

function reportRenderFailure(error) {
  try {
    const result = console.error('Expose: render function failed', error)
    if (result === undefined) return
    const ignore = () => {}
    try {
      // Observe a native Promise in any realm without forwarding an ignored
      // fulfillment value. Ordinary thenables use native assimilation.
      Promise.prototype.then.call(result, ignore, ignore)
    } catch {
      void Promise.resolve(result).then(ignore, ignore)
    }
  } catch {
    // A host logger must not interrupt the render fallback.
  }
}

/**
 * Creates DOM elements for each slide type.
 * Handles image/video/iframe/render sources.
 */
export class SlideRenderer {
  /** @param {Document} [ownerDocument] */
  constructor(ownerDocument) { this.ownerDocument = ownerDocument }

  get document() { return this.ownerDocument ?? globalThis.document }

  /**
   * Create the slide content element.
   * @param {import('./types').SlideData} slide
   * @returns {{ element: HTMLElement, cleanup?: () => void }}
   */
  render(slide) {
    const type = resolveType(slide.src, this.document)

    switch (type) {
      case 'image': return this.#renderImage(slide)
      case 'video': return this.#renderVideo(slide)
      case 'iframe': return this.#renderIframe(slide)
      case 'render': return this.#renderCustom(slide)
      default: return this.#renderImage(slide)
    }
  }

  /**
   * Get the thumbnail URL for a slide.
   * Uses explicit thumb, falls back to auto-generation.
   * @param {import('./types').SlideData} slide
   * @returns {string | null}
   */
  getThumbUrl(slide) {
    if (slide.thumb) return safeMediaUrl(slide.thumb, 'image', this.document)

    const type = resolveType(slide.src, this.document)
    const url = extractUrl(slide.src)

    if (type === 'image' && url) return safeMediaUrl(url, 'image', this.document)
    if (type === 'video') {
      const src = slide.src
      if (typeof src === 'object' && src !== null && src.poster) return safeMediaUrl(src.poster, 'image', this.document)
    }

    return null
  }

  /**
   * Get the download URL for a slide.
   * @param {import('./types').SlideData} slide
   * @returns {string | null}
   */
  getDownloadUrl(slide) {
    if (!slide.download) return null
    if (typeof slide.download === 'string') return safeMediaUrl(slide.download, 'download', this.document)
    return safeMediaUrl(extractUrl(slide.src), 'download', this.document)
  }

  /**
   * @param {import('./types').SlideData} slide
   */
  #renderImage(slide) {
    const url = safeMediaUrl(extractUrl(slide.src), 'image', this.document)
    const el = this.document.createElement('div')
    el.className = 'expose__slide-content expose__slide-content--image'

    if (!url) return { element: el }

    const img = this.document.createElement('img')
    img.className = 'expose__image'
    img.src = url
    img.alt = slide.alt || ''
    img.draggable = false

    if (typeof slide.src === 'object' && slide.src !== null) {
      const srcset = safeImageSrcset(slide.src.srcset)
      if (srcset) img.srcset = srcset
      if (slide.src.sizes) img.sizes = slide.src.sizes
    }

    el.appendChild(img)
    return { element: el }
  }

  /**
   * @param {import('./types').SlideData} slide
   */
  #renderVideo(slide) {
    const src = slide.src
    const url = safeMediaUrl(extractUrl(src), 'video', this.document)
    const el = this.document.createElement('div')
    el.className = 'expose__slide-content expose__slide-content--video'

    if (!url) return { element: el }

    const video = this.document.createElement('video')
    video.className = 'expose__video'
    video.src = url
    video.controls = true
    video.playsInline = true
    video.preload = 'metadata'

    if (typeof src === 'object' && src !== null) {
      if (src.autoplay) video.dataset.exposeAutoplay = 'true'
      if (src.muted) video.muted = true
      if (src.loop) video.loop = true
      const poster = safeMediaUrl(src.poster, 'image', this.document)
      if (poster) video.poster = poster
    }

    el.appendChild(video)

    const cleanup = () => {
      video.pause()
      video.removeAttribute('src')
      video.load()
    }

    return { element: el, cleanup }
  }

  /**
   * @param {import('./types').SlideData} slide
   */
  #renderIframe(slide) {
    const src = slide.src
    const url = safeMediaUrl(extractUrl(src), 'iframe', this.document)
    const el = this.document.createElement('div')
    el.className = 'expose__slide-content expose__slide-content--iframe'

    if (!url) return { element: el }

    const iframe = this.document.createElement('iframe')
    iframe.className = 'expose__iframe'
    const title = typeof src === 'object' && src !== null ? src.title?.trim() : ''
    iframe.setAttribute('title', title || slide.alt?.trim() || slide.caption?.trim() || 'Embedded content')
    // Never load preloaded embeds until their slide becomes active.
    iframe.dataset.exposeSrc = url
    iframe.dataset.exposeActive = 'false'
    iframe.src = 'about:blank'
    iframe.setAttribute('frameborder', '0')
    iframe.setAttribute('allowfullscreen', '')

    if (typeof src === 'object' && src !== null) {
      if (src.allow) iframe.setAttribute('allow', src.allow)
      if (src.sandbox !== undefined) iframe.setAttribute('sandbox', src.sandbox)
    }

    el.appendChild(iframe)

    const cleanup = () => {
      iframe.src = 'about:blank'
    }

    return { element: el, cleanup }
  }

  /**
   * @param {import('./types').SlideData} slide
   */
  #renderCustom(slide) {
    const el = this.document.createElement('div')
    el.className = 'expose__slide-content expose__slide-content--custom'

    let cleanup
    try {
      const result = slide.src(this.document)
      const then = result?.then
      if (typeof then === 'function') {
        // Reject async renderers synchronously, but observe the captured
        // callback once, with its receiver, without propagating a discarded
        // fulfillment value or re-reading a getter-backed then.
        void Promise.resolve().then(() => {
          try { Reflect.apply(then, result, [() => {}, () => {}]) }
          catch { /* the unsupported async renderer is already reported */ }
        })
        throw new TypeError('Render function must return synchronously, not a Promise')
      }

      let child
      let destroy
      const isElement = value => {
        const view = value?.ownerDocument?.defaultView
        const Constructor = view?.HTMLElement ?? globalThis.HTMLElement
        if (typeof Constructor === 'function' && value instanceof Constructor) return true

        // Adoption changes the owning document but preserves the element's prototype.
        const prototype = (view?.Element ?? globalThis.Element)?.prototype
        const readNamespace = prototype && Object.getOwnPropertyDescriptor(prototype, 'namespaceURI')?.get
        try {
          return readNamespace?.call(value) === 'http://www.w3.org/1999/xhtml'
        } catch {
          return false
        }
      }
      if (isElement(result)) {
        child = result
      } else if (isElement(result?.element)) {
        child = result.element
        destroy = typeof result.destroy === 'function' ? () => result.destroy() : undefined
      } else {
        throw new TypeError('Render function must return an HTMLElement or { element, destroy? }')
      }

      // A shared live node cannot belong to two wrappers: appendChild would
      // silently steal it from the first owner. Only the admitted owner may
      // release the application resource.
      if (ownedCustomElements.has(child)) throw new TypeError('Render function returned an already owned HTMLElement')
      ownedCustomElements.add(child)
      let released = false
      cleanup = () => {
        if (released) return
        released = true
        try {
          return destroy?.()
        } finally {
          ownedCustomElements.delete(child)
        }
      }
      el.appendChild(child)
    } catch (e) {
      el.textContent = 'Render error'
      reportRenderFailure(e)
    }

    return { element: el, cleanup }
  }
}
