import { SlideRenderer } from './SlideRenderer.js'

/**
 * Thumbnail strip at the bottom of the gallery.
 * Supports click navigation and auto-scroll to active item.
 */
export class Thumbnails {
  /** @type {{ goTo(index: number): void }} */
  #callbacks

  /** @type {HTMLElement} */
  #el

  /** @type {HTMLElement} */
  #track

  /** @type {HTMLElement[]} */
  #thumbs = []

  /** @type {import('./types').SlideData[]} */
  #slides = []

  /** @type {number} */
  #activeIndex = -1

  /** @type {number} */
  #width

  /** @type {number} */
  #height

  /** @type {SlideRenderer} */
  #renderer

  /** @type {AbortController | null} */
  #listenerController = null

  /**
   * @param {{ goTo(index: number): void }} callbacks
   * @param {{ thumbnailWidth?: number, thumbnailHeight?: number, ownerDocument?: Document }} options
   */
  constructor(callbacks, options) {
    this.#callbacks = callbacks
    this.#width = options.thumbnailWidth ?? 60
    this.#height = options.thumbnailHeight ?? 45
    if (!Number.isFinite(this.#width) || this.#width <= 0
      || !Number.isFinite(this.#height) || this.#height <= 0) {
      throw new RangeError('Thumbnail dimensions must be positive finite numbers')
    }
    const document = options.ownerDocument ?? globalThis.document
    this.#renderer = new SlideRenderer(document)

    this.#el = document.createElement('div')
    this.#el.className = 'expose__thumbnails'

    this.#track = document.createElement('div')
    this.#track.className = 'expose__thumbnails-track'
    this.#el.appendChild(this.#track)
  }

  /** @returns {HTMLElement} */
  get element() { return this.#el }

  /**
   * Build thumbnails for all slides.
   * @param {import('./types').SlideData[]} slides
   */
  build(slides) {
    if (!Array.isArray(slides)) throw new TypeError('Thumbnails: slides must be an array')
    const document = this.#el.ownerDocument
    const focused = document.activeElement
    const focusedIndex = this.#thumbs.indexOf(focused)
    const focusedSlide = this.#slides[focusedIndex]
    let nextFocus = focusedIndex >= 0 ? slides.indexOf(focusedSlide) : -1
    // Keep an identical occurrence at its current position where possible.
    // If the focused item was deleted, prefer the nearest surviving position.
    if (focusedIndex >= 0 && (slides[focusedIndex] === focusedSlide || nextFocus < 0)) {
      nextFocus = Math.min(focusedIndex, slides.length - 1)
    }
    this.#slides = [...slides]
    this.#listenerController?.abort()
    this.#listenerController = new (this.#el.ownerDocument?.defaultView?.AbortController ?? AbortController)()
    this.#track.replaceChildren()
    this.#thumbs = []
    this.#activeIndex = -1

    for (let i = 0; i < slides.length; i++) {
      const thumb = this.#createThumb(slides[i], i)
      this.#thumbs.push(thumb)
      this.#track.appendChild(thumb)
    }

    // Removing the focused button ordinarily moves focus to the document
    // body. Do not steal it if an application callback chose another target.
    if (focusedIndex >= 0 && (document.activeElement === focused || document.activeElement === document.body)) {
      this.#thumbs[nextFocus]?.focus({ preventScroll: true })
    }
  }

  /**
   * Set the active thumbnail.
   * @param {number} index
   */
  setActive(index) {
    if (this.#activeIndex >= 0 && this.#activeIndex < this.#thumbs.length) {
      this.#thumbs[this.#activeIndex].classList.remove('expose__thumb--active')
      this.#thumbs[this.#activeIndex].removeAttribute('aria-current')
    }

    this.#activeIndex = index

    if (index >= 0 && index < this.#thumbs.length) {
      this.#thumbs[index].classList.add('expose__thumb--active')
      this.#thumbs[index].setAttribute('aria-current', 'true')
      this.#scrollToActive()
    }
  }

  destroy() {
    this.#listenerController?.abort()
    this.#listenerController = null
    this.#track.replaceChildren()
    this.#thumbs = []
    this.#slides = []
    this.#activeIndex = -1
  }

  /**
   * @param {import('./types').SlideData} slide
   * @param {number} index
   * @returns {HTMLElement}
   */
  #createThumb(slide, index) {
    const el = this.#el.ownerDocument.createElement('button')
    el.type = 'button'
    el.className = 'expose__thumb'
    el.setAttribute('aria-label', `Go to slide ${index + 1}`)
    el.style.width = this.#width + 'px'
    el.style.height = this.#height + 'px'

    const thumbUrl = this.#renderer.getThumbUrl(slide)

    if (thumbUrl) {
      const safeUrl = thumbUrl
        .replaceAll('\\', '\\\\')
        .replaceAll('"', '\\"')
        .replace(/[\r\n]/g, '')
      el.style.backgroundImage = `url("${safeUrl}")`
      el.style.backgroundSize = 'cover'
      el.style.backgroundPosition = 'center'
    } else {
      el.classList.add('expose__thumb--placeholder')
    }

    el.addEventListener('click', (e) => {
      e.stopPropagation()
      this.#callbacks.goTo(index)
    }, { signal: this.#listenerController?.signal })

    return el
  }

  #scrollToActive() {
    const thumb = this.#thumbs[this.#activeIndex]
    if (!thumb) return

    const trackRect = this.#el.getBoundingClientRect()
    const thumbRect = thumb.getBoundingClientRect()

    const thumbCenter = thumbRect.left + thumbRect.width / 2
    const trackCenter = trackRect.left + trackRect.width / 2
    const offset = thumbCenter - trackCenter

    const reduced = this.#el.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    this.#el.scrollBy({ left: offset, behavior: reduced ? 'instant' : 'smooth' })
  }
}
