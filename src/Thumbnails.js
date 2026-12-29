import { SlideRenderer } from './SlideRenderer.js'

/**
 * Thumbnail strip at the bottom of the gallery.
 * Supports click navigation and auto-scroll to active item.
 */
export class Thumbnails {
  /** @type {{ goTo(index: number): void, onResize?(): void }} */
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
  /** @type {ResizeObserver | null} */
  #resizeObserver = null
  #viewportWidth = 0
  #activeVisible = false

  #onScroll = () => {
    // Resize-induced scrolling must not overwrite the old visibility before
    // the ResizeObserver has handled the new strip width.
    if (this.#el.getBoundingClientRect().width === this.#viewportWidth) {
      this.#activeVisible = this.#isVisible(this.#thumbs[this.#activeIndex])
    }
  }


  #onFocus = () => {
    const observer = this.#resizeObserver
    const width = this.#el.getBoundingClientRect().width
    if (!observer || width === this.#viewportWidth) return
    // Focus can occur between two layout sizes before ResizeObserver delivers
    // either one. Capture that actual wider/narrower layout and reobserve so
    // a final size equal to the old observation still produces a notification.
    this.#viewportWidth = width
    this.#activeVisible = this.#isVisible(this.#thumbs[this.#activeIndex])
    observer.unobserve(this.#el)
    if (this.#resizeObserver === observer) observer.observe(this.#el)
  }

  /**
   * @param {{ goTo(index: number): void, onResize?(): void }} callbacks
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
   * @param {{ preserveFocus?: boolean }} [options]
   */
  setActive(index, { preserveFocus = false } = {}) {
    if (this.#activeIndex >= 0 && this.#activeIndex < this.#thumbs.length) {
      this.#thumbs[this.#activeIndex].classList.remove('expose__thumb--active')
      this.#thumbs[this.#activeIndex].removeAttribute('aria-current')
    }

    this.#activeIndex = index

    if (index >= 0 && index < this.#thumbs.length) {
      this.#thumbs[index].classList.add('expose__thumb--active')
      this.#thumbs[index].setAttribute('aria-current', 'true')
      const thumb = this.#thumbs[index]
      const focused = preserveFocus
        ? this.#thumbs.find(item => item === this.#el.ownerDocument.activeElement)
        : undefined
      // A rebuilt strip must reveal the focused destination even if a
      // different slide is selected. Explicit navigation keeps active reveal.
      const target = focused ?? thumb
      this.#scrollToThumb(target, !!focused)
      if (this.#thumbs[index] !== thumb || this.#activeIndex !== index) return
      this.#observeResize()
      this.#viewportWidth = this.#el.getBoundingClientRect().width
      // Scroll events subsequently track deliberate movement away from active.
      this.#activeVisible = target === thumb || this.#isVisible(thumb)
    } else {
      this.#activeVisible = false
    }
  }

  destroy() {
    this.#resizeObserver?.disconnect()
    this.#resizeObserver = null
    this.#el.removeEventListener('scroll', this.#onScroll)
    this.#el.removeEventListener('focusin', this.#onFocus)
    this.#viewportWidth = 0
    this.#activeVisible = false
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

  #observeResize() {
    if (this.#resizeObserver || !this.#el.isConnected) return
    const Observer = this.#el.ownerDocument.defaultView?.ResizeObserver
    if (typeof Observer !== 'function') return
    const observer = new Observer(() => {
      if (this.#resizeObserver !== observer || !this.#el.isConnected) return
      // Footer height may change even if the horizontal viewport did not.
      this.#callbacks.onResize?.()
      if (this.#resizeObserver !== observer || !this.#el.isConnected) return
      const width = this.#el.getBoundingClientRect().width
      if (width === this.#viewportWidth) return
      this.#viewportWidth = width
      const active = this.#thumbs[this.#activeIndex]
      const focus = this.#el.ownerDocument.activeElement
      const focused = this.#thumbs.find(thumb => thumb === focus)
      const target = focused ?? (this.#activeVisible ? active : null)
      if (target && !this.#isVisible(target)) this.#scrollToThumb(target)
      if (this.#resizeObserver !== observer) return
      this.#activeVisible = target === active || this.#isVisible(active)
    })
    this.#resizeObserver = observer
    this.#el.addEventListener('scroll', this.#onScroll, { passive: true })
    this.#el.addEventListener('focusin', this.#onFocus)
    try {
      observer.observe(this.#el)
    } catch (error) {
      observer.disconnect()
      this.#resizeObserver = null
      this.#el.removeEventListener('scroll', this.#onScroll)
      this.#el.removeEventListener('focusin', this.#onFocus)
      throw error
    }
  }

  /** @param {HTMLElement | undefined | null} thumb */
  #isVisible(thumb) {
    if (!thumb) return false
    const outer = this.#el.getBoundingClientRect(), inner = thumb.getBoundingClientRect()
    if (inner.width > outer.width) {
      const center = inner.left + inner.width / 2
      return center >= outer.left && center <= outer.right
    }
    return inner.left >= outer.left - 1 && inner.right <= outer.right + 1
  }

  /**
   * @param {HTMLElement} thumb
   * @param {boolean} instant
   */
  #scrollToThumb(thumb, instant = false) {
    const trackRect = this.#el.getBoundingClientRect()
    const thumbRect = thumb.getBoundingClientRect()

    const thumbCenter = thumbRect.left + thumbRect.width / 2
    const trackCenter = trackRect.left + trackRect.width / 2
    const offset = thumbCenter - trackCenter

    const reduced = this.#el.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    this.#el.scrollBy({ left: offset, behavior: instant || reduced ? 'instant' : 'smooth' })
  }
}
