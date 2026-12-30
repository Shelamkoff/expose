import { isToolbarIcon, setToolbarIcon, svgIcon } from './toolbarIcons.js'

function reportToolbarError(message, error) {
  try {
    const result = console.error(message, error)
    if (result === undefined) return
    const ignore = () => {}
    try {
      // Direct native observation works across realms without forwarding an
      // already-assimilated, unused logging result.
      Promise.prototype.then.call(result, ignore, ignore)
    } catch {
      void Promise.resolve(result).then(ignore, ignore)
    }
  } catch {
    // A failing host logger must not interrupt toolbar recovery.
  }
}

/**
 * Toolbar — always-present core component.
 * Plugins register buttons via PluginContext.toolbar.add().
 */
export class Toolbar {
  /** @type {HTMLElement} */
  #el

  /** @type {HTMLElement | null} */
  #counterEl = null

  /** @type {HTMLElement | null} */
  #counterNum = null

  /** @type {HTMLElement | null} */
  #counterPrefix = null

  /** @type {HTMLElement | null} */
  #counterSuffix = null
  #counterSuffixFormat = ''

  /** @type {number} */
  #lastIndex = -1

  /** @type {number} */
  #counterAnimId = 0

  /** @type {import('./types').ExposeOptions} */
  #options

  /** @type {Map<string, HTMLButtonElement>} */
  #buttons = new Map()

  /** @type {Map<string, boolean>} */
  #toggleStates = new Map()

  /** @type {WeakMap<HTMLButtonElement, object>} */
  #toggleIconUpdates = new WeakMap()

  /** @type {Map<string, (slide: import('./types').SlideData) => boolean>} */
  #visibilityRules = new Map()

  /** @type {{ slide: import('./types').SlideData } | null} */
  #visibilityContext = null

  /** @type {Map<string, import('./types').ToolbarButtonConfig>} */
  #buttonConfigs = new Map()

  /** @type {Map<string, AbortController>} */
  #buttonControllers = new Map()

  /** @type {(() => void) | null} */
  #onClose

  /** @type {AbortController | null} */
  #closeController = null

  /** @type {ReturnType<typeof setTimeout> | null} */
  #counterTimer = null

  #destroyed = false

  /**
   * @param {import('./types').ExposeOptions} options
   * @param {{ close(): void }} callbacks
   */
  constructor(options, callbacks) {
    this.#options = options
    this.#el = (options.ownerDocument ?? globalThis.document).createElement('div')
    this.#el.className = 'expose__toolbar'

    // Build initial toolbar items from options
    for (const item of (options.toolbar || [])) {
      if (typeof item === 'string' && item === 'counter') {
        this.#buildCounter()
      } else if (typeof item === 'object' && item !== null) {
        this.addButton(item)
      }
    }

    this.#onClose = callbacks.close
  }

  /** Append the close button — call after all plugin buttons are added. */
  appendCloseButton() {
    this.#buildCloseButton(this.#onClose)
  }

  /** @returns {HTMLElement} */
  get element() { return this.#el }

  /**
   * Add a button to the toolbar.
   * @param {import('./types').ToolbarButtonConfig} config
   */
  addButton(config) {
    if (this.#destroyed) throw new Error('Toolbar is destroyed')
    if (!config || typeof config.name !== 'string' || config.name.trim() === ''
      || !isToolbarIcon(config.icon) || typeof config.onClick !== 'function') {
      throw new TypeError('Toolbar button requires a non-empty name, an icon, and onClick()')
    }
    if (this.#buttonConfigs.has(config.name)) throw new Error(`Toolbar button "${config.name}" already exists`)

    const btn = (this.#el.ownerDocument ?? globalThis.document).createElement('button')
    btn.type = 'button'
    btn.className = 'expose__toolbar-btn'
    if (config.className) btn.className += ' ' + config.className
    btn.dataset.name = config.name
    if (config.title) {
      btn.title = config.title
    }
    btn.setAttribute('aria-label', config.title || config.name)
    // A factory can unregister this button or replace it before it mounts.
    this.#buttonConfigs.set(config.name, config)
    try {
      setToolbarIcon(btn, config.icon)
    } catch (error) {
      if (this.#buttonConfigs.get(config.name) === config) this.removeButton(config.name)
      throw error
    }
    if (this.#destroyed) throw new Error('Toolbar button owner changed during icon creation')
    if (this.#buttonConfigs.get(config.name) !== config) return

    if (config.toggle) {
      const active = Boolean(config.active)
      this.#toggleStates.set(config.name, active)
      btn.setAttribute('aria-pressed', String(active))
      if (active) btn.classList.add('expose__toolbar-btn--active')
    }

    const controller = new (this.#el.ownerDocument?.defaultView?.AbortController ?? AbortController)()
    this.#buttonControllers.set(config.name, controller)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      const reportError = error => reportToolbarError(`Expose: toolbar action "${config.name}" failed`, error)
      try {
        if (config.toggle) {
          this.setToggleState(config.name, !this.#toggleStates.get(config.name))
          if (controller.signal.aborted) return
        }
        const result = config.onClick()
        if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
          // Let native promise resolution read then once, and discard fulfillment
          // values rather than propagating them into another promise.
          void Promise.resolve(result).then(() => {}, reportError)
        }
      } catch (error) {
        reportError(error)
      }
    }, { signal: controller.signal })

    this.#buttons.set(config.name, btn)

    if (config.visible) {
      this.#visibilityRules.set(config.name, config.visible)
      if (this.#visibilityContext) {
        this.#applyVisibility(config.name, config.visible, this.#visibilityContext)
        // The predicate may have retired this toolbar or replaced the button.
        if (this.#buttons.get(config.name) !== btn) return
      }
    }

    this.#el.appendChild(btn)
  }

  /**
   * Remove a button from the toolbar.
   * @param {string} name
   */
  removeButton(name) {
    const btn = this.#buttons.get(name)
    this.#buttonControllers.get(name)?.abort()
    this.#buttonControllers.delete(name)
    this.#buttons.delete(name)
    this.#toggleStates.delete(name)
    this.#visibilityRules.delete(name)
    this.#buttonConfigs.delete(name)
    btn?.remove()
  }

  /**
   * Update counter with rolling number animation (only current number rolls).
   * @param {number} current — 0-based index
   * @param {number} total
   */
  updateCounter(current, total) {
    if (!this.#counterEl) return

    const num = current + 1
    const format = this.#options.counterFormat || '{current} / {total}'
    const currentMarker = '{current}'
    const currentPosition = format.indexOf(currentMarker)

    // A format without {current} is valid, but has no number to animate.
    if (currentPosition === -1) {
      this.#counterEl.textContent = format.replaceAll('{total}', String(total))
      this.#counterPrefix = null
      this.#counterNum = null
      this.#counterSuffix = null
      this.#lastIndex = current
      return
    }

    const prefix = format.slice(0, currentPosition).replaceAll('{total}', String(total))
    this.#counterSuffixFormat = format.slice(currentPosition + currentMarker.length).replaceAll('{total}', String(total))

    // First render — build structure
    if (this.#lastIndex === -1) {
      this.#counterEl.replaceChildren()

      this.#counterPrefix = (this.#el.ownerDocument ?? globalThis.document).createElement('span')
      this.#counterPrefix.textContent = prefix

      this.#counterNum = (this.#el.ownerDocument ?? globalThis.document).createElement('span')
      this.#counterNum.className = 'expose__counter-num'
      this.#counterNum.textContent = String(num)

      this.#counterSuffix = (this.#el.ownerDocument ?? globalThis.document).createElement('span')
      this.#syncCounterSuffix()

      this.#counterEl.appendChild(this.#counterPrefix)
      this.#counterEl.appendChild(this.#counterNum)
      this.#counterEl.appendChild(this.#counterSuffix)

      this.#lastIndex = current
      return
    }

    // Same index — no animation
    // Update surrounding text in case the total changed.
    if (this.#counterPrefix) {
      this.#counterPrefix.textContent = prefix
    }
    this.#syncCounterSuffix()

    const view = this.#el.ownerDocument?.defaultView ?? globalThis
    if (view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      this.#counterAnimId++
      if (this.#counterTimer !== null) view.clearTimeout(this.#counterTimer)
      this.#counterTimer = null
      this.#lastIndex = current
      if (this.#counterNum) {
        this.#counterNum.textContent = String(num)
        this.#syncCounterSuffix()
        this.#counterNum.style.transition = 'none'
        this.#counterNum.style.transform = ''
        this.#counterNum.style.opacity = ''
      }
      return
    }

    // Same index: update total text without animating the current number.
    if (this.#lastIndex === current) return

    this.#lastIndex = current

    const el = this.#counterNum
    if (!el) return

    const animId = ++this.#counterAnimId
    const dur = 150

    // Phase 1: roll out current number
    el.style.transition = `transform ${dur}ms ease-in, opacity ${dur}ms ease-in`
    // The counter always rolls upward, including a last -> first loop.
    el.style.transform = 'translateY(-100%)'
    el.style.opacity = '0'

    if (this.#counterTimer) (this.#el.ownerDocument?.defaultView ?? globalThis).clearTimeout(this.#counterTimer)
    this.#counterTimer = (this.#el.ownerDocument?.defaultView ?? globalThis).setTimeout(() => {
      this.#counterTimer = null
      if (this.#counterAnimId !== animId || !this.#counterNum) return

      // Swap number, position at entry
      el.style.transition = 'none'
      el.textContent = String(num)
      this.#syncCounterSuffix()
      el.style.transform = 'translateY(100%)'

      // Force reflow, then phase 2: roll in
      el.offsetHeight // eslint-disable-line no-unused-expressions
      el.style.transition = `transform ${dur}ms ease-out, opacity ${dur}ms ease-out`
      el.style.transform = ''
      el.style.opacity = ''
    }, dur)
  }

  #syncCounterSuffix() {
    if (this.#counterSuffix && this.#counterNum) {
      this.#counterSuffix.textContent = this.#counterSuffixFormat.replaceAll('{current}', this.#counterNum.textContent)
    }
  }

  /**
   * Update toggle button state.
   * @param {string} name
   * @param {boolean} active
   */
  setToggleState(name, active) {
    this.#toggleStates.set(name, active)
    const btn = this.#buttons.get(name)
    const config = this.#buttonConfigs.get(name)
    const update = {}
    if (btn) {
      this.#toggleIconUpdates.set(btn, update)
      btn.classList.toggle('expose__toolbar-btn--active', active)
      if (config?.toggle) btn.setAttribute('aria-pressed', String(active))
    }
    if (config?.onStateChange) {
      const newIcon = config.onStateChange(active)
      // A newer state notification (even for the same boolean value) owns
      // the icon. The callback and returned element factory can both reenter.
      if (newIcon && btn) {
        const isCurrent = () => this.#buttons.get(name) === btn
          && this.#toggleIconUpdates.get(btn) === update
        if (isCurrent()) setToolbarIcon(btn, newIcon, isCurrent)
      }
    }
  }

  /**
   * Update visibility of all buttons based on the current slide.
   * @param {import('./types').SlideData} slide
   */
  updateVisibility(slide) {
    const context = this.#visibilityContext = { slide }
    // A button added by a predicate has already evaluated its own rule.
    for (const [name, rule] of [...this.#visibilityRules]) {
      if (this.#visibilityContext !== context) return
      if (this.#visibilityRules.get(name) === rule) this.#applyVisibility(name, rule, context)
    }
  }

  #applyVisibility(name, rule, context) {
    const btn = this.#buttons.get(name)
    if (!btn) return
    let visible = false
    try {
      visible = rule(context.slide)
    } catch (error) {
      reportToolbarError(`Expose: toolbar visibility rule "${name}" failed`, error)
    }
    if (this.#visibilityContext === context && this.#buttons.get(name) === btn) {
      btn.style.display = visible ? '' : 'none'
    }
  }

  destroy() {
    if (this.#destroyed) return
    this.#destroyed = true
    for (const controller of this.#buttonControllers.values()) controller.abort()
    this.#buttonControllers.clear()
    this.#closeController?.abort()
    this.#closeController = null
    if (this.#counterTimer) (this.#el.ownerDocument?.defaultView ?? globalThis).clearTimeout(this.#counterTimer)
    this.#counterTimer = null
    this.#buttons.clear()
    this.#toggleStates.clear()
    this.#visibilityContext = null
    this.#visibilityRules.clear()
    this.#buttonConfigs.clear()
    this.#counterEl = null
    this.#counterPrefix = null
    this.#counterNum = null
    this.#counterSuffix = null
    this.#lastIndex = -1
    this.#counterAnimId += 1
    this.#onClose = null
    this.#el.replaceChildren()
    this.#el.remove()
  }

  #buildCounter() {
    const el = (this.#el.ownerDocument ?? globalThis.document).createElement('span')
    el.className = 'expose__counter'
    el.setAttribute('aria-live', 'polite')
    el.setAttribute('aria-atomic', 'true')
    this.#counterEl = el
    this.#el.appendChild(el)
  }

  /** @param {() => void} onClose */
  #buildCloseButton(onClose) {
    if (this.#closeController) return
    const btn = (this.#el.ownerDocument ?? globalThis.document).createElement('button')
    btn.type = 'button'
    btn.className = 'expose__toolbar-btn'
    btn.title = 'Close'
    btn.setAttribute('aria-label', 'Close')
    setToolbarIcon(btn, svgIcon([['path', { d: 'M18 6L6 18M6 6l12 12' }]]))
    this.#closeController = new (this.#el.ownerDocument?.defaultView?.AbortController ?? AbortController)()
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      onClose()
    }, { signal: this.#closeController.signal })
    this.#el.appendChild(btn)
  }
}
