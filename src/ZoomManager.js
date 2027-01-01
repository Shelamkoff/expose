import { clamp } from './utils.js'

/**
 * Zoom, pan, and pinch handler for image slides.
 * - Wheel: zoom in/out from cursor position
 * - Pinch: two-finger zoom from center of touches
 * - Pan: drag when zoomed in (scale > 1)
 * - Double-click: toggle between 1x and 2x
 * Resets on slide change.
 */
export class ZoomManager {
  /** @type {{ emit(event: string, data?: any): void }} */
  #emitter

  /** @type {HTMLElement | null} */
  #container = null

  /** @type {HTMLElement | null} */
  #target = null

  /** @type {ResizeObserver | null} */
  #resizeObserver = null

  /** @type {number} */
  #scale = 1

  /** @type {number} */
  #translateX = 0

  /** @type {number} */
  #translateY = 0

  /** @type {number} */
  #minScale

  /** @type {number} */
  #maxScale

  /** @type {number} */
  #step

  /* ── Pan state ── */
  /** @type {boolean} */
  #isPanning = false

  /** @type {number} */
  #panStartX = 0

  /** @type {number} */
  #panStartY = 0

  /** @type {number} */
  #panStartTX = 0

  /** @type {number} */
  #panStartTY = 0

  /* ── Pinch state ── */
  /** @type {Map<number, PointerEvent>} */
  #pointers = new Map()

  /** @type {number} */
  #pinchStartDist = 0

  /** @type {number} */
  #pinchStartScale = 1

  /* ── Bound handlers ── */
  #onWheel
  #onPointerDown
  #onPointerMove
  #onPointerUp
  #onDoubleClick
  #onTransformSettled

  /**
   * @param {{ emit(event: string, data?: any): void }} emitter
   * @param {{ zoomMin?: number, zoomMax?: number, zoomStep?: number }} options
   */
  constructor(emitter, options) {
    this.#emitter = emitter
    this.#minScale = options.zoomMin ?? 1
    this.#maxScale = options.zoomMax ?? 4
    this.#step = options.zoomStep ?? 0.5
    if (!Number.isFinite(this.#minScale) || !Number.isFinite(this.#maxScale)
      || !Number.isFinite(this.#step) || this.#minScale < 1
      || this.#maxScale < this.#minScale || this.#step <= 0) {
      throw new RangeError('Zoom options must satisfy 1 <= zoomMin <= zoomMax and zoomStep > 0')
    }
    this.#scale = this.#minScale

    this.#onWheel = (e) => this.#handleWheel(e)
    this.#onPointerDown = (e) => this.#handlePointerDown(e)
    this.#onPointerMove = (e) => this.#handlePointerMove(e)
    this.#onPointerUp = (e) => this.#handlePointerUp(e)
    this.#onDoubleClick = (e) => this.#handleDoubleClick(e)
    this.#onTransformSettled = (e) => {
      if (e.propertyName === 'transform' && e.target === this.#container?.querySelector('.expose__slide-transform')) {
        this.refreshTransformBounds()
      }
    }
  }

  /**
   * Attach zoom to a slide container.
   * @param {HTMLElement} container — the .expose__slide element
   */
  attach(container) {
    this.detach()
    this.#container = container
    this.#target = container.querySelector('.expose__image')

    if (!this.#target) return

    this.#container.addEventListener('wheel', this.#onWheel, { passive: false })
    this.#container.addEventListener('pointerdown', this.#onPointerDown)
    this.#container.addEventListener('pointermove', this.#onPointerMove)
    this.#container.addEventListener('pointerup', this.#onPointerUp)
    this.#container.addEventListener('lostpointercapture', this.#onPointerUp)
    this.#container.addEventListener('pointercancel', this.#onPointerUp)
    this.#container.addEventListener('dblclick', this.#onDoubleClick)
    this.#container.addEventListener('transitionend', this.#onTransformSettled)
    this.#container.addEventListener('transitioncancel', this.#onTransformSettled)

    this.#container.style.touchAction = 'none'
    this.#applyTransform()
    this.#syncSwipeOwnership()
    this.#observeResize(container, this.#target)
  }

  detach() {
    const observer = this.#resizeObserver
    this.#resizeObserver = null
    observer?.disconnect()
    if (!this.#container) return
    this.#releasePointers()

    this.#container.removeEventListener('wheel', this.#onWheel)
    this.#container.removeEventListener('pointerdown', this.#onPointerDown)
    this.#container.removeEventListener('pointermove', this.#onPointerMove)
    this.#container.removeEventListener('pointerup', this.#onPointerUp)
    this.#container.removeEventListener('lostpointercapture', this.#onPointerUp)
    this.#container.removeEventListener('pointercancel', this.#onPointerUp)
    this.#container.removeEventListener('dblclick', this.#onDoubleClick)
    this.#container.removeEventListener('transitionend', this.#onTransformSettled)
    this.#container.removeEventListener('transitioncancel', this.#onTransformSettled)

    this.#container.style.touchAction = ''
    this.#container = null
    this.#target = null
    this.#pointers.clear()
    this.#isPanning = false
    this.#syncSwipeOwnership()
  }

  reset() {
    this.#releasePointers()
    this.#scale = this.#minScale
    this.#translateX = 0
    this.#translateY = 0
    this.#isPanning = false
    this.#pointers.clear()
    this.#applyTransform()
    this.#syncSwipeOwnership()
  }

  /** Reconcile pan after a built-in rotation or reflection settles. */
  refreshTransformBounds() {
    const container = this.#container, target = this.#target
    if (!container || !target || container.isConnected === false || target.isConnected === false ||
        target.offsetWidth <= 0 || target.offsetHeight <= 0) return
    const inverse = this.#inverseParentTransform()
    const wrapper = container.querySelector('.expose__slide-transform')
    // A transform event may arrive at the start of a CSS transition, or
    // while a newer transition replaces a canceled one. Do not clamp a
    // valid pan against a transient matrix (especially a collapsing flip).
    if (wrapper?.getAnimations?.().some(animation =>
      animation.transitionProperty === 'transform' && animation.playState === 'running')) return
    this.#reconcileTranslation(inverse)
  }

  /** Zoom in by one step. */
  zoomIn() {
    this.#setScale(this.#scale + this.#step)
  }

  /** Zoom out by one step. */
  zoomOut() {
    this.#setScale(this.#scale - this.#step)
  }

  /** @returns {number} current scale */
  getScale() { return this.#scale }

  destroy() {
    this.detach()
    this.#emitter = { emit() {} }
  }

  /**
   * @param {number} newScale
   * @param {number} [originX] — viewport X of zoom origin
   * @param {number} [originY] — viewport Y of zoom origin
   * @param {boolean} [fromPinch]
   */
  #setScale(newScale, originX, originY, fromPinch = false) {
    const prev = this.#scale
    this.#scale = clamp(newScale, this.#minScale, this.#maxScale)

    if (this.#scale === prev) return

    const inverse = this.#inverseParentTransform()
    // Adjust translation to zoom towards origin point
    if (originX !== undefined && originY !== undefined && this.#target) {
      const rect = this.#target.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2

      const factor = this.#scale / prev
      const [x, y] = this.#localVector(inverse, originX - cx, originY - cy)
      this.#translateX += x * (1 - factor)
      this.#translateY += y * (1 - factor)
    }

    // Reset translation if zoomed back to 1x
    if (this.#scale <= this.#minScale) {
      this.#translateX = 0
      this.#translateY = 0
    }

    this.#clampTranslation(inverse)
    this.#applyTransform()
    // Rebase external zoom commands, preserving the original span during a pinch.
    if (!fromPinch && this.#pointers.size) this.#rebaseGesture()
    else this.#syncSwipeOwnership()
    this.#emitter.emit('zoom:change', { scale: this.#scale })
  }

  #applyTransform() {
    if (!this.#target) return
    this.#target.style.transform =
      `translate3d(${this.#translateX}px, ${this.#translateY}px, 0) scale(${this.#scale})`
    this.#target.style.transformOrigin = 'center center'
  }

  #inverseParentTransform() {
    // Translation lives in the image's local axes; pointer coordinates
    // are in viewport axes. The transform plugin applies its 2D
    // rotation/reflection to the enclosing slide-transform wrapper.
    const wrapper = this.#container?.querySelector('.expose__slide-transform')
    const matrix = wrapper?.ownerDocument?.defaultView?.getComputedStyle?.(wrapper)?.transform
    const values = /^matrix\(([^)]+)\)$/.exec(matrix ?? '')?.[1].split(',').map(Number)
    if (!values || values.length !== 6 || !values.every(Number.isFinite)) return [1, 0, 0, 1]
    const [a, b, c, d] = values
    const determinant = a*d - b*c
    // A flip animation can briefly collapse one axis. Avoid unstable
    // inverse coordinates until that transform has a usable determinant.
    if (Math.abs(determinant) < 1e-6) return [1, 0, 0, 1]
    return [d/determinant, -b/determinant, -c/determinant, a/determinant]
  }

  #localVector([a, b, c, d], x, y) {
    return [a*x + c*y, b*x + d*y]
  }

  #observeResize(container, target) {
    const Observer = container.ownerDocument?.defaultView?.ResizeObserver
    if (typeof Observer !== 'function') return
    const readLayout = () => {
      const { width, height } = container.getBoundingClientRect()
      return [width, height, target.offsetWidth, target.offsetHeight]
    }
    let layout = readLayout()
    const observer = new Observer(() => {
      if (this.#resizeObserver !== observer || this.#container !== container || this.#target !== target ||
          container.isConnected === false || target.isConnected === false) return
      const next = readLayout()
      // Hidden or not-yet-decoded content does not have usable pan bounds.
      if (!next.every(value => Number.isFinite(value) && value > 0) || next.every((value, i) => value === layout[i])) return
      layout = next
      this.#reconcileTranslation(this.#inverseParentTransform())
    })
    this.#resizeObserver = observer
    try {
      observer.observe(container)
      observer.observe(target)
    } catch (error) {
      this.#resizeObserver = null
      observer.disconnect()
      throw error
    }
  }

  #reconcileTranslation(inverse) {
    const x = this.#translateX, y = this.#translateY
    this.#clampTranslation(inverse)
    if (x !== this.#translateX || y !== this.#translateY) this.#applyTransform()
    // Keep a live pan or pinch based on the newly clamped geometry.
    if (this.#pointers.size) this.#rebaseGesture()
  }

  #clampTranslation(inverse) {
    if (!this.#target || !this.#container || this.#scale <= 1) {
      this.#translateX = 0
      this.#translateY = 0
      return
    }

    const rect = this.#container.getBoundingClientRect()
    const [a, b, c, d] = inverse
    const width = Math.abs(a)*rect.width + Math.abs(c)*rect.height
    const height = Math.abs(b)*rect.width + Math.abs(d)*rect.height
    const maxTX = Math.max(0, (this.#target.offsetWidth * this.#scale - width) / 2)
    const maxTY = Math.max(0, (this.#target.offsetHeight * this.#scale - height) / 2)

    this.#translateX = clamp(this.#translateX, -maxTX, maxTX)
    this.#translateY = clamp(this.#translateY, -maxTY, maxTY)
  }

  /* ── Wheel zoom ── */
  /** @param {WheelEvent} e */
  #handleWheel(e) {
    if (!this.#target || e.defaultPrevented || !Number.isFinite(e.deltaY) || e.deltaY === 0) return
    e.preventDefault()

    const delta = -Math.sign(e.deltaY) * this.#step
    this.#setScale(this.#scale + delta, e.clientX, e.clientY)
  }

  /* ── Pointer events (pan + pinch) ── */
  /** @param {PointerEvent} e */
  #handlePointerDown(e) {
    if (!this.#target || e.defaultPrevented || (e.pointerType === 'mouse' && e.button !== 0)) return

    const container = this.#container
    try {
      container.setPointerCapture(e.pointerId)
    } catch {
      // The pointer may have ended before this event reached the container.
      return
    }
    if (this.#container !== container) return
    this.#pointers.set(e.pointerId, e)
    this.#rebaseGesture()
  }

  /** @param {PointerEvent} e */
  #handlePointerMove(e) {
    if (!this.#target || e.defaultPrevented || !this.#pointers.has(e.pointerId)) return

    this.#pointers.set(e.pointerId, e)

    if (this.#pointers.size === 2) {
      // Pinch zoom
      const [p1, p2] = [...this.#pointers.values()]
      const dist = this.#pointerDist(p1, p2)
      if (this.#pinchStartDist <= 0) {
        if (dist > 0) {
          this.#pinchStartDist = dist
          this.#pinchStartScale = this.#scale
        }
        return
      }
      const ratio = dist / this.#pinchStartDist

      const cx = (p1.clientX + p2.clientX) / 2
      const cy = (p1.clientY + p2.clientY) / 2

      this.#setScale(this.#pinchStartScale * ratio, cx, cy, true)
    } else if (this.#isPanning && this.#pointers.size === 1) {
      // Pan
      const inverse = this.#inverseParentTransform()
      const [x, y] = this.#localVector(inverse, e.clientX - this.#panStartX, e.clientY - this.#panStartY)
      this.#translateX = this.#panStartTX + x
      this.#translateY = this.#panStartTY + y
      this.#clampTranslation(inverse)
      this.#applyTransform()
    }
  }

  /** @param {PointerEvent} e */
  #handlePointerUp(e) {
    if (e.type === 'lostpointercapture' && e.target !== this.#container) return
    if (!this.#pointers.delete(e.pointerId)) return
    try {
      if (this.#container?.hasPointerCapture(e.pointerId)) this.#container.releasePointerCapture(e.pointerId)
    } catch { /* pointer capture may already have ended */ }

    this.#rebaseGesture()
  }

  // Distances belong to a particular pair, even when a third finger
  // interrupts a pinch and one of the original two leaves first.
  #rebaseGesture() {
    this.#pinchStartDist = 0
    this.#isPanning = this.#pointers.size === 1 && this.#scale > 1
    if (this.#isPanning) {
      const remaining = this.#pointers.values().next().value
      this.#panStartX = remaining.clientX
      this.#panStartY = remaining.clientY
      this.#panStartTX = this.#translateX
      this.#panStartTY = this.#translateY
    } else if (this.#pointers.size === 2) {
      const [first, second] = this.#pointers.values()
      this.#pinchStartDist = this.#pointerDist(first, second)
      this.#pinchStartScale = this.#scale
    }
    this.#syncSwipeOwnership()
  }

  #releasePointers() {
    if (!this.#container) {
      this.#pointers.clear()
      return
    }
    for (const pointerId of this.#pointers.keys()) {
      try {
        if (this.#container.hasPointerCapture(pointerId)) this.#container.releasePointerCapture(pointerId)
      } catch { /* pointer capture may already have ended */ }
    }
    this.#pointers.clear()
    this.#pinchStartDist = 0
    this.#isPanning = false
    this.#syncSwipeOwnership()
  }

  #syncSwipeOwnership() {
    this.#emitter.setSwipeBlocked?.(
      Boolean(this.#target) && (this.#scale > 1 || this.#pointers.size > 1 || this.#isPanning),
    )
  }

  /* ── Double-click toggle ── */
  /** @param {MouseEvent} e */
  #handleDoubleClick(e) {
    // Use the browser's gesture recognition. Two unrelated clicks (including
    // a click synthesized after a captured pan) are not a double-click.
    if (!this.#target || e.defaultPrevented || e.button !== 0) return
    e.preventDefault()
    if (this.#scale > this.#minScale) {
      this.#setScale(this.#minScale)
    } else {
      const target = Math.min(this.#maxScale, Math.max(2, this.#minScale + this.#step))
      this.#setScale(target, e.clientX, e.clientY)
    }
  }

  /**
   * @param {PointerEvent} p1
   * @param {PointerEvent} p2
   * @returns {number}
   */
  #pointerDist(p1, p2) {
    const dx = p1.clientX - p2.clientX
    const dy = p1.clientY - p2.clientY
    return Math.sqrt(dx * dx + dy * dy)
  }
}
