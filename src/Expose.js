import { EventBus } from '@shelamkoff/event-bus'
import { SlideRenderer } from './SlideRenderer.js'
import { AnimationManager } from './AnimationManager.js'
import { Toolbar } from './Toolbar.js'
import { exitOverlayFullscreen, releaseFullscreen } from './fullscreen.js'
import { publishCollectionRevision } from './pluginCollection.js'
import { isToolbarIcon, setToolbarIcon, svgIcon } from './toolbarIcons.js'
import { lockBodyScroll, unlockBodyScroll, resolveType } from './utils.js'

const ownedPluginInstances = new WeakSet()
const modalStates = new WeakMap()

function lastItem(items) {
  return items[items.length - 1]
}

function modalState(document) {
  let state = modalStates.get(document)
  if (!state) {
    state = { instances: [], rootFocus: null }
    modalStates.set(document, state)
  }
  return state
}

function isHtmlElement(element) {
  const Constructor = element?.ownerDocument?.defaultView?.HTMLElement ?? globalThis.HTMLElement
  return typeof Constructor === 'function' && element instanceof Constructor
}

// The first direct summary is the native disclosure; other summary elements
// are ordinary content unless the application explicitly makes them tabbable.
function firstDetailsSummary(details) {
  if (details?.tagName !== 'DETAILS') return null
  return [...details.children].find(child => child.tagName === 'SUMMARY') ?? null
}

function hiddenByClosedDetails(element) {
  // A collapsed details can still report measurable layout for its hidden
  // descendants. Only the principal summary subtree remains focusable.
  for (let child = element, parent = child.parentElement; parent; child = parent, parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS' && !parent.open && firstDetailsSummary(parent) !== child) return true
  }
  return false
}

function hasPositiveDetailsOwner(element) {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS' && parent.tabIndex > 0) return true
  }
  return false
}

function hasSlotOwner(element) {
  // Assigned light-DOM subtrees are ordered within the slot's native
  // navigation scope, even though querySelectorAll sees them in the document.
  for (let node = element; node; node = node.parentElement) {
    if (node.assignedSlot) return true
  }
  return false
}

// A default-positioned details has its own native focus navigation scope.
// Keep the existing outer ordering for an explicitly positive scope owner;
// its interaction with the modal's positive segment is a separate policy.
function isOuterPositive(element) {
  return element.tabIndex > 0 && !hasSlotOwner(element)
    && (!element.parentElement?.closest('details') || hasPositiveDetailsOwner(element))
}

function focusPath(document) {
  const path = []
  for (let active = document.activeElement; active; active = active.shadowRoot?.activeElement) {
    if (typeof active.focus === 'function') path.push(active)
  }
  return path.reverse()
}

function restoreFocus(document, path, overlay) {
  // A component may have replaced or disabled its control while the gallery
  // was open. Give its shadow hosts a chance to delegate focus again.
  for (const target of path ?? []) {
    if (!target.isConnected || target.ownerDocument !== document) continue
    if (overlay && !containsFocusTarget(overlay, target)) continue
    const before = document.activeElement
    target.focus({ preventScroll: true })
    if (document.activeElement !== before || target === before) return
  }
  overlay?.focus({ preventScroll: true })
}

function containsFocusTarget(overlay, element) {
  for (let node = element; node; node = node.getRootNode?.()?.host) {
    if (overlay.contains(node)) return true
  }
  return false
}

// Only the visual properties used by the animation layer are recovered.
// Keep unrelated application/plugin styles and successful custom styles intact.
const enterVisualProperties = ['transform', 'transform-origin', 'filter', 'clip-path', 'perspective', 'z-index']
const enterTransitionProperties = ['transition', 'transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay', 'transition-behavior']

function snapshotInlineStyles(style, properties) {
  return properties.map(property => [property, style.getPropertyValue(property), style.getPropertyPriority(property)])
}

function restoreInlineStyles(style, snapshot) {
  for (const [property, value, priority] of snapshot) {
    if (value) style.setProperty(property, value, priority)
    else style.removeProperty(property)
  }
}

function reportError(report, error) {
  try {
    const result = report(error)
    if (result !== undefined) void Promise.resolve(result).then(() => {}, () => {})
  } catch {
    // A host logger must not interrupt lifecycle recovery.
  }
}

function reportSlideCleanup(error) {
  reportError(failure => console.error('Expose: slide cleanup failed', failure), error)
}

function observeTeardown(result, report) {
  // Teardown is synchronous by contract, but observe erroneous Promise
  // returns. Native resolution owns the then lookup; discard fulfillment.
  if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
    void Promise.resolve(result).then(() => {}, report)
  }
}

function destroyPlugin(plugin, onError) {
  const reportFailure = error => reportError(onError, error)

  try {
    observeTeardown(plugin.destroy?.(), reportFailure)
  } catch (error) {
    reportFailure(error)
  }
}

/** @type {import('./types').ExposeOptions} */
const DEFAULTS = {
  loop: true,
  navigation: true,
  closeOnBackdrop: true,
  animation: 'fade',
  animationDuration: 300,
  preload: 1,
  startIndex: 0,
  toolbar: [],
  counterFormat: '{current} / {total}',
}

function validateOptions(options) {
  if (!Number.isFinite(options.animationDuration) || options.animationDuration < 0) {
    throw new RangeError('Expose: animationDuration must be a non-negative number')
  }
  if (!Number.isInteger(options.preload) || options.preload < 0) {
    throw new RangeError('Expose: preload must be a non-negative integer')
  }
  if (!Number.isInteger(options.startIndex) || options.startIndex < 0) {
    throw new RangeError('Expose: startIndex must be a non-negative integer')
  }
  if (typeof options.loop !== 'boolean'
    || typeof options.navigation !== 'boolean'
    || typeof options.closeOnBackdrop !== 'boolean') {
    throw new TypeError('Expose: loop, navigation, and closeOnBackdrop must be booleans')
  }
  if (typeof options.animation !== 'string' || options.animation.trim() === '') {
    throw new TypeError('Expose: animation must be a non-empty string')
  }
  if (!Array.isArray(options.toolbar)) throw new TypeError('Expose: toolbar must be an array')
  if (options.plugins !== undefined && !Array.isArray(options.plugins)) {
    throw new TypeError('Expose: plugins must be an array')
  }
  const toolbarNames = new Set()
  for (const item of options.toolbar) {
    if (item === 'counter') {
      if (toolbarNames.has('counter')) throw new TypeError('Expose: duplicate toolbar item "counter"')
      toolbarNames.add('counter')
      continue
    }
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || item.name.trim() === ''
      || !isToolbarIcon(item.icon) || typeof item.onClick !== 'function') {
      throw new TypeError('Expose: toolbar items must be "counter" or valid button configs')
    }
    if (toolbarNames.has(item.name)) throw new TypeError(`Expose: duplicate toolbar item "${item.name}"`)
    toolbarNames.add(item.name)
  }
  if (typeof options.counterFormat !== 'string') throw new TypeError('Expose: counterFormat must be a string')
  return options
}

function validateSlide(slide) {
  if (!slide || typeof slide !== 'object') throw new TypeError('Expose: each slide must be an object')
  const source = slide.src
  if (slide.caption !== undefined && typeof slide.caption !== 'string') throw new TypeError('Expose: caption must be a string')
  if (slide.thumb !== undefined && typeof slide.thumb !== 'string') throw new TypeError('Expose: thumb must be a string')
  if (slide.alt !== undefined && typeof slide.alt !== 'string') throw new TypeError('Expose: alt must be a string')
  if (slide.download !== undefined && typeof slide.download !== 'string' && typeof slide.download !== 'boolean') {
    throw new TypeError('Expose: download must be a string or boolean')
  }
  if (typeof source === 'function') return
  if (typeof source === 'string' && source.trim() !== '') return
  if (source && typeof source === 'object' && typeof source.url === 'string' && source.url.trim() !== '') {
    if (source.type !== undefined && !['image', 'video', 'iframe'].includes(source.type)) {
      throw new TypeError('Expose: unsupported slide source type')
    }
    for (const field of ['srcset', 'sizes', 'poster', 'allow', 'sandbox', 'title']) {
      if (source[field] !== undefined && typeof source[field] !== 'string') {
        throw new TypeError(`Expose: source ${field} must be a string`)
      }
    }
    for (const field of ['autoplay', 'muted', 'loop']) {
      if (source[field] !== undefined && typeof source[field] !== 'boolean') {
        throw new TypeError(`Expose: source ${field} must be a boolean`)
      }
    }
    return
  }
  throw new TypeError('Expose: slide source must be a URL, source object, or render function')
}

// Keep horizontal navigation inside scrollable slide content, even at its edges.
function ownsHorizontalScroll(event, slides) {
  const path = event.composedPath?.() ?? []
  const boundary = path.indexOf(slides)
  for (let index = 0; index < boundary; index++) {
    const node = path[index]
    if (!(node.scrollWidth > node.clientWidth)) continue
    const overflow = node.ownerDocument?.defaultView?.getComputedStyle?.(node).overflowX
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return true
  }
  return false
}

// Native controls and embedded widgets own their keys and touch gestures.
function isControlEvent(event) {
  const path = event.composedPath?.() ?? [event.target]
  return path.some(node => ((node?.tagName === 'VIDEO' || node?.tagName === 'AUDIO') && node.controls)
    || node?.isContentEditable || node?.matches?.(
      'input, textarea, select, [contenteditable], [role~="textbox" i], [role~="searchbox" i], [role~="slider" i], [role~="spinbutton" i], [role~="combobox" i], [role~="listbox" i], [role~="radio" i], [role~="radiogroup" i], [role~="tab" i], [role~="tablist" i]',
    ))
}

/**
 * ExposeJS — Lightweight, plugin-based lightbox gallery.
 * Core handles: lifecycle, navigation, slides, DOM skeleton, toolbar, events.
 * Everything else (zoom, keyboard, touch, etc.) is a plugin.
 */
export class Expose {
  /** @type {Document | undefined} */
  #ownerDocument

  get #document() { return this.#ownerDocument ?? globalThis.document }

  #newController() {
    const Controller = this.#document?.defaultView?.AbortController ?? AbortController
    return new Controller()
  }

  /** @type {EventBus} */
  #events = new EventBus()

  /** @type {import('./types').SlideData[]} */
  #slides

  /** @type {import('./types').ExposeOptions} */
  #options

  /** @type {number} */
  #currentIndex = -1

  /** @type {boolean} */
  #isOpen = false

  /** @type {boolean} */
  #isAnimating = false

  /** @type {boolean} */
  #destroyed = false

  /** Invalidates continuations from obsolete asynchronous animations. */
  #lifecycleVersion = 0

  #collectionRevision = 0

  /** @type {AbortController | null} */
  #animationController = null

  /** @type {{ from: number, to: number, generation: number } | null} */
  #navigationWindow = null

  #publishingSlide = false

  /** @type {Promise<void> | null} */
  #closePromise = null

  /** @type {{ cancel: () => void } | null} Admission awaiting a lower fullscreen exit. */
  #pendingFullscreenOpen = null

  /** Synchronous guard for close reentrancy before the lifecycle task starts. */
  #closing = false

  /** @type {boolean} */
  #bodyScrollLocked = false

  /** Prevent nested renderer cleanup from releasing one overlay twice. */
  #releasingResources = false

  /** @type {HTMLElement | null} */
  #previousFocus = null

  /* ── DOM ── */
  /** @type {HTMLElement | null} */
  #overlay = null

  /** @type {HTMLElement | null} */
  #ordinaryGuard = null
  #enteringOrdinary = false

  /** @type {HTMLElement | null} */
  #slideContainer = null

  /** @type {HTMLElement | null} */
  #navPrev = null

  /** @type {HTMLElement | null} */
  #navNext = null

  /** @type {((e: KeyboardEvent) => void) | null} */
  #keyHandler = null

  /** @type {AbortController | null} */
  #domController = null

  /* ── Touch/swipe state ── */
  /** @type {{ x: number, y: number, time: number, id: number } | null} */
  #touchStart = null

  /** @type {boolean} */
  #swiping = false

  /** Plugin-scoped claims which prevent swipe navigation during zoom/pinch. */
  #swipeBlocks = new Set()

  /* ── Slide DOM elements ── */
  /** @type {Map<number, { el: HTMLElement, transformEl: HTMLElement, contentEl: HTMLElement, cleanup?: () => void }>} */
  #slideElements = new Map()

  /** @type {WeakSet<HTMLElement>} Media activated during this wrapper's current selection. */
  #activeMedia = new WeakSet()

  /** @type {Map<number, number>} In-flight slide indices and their lifecycle generations. */
  #renderingSlides = new Map()

  /* ── Core modules ── */
  /** @type {SlideRenderer} */
  #renderer

  /** @type {AnimationManager} */
  #animationManager

  /** @type {Toolbar | null} */
  #toolbar = null

  /** Persistent plugin toolbar registry, reused on every open. */
  /** @type {Map<string, import('./types').ToolbarButtonConfig>} */
  #toolbarButtons = new Map()

  /* ── Plugins ── */
  /** @type {Map<string, { plugin: import('./types').ExposePlugin, context: import('./types').PluginContext, cleanupContext: () => void }>} */
  #plugins = new Map()

  /** @type {Set<string>} */
  #installingPlugins = new Set()

  /**
   * Register a custom animation globally.
   * @param {string} name
   * @param {import('./types').AnimationObject} animation
   */
  static registerAnimation(name, animation) {
    AnimationManager.register(name, animation)
  }

  /**
   * @param {import('./types').SlideData[]} slides
   * @param {Partial<import('./types').ExposeOptions>} [options]
   */
  constructor(slides, options = {}) {
    if (!Array.isArray(slides)) throw new TypeError('Expose: slides must be an array')
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Expose: options must be an object')
    }
    if (options.ownerDocument !== undefined && (!options.ownerDocument || options.ownerDocument.nodeType !== 9
        || typeof options.ownerDocument.createElement !== 'function')) {
      throw new TypeError('Expose: ownerDocument must be a Document')
    }
    this.#ownerDocument = options.ownerDocument ?? globalThis.document
    this.#slides = [...slides]
    for (const slide of this.#slides) validateSlide(slide)
    this.#options = validateOptions({
      ...DEFAULTS,
      ...options,
      toolbar: (options.toolbar ?? DEFAULTS.toolbar).map(item => (
        typeof item === 'object' && item !== null ? { ...item } : item
      )),
      plugins: options.plugins ? [...options.plugins] : undefined,
    })
    this.#renderer = new SlideRenderer(this.#ownerDocument)
    this.#animationManager = new AnimationManager(this.#options.animationDuration)

    if (options.plugins) {
      try {
        for (const plugin of options.plugins) this.use(plugin)
      } catch (error) {
        this.destroy()
        throw error
      }
    }
  }

  /* ═══════════════ Plugin System ═══════════════ */

  /**
   * Install a plugin.
   * @param {import('./types').ExposePlugin} plugin
   * @returns {this}
   */
  use(plugin) {
    if (this.#destroyed) {
      throw new Error('Cannot install a plugin on a destroyed Expose instance')
    }
    if (this.#isOpen) {
      throw new Error('Cannot install a plugin while Expose is open')
    }
    const name = plugin?.name
    if (typeof name !== 'string' || !name || typeof plugin.install !== 'function') {
      throw new TypeError('Plugin must define a non-empty name and an install(context) function')
    }
    if (this.#plugins.has(name) || this.#installingPlugins.has(name)) {
      throw new Error(`Plugin "${name}" is already installed`)
    }
    if (ownedPluginInstances.has(plugin)) {
      throw new Error(`Plugin "${name}" is already owned by another Expose instance`)
    }

    const { context, cleanup } = this.#createPluginContext()
    this.#installingPlugins.add(name)
    ownedPluginInstances.add(plugin)
    try {
      const installed = plugin.install(context)
      const then = installed?.then
      const asyncInstall = typeof then === 'function'
      if (asyncInstall) {
        // Observe an unsupported async result once, after synchronous
        // rollback, without propagating or re-assimilating its fulfillment.
        void Promise.resolve().then(() => {
          try { Reflect.apply(then, installed, [() => {}, () => {}]) }
          catch { /* the async installation is already rejected */ }
        })
      }
      // An installer can synchronously destroy/open its owner. Do not publish
      // a plugin into a gallery that is no longer eligible for installation.
      if (this.#destroyed || this.#isOpen) {
        throw new Error('Expose: plugin installation was invalidated by a lifecycle change')
      }
      // use() is synchronous by design. Silently accepting Promise-returning
      // installers would leak asynchronous failures and late registrations.
      if (asyncInstall) {
        throw new TypeError('Expose: plugin install() must be synchronous (Promise returned)')
      }
      this.#plugins.set(name, { plugin, context, cleanupContext: cleanup })
    } catch (error) {
      destroyPlugin(plugin, () => { /* preserve the installation error */ })
      cleanup()
      ownedPluginInstances.delete(plugin)
      throw error
    } finally {
      this.#installingPlugins.delete(name)
    }
    return this
  }

  /**
   * Get a plugin by name.
   * @param {string} name
   * @returns {import('./types').ExposePlugin | undefined}
   */
  getPlugin(name) {
    return this.#plugins.get(name)?.plugin
  }

  /**
   * Create a frozen PluginContext facade.
   * @returns {{ context: import('./types').PluginContext, cleanup: () => void }}
   */
  #createPluginContext() {
    const subscriptions = new Set()
    const regularSubscriptions = new Map()
    const toolbarButtons = new Set()
    const swipeClaim = Symbol('swipe-claim')
    let contextActive = true
    const assertActive = () => {
      if (!contextActive) throw new Error('Expose: plugin context is inactive')
    }
    const removeButton = name => {
      if (!toolbarButtons.delete(name)) return
      this.#toolbarButtons.delete(name)
      const toolbar = this.#toolbar
      const focused = toolbar ? this.#document.activeElement : null
      const retiringFocus = focused?.dataset?.name === name && toolbar?.element.contains(focused)
      toolbar?.removeButton(name)
      if (retiringFocus && !toolbar.element.contains(focused)) this.#repairControlFocus(focused)
    }
    const trackSubscription = (unsubscribe) => {
      let active = true
      const tracked = () => {
        if (!active) return
        active = false
        subscriptions.delete(tracked)
        unsubscribe()
      }
      subscriptions.add(tracked)
      return tracked
    }

    const { plugins: _plugins, ...publicOptions } = this.#options
    if (this.#ownerDocument) publicOptions.ownerDocument = this.#ownerDocument
    publicOptions.toolbar = Object.freeze((publicOptions.toolbar ?? []).map(item => (
      typeof item === 'object' && item !== null ? Object.freeze({ ...item }) : item
    )))
    const context = Object.freeze({
      // Events
      on: (event, handler) => {
        assertActive()
        if (typeof handler !== 'function') throw new TypeError('Event handler must be a function')
        // EventBus deduplicates by callback identity. Scope that identity to
        // this plugin so its disposer cannot retire the host's subscription.
        let handlers = regularSubscriptions.get(event)
        const existing = handlers?.get(handler)
        if (existing) return existing
        // A dispatch snapshot can outlive plugin teardown. Retired contexts
        // cannot run handlers, but individual live unsubscriptions retain
        // EventBus snapshot semantics.
        const unsubscribe = this.#events.on(event, (...args) => {
          if (contextActive) return handler(...args)
        })
        if (!handlers) {
          handlers = new Map()
          regularSubscriptions.set(event, handlers)
        }
        const dispose = trackSubscription(() => {
          handlers.delete(handler)
          if (handlers.size === 0) regularSubscriptions.delete(event)
          unsubscribe()
        })
        handlers.set(handler, dispose)
        return dispose
      },
      once: (event, handler) => {
        assertActive()
        let tracked
        const unsubscribe = this.#events.once(event, (...args) => {
          tracked?.()
          if (contextActive) return handler(...args)
        })
        tracked = trackSubscription(unsubscribe)
        return tracked
      },
      emit: (event, ...args) => {
        assertActive()
        return this.#events.emit(event, ...args)
      },

      // Navigation
      next: () => { assertActive(); return this.next() },
      prev: () => { assertActive(); return this.prev() },
      goTo: (index) => { assertActive(); return this.goTo(index) },
      close: () => { assertActive(); return this.close() },

      // Read-only state
      getIndex: () => this.#currentIndex,
      getSlide: () => this.getSlide(),
      getSlides: () => this.getSlides(),
      getSlideCount: () => this.#slides.length,
      isOpen: () => this.#isOpen && !this.#closing && !this.#destroyed,
      options: Object.freeze(publicOptions),

      // DOM access (live getters)
      getOverlay: () => this.#overlay,
      getSlideContainer: () => this.#slideContainer,
      getSlideElement: (index) => {
        const i = index ?? this.#currentIndex
        return this.#slideElements.get(i) ?? null
      },

      // Toolbar (the registry survives close/open cycles)
      toolbar: Object.freeze({
        add: (button) => {
          assertActive()
          // Reading a button option can register another plugin's button.
          const config = { ...button }
          assertActive()
          if (typeof config.name !== 'string' || config.name.trim() === ''
            || !isToolbarIcon(config.icon) || typeof config.onClick !== 'function') {
            throw new TypeError('Toolbar button requires a non-empty name, an icon, and onClick()')
          }
          if (this.#toolbarButtons.has(config.name) || this.#options.toolbar.some(
            item => typeof item === 'object' && item !== null && item.name === config.name,
          )) {
            throw new Error(`Toolbar button "${config.name}" is already registered`)
          }
          toolbarButtons.add(config.name)
          this.#toolbarButtons.set(config.name, config)
          try {
            this.#toolbar?.addButton(config)
          } catch (error) {
            // An icon factory may have replaced its own registration.
            if (this.#toolbarButtons.get(config.name) === config) removeButton(config.name)
            throw error
          }
        },
        remove: (name) => {
          assertActive()
          removeButton(name)
        },
        setToggleState: (name, active) => {
          assertActive()
          if (toolbarButtons.has(name)) this.#toolbar?.setToggleState(name, active)
        },
      }),

      // Scoped gesture ownership; all claims are released on plugin cleanup.
      gestures: Object.freeze({
        setSwipeBlocked: blocked => {
          assertActive()
          if (blocked) this.#swipeBlocks.add(swipeClaim)
          else this.#swipeBlocks.delete(swipeClaim)
        },
      }),
      // Utilities
      resolveType: src => resolveType(src, this.#document),
    })

    return {
      context,
      cleanup: () => {
        if (!contextActive) return
        contextActive = false
        for (const unsubscribe of [...subscriptions]) unsubscribe()
        for (const name of toolbarButtons) removeButton(name)
        this.#swipeBlocks.delete(swipeClaim)
      },
    }
  }

  /* ═══════════════ Events ═══════════════ */

  /**
   * @param {string} event
   * @param {Function} handler
   * @returns {() => void}
   */
  on(event, handler) {
    this.#assertAlive()
    return this.#events.on(event, handler)
  }

  /**
   * @param {string} event
   * @param {Function} handler
   */
  off(event, handler) { this.#events.off(event, handler) }

  /**
   * @param {string} event
   * @param {Function} handler
   * @returns {() => void}
   */
  once(event, handler) {
    this.#assertAlive()
    return this.#events.once(event, handler)
  }

  /* ═══════════════ Public API ═══════════════ */

  /**
   * Open the gallery at the given index.
   * @param {number} [index]
   * @returns {Promise<void>}
   */
  async open(index) {
    this.#assertAlive()
    if (this.#isOpen || this.#pendingFullscreenOpen || this.#slides.length === 0) return

    const document = this.#document
    if (!document?.body) throw new Error('Expose requires a document with a body')
    const raw = index ?? this.#options.startIndex ?? 0
    if (!Number.isInteger(raw)) throw new TypeError('Expose: open index must be an integer')

    const fullscreen = document.fullscreenElement
    if (fullscreen && modalStates.get(document)?.instances.some(instance => instance.#overlay === fullscreen)) {
      // A sibling cannot appear above a lower overlay in the browser's
      // fullscreen top layer. Do not publish any upper modal state until
      // the native exit of that exact, library-owned overlay has finished.
      let cancel = () => {}
      const canceled = new Promise(resolve => { cancel = () => resolve() })
      const admission = { cancel }
      this.#pendingFullscreenOpen = admission
      const current = () => this.#pendingFullscreenOpen === admission && !this.#destroyed
      try {
        try {
          // A canceled caller must not wait for, cancel, or duplicate the
          // native exit shared with other galleries. The race still observes
          // a later rejection from the native operation.
          await Promise.race([exitOverlayFullscreen(document, fullscreen), canceled])
        } catch (error) {
          if (!current()) return
          throw error
        }
        if (!current() || this.#slides.length === 0) return
        // A successful Promise alone does not establish visibility. Never
        // exit a newer/unrelated fullscreen owner on this admission's behalf.
        if (document.fullscreenElement) throw new Error('Expose: fullscreen must end before opening another gallery')
      } finally {
        if (this.#pendingFullscreenOpen === admission) this.#pendingFullscreenOpen = null
      }
    }

    if (!document.body) throw new Error('Expose requires a document with a body')
    this.#ownerDocument = document
    // The lower modal may have closed while its native exit was pending.
    const state = modalState(document)
    this.#currentIndex = Math.max(0, Math.min(raw, this.#slides.length - 1))
    this.#isOpen = true
    ++this.#lifecycleVersion
    this.#previousFocus = focusPath(document)
    if (state.instances.length === 0) state.rootFocus = this.#previousFocus

    state.instances.push(this)
    try {
      this.#buildDOM()
      // Focusing the dialog can synchronously close or destroy the gallery.
      if (this.#destroyed || this.#closing || !this.#isOpen || !this.#overlay) return
      lockBodyScroll(document)
      this.#bodyScrollLocked = true

    // Render current + preload neighbors
      this.#renderSlide(this.#currentIndex)
      // A custom renderer can synchronously close or destroy the gallery.
      if (this.#destroyed || this.#closing || !this.#slideContainer) return
      this.#showSlide(this.#currentIndex)
      this.#preloadNeighbors()
      if (this.#destroyed || this.#closing || !this.#slideContainer) return
      this.#evictOutsideWindow()
      this.#activateMedia(this.#currentIndex)

    // Notify plugins — they add their DOM here
      this.#events.emit('open', { index: this.#currentIndex })

    // Update toolbar after plugins have registered their buttons
      this.#updateToolbar()
    } catch (error) {
      this.#releaseOpenResources()
      this.#isOpen = false
      throw error
    }

    // A synchronous open listener may replace slides, close or destroy the
    // instance; do not animate a discarded overlay or steal a new transition.
    if (this.#destroyed || !this.#isOpen || this.#closing || !this.#overlay) return
    const openingOverlay = this.#overlay
    if (this.#animationController) {
      openingOverlay.style.opacity = '1'
      this.#events.emit('open:complete', { index: this.#currentIndex })
      return
    }

    this.#isAnimating = true
    const animationController = this.#newController()
    this.#animationController = animationController
    const style = openingOverlay.style
    const visualStyles = snapshotInlineStyles(style, enterVisualProperties)
    const transitionStyles = snapshotInlineStyles(style, enterTransitionProperties)
    const opacityPriority = style.getPropertyPriority('opacity')
    try {
      await this.#animationManager.enter(openingOverlay, this.#getAnimationName(), animationController.signal)
    } catch (error) {
      if (this.#overlay === openingOverlay && this.#animationController === animationController
        && this.#isOpen && !this.#closing && !this.#destroyed) {
        // A failed enter can leave an otherwise open modal translated or
        // clipped off-screen. Settle the recovery without a retired transition
        // clock, then restore the original inline transition configuration.
        style.setProperty('transition', 'none', 'important')
        restoreInlineStyles(style, visualStyles)
        style.setProperty('opacity', '1', opacityPriority)
        void openingOverlay.offsetHeight
        restoreInlineStyles(style, transitionStyles)
      }
      reportError(failure => console.error('Expose: enter animation failed', failure), error)
    } finally {
      // A cancelled enter must not unlock a newer navigation transition.
      if (this.#animationController === animationController) {
        this.#animationController = null
        this.#isAnimating = false
      }
    }

    if (this.#destroyed || !this.#isOpen || this.#closing || this.#overlay !== openingOverlay) return
    if (animationController.signal.aborted) openingOverlay.style.opacity = '1'
    this.#events.emit('open:complete', { index: this.#currentIndex })
  }

  /** Close the gallery. */
  close() {
    this.#cancelPendingFullscreenOpen()
    if (!this.#isOpen) return Promise.resolve()
    if (this.#closing && this.#closePromise) return this.#closePromise
    this.#closing = true
    // Start in a microtask so the shared promise exists before close listeners
    // can re-enter close() or mutate the slide collection.
    const operation = Promise.resolve().then(() => this.#performClose())
    this.#closePromise = operation
    const clear = () => {
      if (this.#closePromise !== operation) return
      this.#closePromise = null
      this.#closing = false
    }
    operation.then(clear, clear)
    return operation
  }

  async #performClose() {
    if (this.#destroyed || !this.#isOpen) return
    const interruptingAnimation = this.#isAnimating
    const lifecycleVersion = ++this.#lifecycleVersion
    this.#animationController?.abort()
    this.#animationController = null

    // Notify plugins — they clean up their DOM here
    this.#events.emit('close')
    // Application code may dispose the gallery from a close listener.
    if (this.#destroyed || !this.#isOpen || !this.#overlay) return

    this.#isAnimating = !interruptingAnimation
    if (!interruptingAnimation) {
      const animationController = this.#newController()
      this.#animationController = animationController
      try {
        await this.#animationManager.exit(this.#overlay, this.#getAnimationName(), animationController.signal)
      } catch (error) {
        reportError(failure => console.error('Expose: exit animation failed', failure), error)
      } finally {
        if (this.#animationController === animationController) this.#animationController = null
        if (this.#lifecycleVersion === lifecycleVersion) this.#isAnimating = false
      }
    }

    if (this.#destroyed || this.#lifecycleVersion !== lifecycleVersion) return
    this.#releaseOpenResources()

    this.#isOpen = false
    this.#closing = false
    this.#events.emit('close:complete')
  }

  /** Navigate to the next slide. */
  async next() {
    if (!this.#isOpen || this.#isAnimating || this.#closing) return
    const next = this.#resolveIndex(this.#currentIndex + 1)
    if (next === null || next === this.#currentIndex) return
    await this.#goToAnimated(next, 1)
  }

  /** Navigate to the previous slide. */
  async prev() {
    if (!this.#isOpen || this.#isAnimating || this.#closing) return
    const prev = this.#resolveIndex(this.#currentIndex - 1)
    if (prev === null || prev === this.#currentIndex) return
    await this.#goToAnimated(prev, -1)
  }

  /**
   * Go to a specific slide by index.
   * @param {number} index
   */
  async goTo(index) {
    if (!Number.isInteger(index)) throw new TypeError('Expose: slide index must be an integer')
    if (!this.#isOpen || this.#isAnimating || this.#closing) return
    if (index < 0 || index >= this.#slides.length || index === this.#currentIndex) return
    const direction = index > this.#currentIndex ? 1 : -1
    await this.#goToAnimated(index, direction)
  }

  /** @returns {number} */
  getIndex() { return this.#currentIndex }

  /** @returns {import('./types').SlideData | null} */
  getSlide() {
    return this.#currentIndex >= 0 ? this.#slides[this.#currentIndex] ?? null : null
  }

  /** @returns {import('./types').SlideData[]} */
  getSlides() { return [...this.#slides] }

  #resetPluginCollections() {
    const revision = ++this.#collectionRevision
    for (const { context } of this.#plugins.values()) {
      if (this.#collectionRevision !== revision) return
      try {
        publishCollectionRevision(context, revision)
      } catch (error) {
        reportError(failure => console.error('Expose: plugin collection reset failed', failure), error)
      }
    }
  }

  /**
   * Replace all slides.
   * @param {import('./types').SlideData[]} slides
   */
  setSlides(slides) {
    this.#assertAlive()
    this.#assertNotClosing()
    if (!Array.isArray(slides)) throw new TypeError('Expose: slides must be an array')
    const nextSlides = [...slides]
    for (const slide of nextSlides) validateSlide(slide)
    const closeOnEmpty = nextSlides.length === 0
    if (closeOnEmpty) this.#cancelPendingFullscreenOpen()
    this.#slides = nextSlides
    this.#resetPluginCollections()
    // Closed galleries retain the selection, but it must remain valid after
    // replacing the collection with a shorter (or empty) one.
    if (!this.#isOpen) {
      this.#currentIndex = this.#slides.length === 0
        ? -1 : Math.min(this.#currentIndex, this.#slides.length - 1)
    }
    if (this.#isOpen) {
      // Reentrant navigation must observe the replacement before advancing,
      // including requests made by renderer cleanup, not only slide:load.
      const publishing = this.#publishingSlide
      this.#publishingSlide = true
      try {
        // A teardown, slide:load, or change handler can replace the collection
        // again. Obsolete generations must not touch DOM or dispatch events.
        const generation = ++this.#lifecycleVersion
        const isCurrent = () => !this.#destroyed && this.#isOpen && !this.#closing
          && this.#slideContainer !== null && this.#lifecycleVersion === generation
        const retiredFocus = this.#focusedSlideControl()
        // The descriptors are already replaced: expose their valid selection
        // while cleanup runs so a deferred navigation uses the same indices.
        this.#currentIndex = this.#slides.length === 0
          ? -1 : Math.max(0, Math.min(this.#currentIndex, this.#slides.length - 1))
        this.#animationController?.abort()
        if (!isCurrent()) return
        this.#animationController = null
        this.#isAnimating = false
        // Unpublish outgoing content before calling any teardown. A nested
        // replacement may publish its selection while these nodes still exist.
        this.#showSlide(-1)
        this.#clearSlideElements()
        if (!isCurrent()) return
        this.#slideContainer.style.removeProperty('perspective')
        if (closeOnEmpty) {
          this.#currentIndex = -1
          this.#events.emit('slides:change', { slides: this.getSlides() })
          // An empty replacement is an explicit close request. Renderer
          // cleanup or a listener may append a slide for the next open, but
          // only a newer replacement or lifecycle operation supersedes it.
          if (isCurrent()) void this.close()
          return
        }
        this.#currentIndex = Math.max(0, Math.min(this.#currentIndex, this.#slides.length - 1))
        this.#publishSlide(generation, true, retiredFocus)
        if (!isCurrent()) return
      } finally {
        this.#publishingSlide = publishing
      }
    }
    this.#events.emit('slides:change', { slides: this.getSlides() })
  }

  /**
   * Add a slide at the end.
   * @param {import('./types').SlideData} slide
   */
  addSlide(slide) {
    this.#assertAlive()
    this.#assertNotClosing()
    validateSlide(slide)
    this.#slides.push(slide)
    this.#resetPluginCollections()
    if (this.#isOpen) {
      const generation = this.#lifecycleVersion
      const isCurrent = () => !this.#destroyed && this.#lifecycleVersion === generation
      this.#preloadNeighbors()
      if (!isCurrent()) return
      if (!this.#closing) this.#evictOutsideWindow()
      if (!isCurrent()) return
      if (!this.#closing) {
        this.#syncNavigation()
        this.#updateToolbar()
      }
      if (!isCurrent()) return
    }
    this.#events.emit('slides:change', { slides: this.getSlides() })
  }

  /**
   * Remove a slide by index.
   * @param {number} index
   */
  removeSlide(index) {
    this.#assertAlive()
    this.#assertNotClosing()
    if (!Number.isInteger(index)) throw new TypeError('Expose: slide index must be an integer')
    if (index < 0 || index >= this.#slides.length || this.#isAnimating) return
    // Removing the final descriptor has the same empty-collection close
    // contract as setSlides([]), including reentrant renderer cleanup.
    if (this.#slides.length === 1) {
      this.setSlides([])
      return
    }

    // Removal is a synchronous mutation transaction. Nested removal or
    // replacement from a renderer callback invalidates this operation.
    const generation = ++this.#lifecycleVersion
    const removed = this.#slideElements.get(index)
    const retiredFocus = removed ? this.#focusedSlideControl(removed.el) : null
    if (removed) {
      // Unregister ownership before invoking application-defined teardown.
      this.#slideElements.delete(index)
      // Until the descriptor is spliced, a nested append can preload this
      // index again. Reserve it only for this generation: a replacement
      // collection must still be free to render its own slide at the index.
      this.#renderingSlides.set(index, generation)
      try {
        this.#disposeSlideEntry(removed)
      } finally {
        if (this.#renderingSlides.get(index) === generation) this.#renderingSlides.delete(index)
      }
      if (this.#destroyed || this.#closing || this.#lifecycleVersion !== generation) return
    }

    this.#slides.splice(index, 1)

    if (this.#slides.length === 0) {
      this.#resetPluginCollections()
      this.#currentIndex = -1
      this.#events.emit('slides:change', { slides: [] })
      void this.close()
      return
    }

    if (index < this.#currentIndex) {
      this.#currentIndex -= 1
    } else if (this.#currentIndex >= this.#slides.length) {
      this.#currentIndex = this.#slides.length - 1
    }

    // Re-index slide elements
    const newMap = new Map()
    for (const [i, val] of this.#slideElements) {
      const newIdx = i > index ? i - 1 : i
      newMap.set(newIdx, val)
    }
    this.#slideElements = newMap
    this.#resetPluginCollections()

    if (this.#isOpen) {
      this.#publishSlide(generation, true, retiredFocus)
    }
    if (this.#destroyed || this.#closing || this.#lifecycleVersion !== generation) return
    this.#events.emit('slides:change', { slides: this.getSlides() })
  }

  /** @returns {boolean} */
  isOpen() { return this.#isOpen }

  /** Clean up everything. */
  destroy() {
    if (this.#destroyed) return
    this.#destroyed = true
    this.#cancelPendingFullscreenOpen()
    this.#lifecycleVersion += 1
    this.#animationController?.abort()
    this.#animationController = null
    this.#closePromise = null
    this.#closing = false
    this.#isAnimating = false

    // Emit before clearing — plugins and consumers can hear this
    this.#events.emit('destroy')

    // Destroy all plugins
    const plugins = [...this.#plugins.values()]
    for (let i = plugins.length - 1; i >= 0; i--) {
      const { plugin, cleanupContext } = plugins[i]
      try {
        destroyPlugin(plugin, error => console.error(`Expose: plugin "${plugin.name}" failed to destroy`, error))
      } finally {
        cleanupContext()
        ownedPluginInstances.delete(plugin)
      }
    }
    this.#plugins.clear()

    if (this.#isOpen) {
      this.#releaseOpenResources()
    }

    this.#isOpen = false
    this.#toolbarButtons.clear()
    this.#slides = []
    this.#options = {}
    this.#ownerDocument = undefined
    this.#renderer = new SlideRenderer()
    this.#swipeBlocks.clear()
    this.#events.clear()
  }

  #cancelPendingFullscreenOpen() {
    const admission = this.#pendingFullscreenOpen
    this.#pendingFullscreenOpen = null
    admission?.cancel()
  }

  #assertAlive() {
    if (this.#destroyed) throw new Error('Expose is destroyed')
  }

  #assertNotClosing() {
    if (this.#closing) throw new Error('Expose is closing')
  }

  /* ═══════════════ DOM ═══════════════ */

  #buildDOM() {
    const document = this.#document
    this.#domController = this.#newController()
    const signal = this.#domController.signal
    // Overlay (root)
    this.#overlay = document.createElement('div')
    this.#overlay.className = 'expose'
    this.#overlay.style.opacity = '0'
    this.#overlay.setAttribute('role', 'dialog')
    this.#overlay.setAttribute('aria-modal', 'true')
    this.#overlay.setAttribute('aria-label', 'Image gallery')
    this.#overlay.tabIndex = -1

    if (this.#options.closeOnBackdrop) this.#bindBackdropDismissal(this.#overlay, signal)

    // A real zero-tabindex boundary lets native Tab enter and leave
    // shadow roots or iframes after the explicit positive-tabindex segment.
    // It is disabled for galleries without positive tab stops.
    const ordinaryGuard = document.createElement('span')
    ordinaryGuard.tabIndex = -1
    ordinaryGuard.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none'
    ordinaryGuard.addEventListener('focus', () => {
      if (this.#enteringOrdinary || lastItem(modalState(document).instances) !== this) return
      const focusable = this.#focusableElements()
      const last = lastItem(focusable.filter(isOuterPositive))
      if (!last) ordinaryGuard.tabIndex = -1
      ;(last ?? lastItem(focusable) ?? this.#overlay).focus({ preventScroll: true })
    }, { signal })
    this.#ordinaryGuard = ordinaryGuard
    this.#overlay.appendChild(ordinaryGuard)

    // Slide container
    this.#slideContainer = document.createElement('div')
    this.#slideContainer.className = 'expose__slides'
    this.#overlay.appendChild(this.#slideContainer)

    this.#syncNavigation()

    // Keyboard
    this.#keyHandler = (e) => {
      if (lastItem(modalState(document).instances) !== this || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        void this.close()
        return
      }
      if (e.key === 'Tab') {
        this.#trapFocus(e)
        return
      }
      // Inputs and application editors own their keyboard interactions,
      // including elements nested within a shadow root.
      if (e.ctrlKey || e.altKey || e.metaKey) return
      if (isControlEvent(e)) return
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && ownsHorizontalScroll(e, this.#slideContainer)) return

      switch (e.key) {
        case 'ArrowLeft':
          e.preventDefault()
          void this.prev()
          break
        case 'ArrowRight':
          e.preventDefault()
          void this.next()
          break
        case 'f':
        case 'F':
          e.preventDefault()
          this.#events.emit('fullscreen:toggle')
          break
      }
    }
    document.addEventListener('keydown', this.#keyHandler)

    // Touch/swipe
    this.#bindTouch()

    // Toolbar
    this.#toolbar = new Toolbar({ ...this.#options, ownerDocument: document }, { close: () => this.close() })
    // Buttons added by an icon factory are mounted immediately by toolbar.add().
    for (const btn of [...this.#toolbarButtons.values()]) {
      if (this.#toolbarButtons.get(btn.name) === btn) this.#toolbar.addButton(btn)
    }
    this.#toolbar.appendCloseButton()
    this.#overlay.appendChild(this.#toolbar.element)

    // Keydown inside an iframe never reaches this document. Catch a backwards
    // tab at the entrance to the dialog without reading the frame's contents.
    const guard = document.createElement('span')
    guard.tabIndex = 0
    guard.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none'
    guard.addEventListener('focus', () => {
      if (lastItem(modalState(document).instances) !== this) return
      const focusable = this.#focusableElements()
      // Backwards navigation from the first ordinary tab stop enters the
      // positive-tabindex segment before wrapping to the final control.
      const last = lastItem(focusable.filter(isOuterPositive)) ?? lastItem(focusable)
      ;(last ?? this.#overlay).focus({ preventScroll: true })
    }, { signal })
    signal.addEventListener('abort', () => guard.remove(), { once: true })
    document.body.appendChild(guard)
    document.body.appendChild(this.#overlay)
    this.#overlay.focus({ preventScroll: true })
  }

  #bindBackdropDismissal(overlay, signal) {
    // The full-size transparent wrappers cover the actual background. Only
    // renderer-owned wrappers qualify; application descendants never do.
    const isBackdrop = target => {
      if (target === overlay || target === this.#slideContainer) return true
      for (const { el, transformEl, contentEl } of this.#slideElements.values()) {
        if (el.style.display !== 'none' && (target === el || target === transformEl || target === contentEl)) return true
      }
      return false
    }
    let press = null
    const capture = { capture: true, signal }
    const trackMove = event => {
      if (!press || press.id !== event.pointerId) return
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) press.blocked = true
    }
    // Zoom captures the pointer on the slide wrapper even when the press
    // started on the image. Keep the true origin before it is retargeted.
    overlay.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) {
        if (press) press.blocked = true
        return
      }
      press = { id: event.pointerId, x: event.clientX, y: event.clientY,
        backdrop: isBackdrop(event.target), down: event, up: null, blocked: false,
        generation: this.#lifecycleVersion, index: this.#currentIndex }
    }, capture)
    overlay.addEventListener('pointermove', trackMove, capture)
    overlay.addEventListener('pointerup', event => {
      if (!press || press.id !== event.pointerId) return
      trackMove(event)
      press.up = event
      const document = overlay.ownerDocument
      const hit = typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(event.clientX, event.clientY) : event.target
      if (!isBackdrop(hit)) press.blocked = true
    }, capture)
    overlay.addEventListener('pointercancel', event => {
      if (press && press.id === event.pointerId) press.blocked = true
    }, capture)
    overlay.addEventListener('lostpointercapture', event => {
      if (press && press.id === event.pointerId && !press.up) press.blocked = true
    }, capture)
    overlay.addEventListener('click', event => {
      const gesture = press
      press = null
      if (event.defaultPrevented || !isBackdrop(event.target)) return
      // A synthesized direct click does not have a pointer sequence. Keep
      // the previous overlay/container behavior; real gestures must have
      // begun and ended on backdrop without a drag, pinch or consumption.
      if (event.detail !== 0) {
        if (gesture) {
          if (!gesture.backdrop || gesture.blocked || !gesture.up
            || gesture.down.defaultPrevented || gesture.up.defaultPrevented
            || gesture.generation !== this.#lifecycleVersion || gesture.index !== this.#currentIndex) return
        } else if (event.isTrusted || (event.target !== overlay && event.target !== this.#slideContainer)) return
      }
      void this.close()
    }, { signal })
  }

  #teardownDOM() {
    const document = this.#document
    // Keyboard
    if (this.#keyHandler) {
      document.removeEventListener('keydown', this.#keyHandler)
      this.#keyHandler = null
    }

    // Touch/swipe
    this.#unbindTouch()
    this.#domController?.abort()
    this.#domController = null

    this.#toolbar?.destroy()
    this.#toolbar = null

    this.#clearSlideElements()

    releaseFullscreen(document, this.#overlay)

    this.#overlay?.remove()
    this.#overlay = null
    this.#ordinaryGuard = null
    this.#enteringOrdinary = false
    this.#slideContainer = null
    this.#navPrev = null
    this.#navNext = null
    this.#previousFocus = null
  }

  #syncNavigation() {
    if (!this.#overlay) return
    if (!this.#options.navigation || this.#slides.length <= 1) {
      const focused = this.#document.activeElement
      const arrowFocused = focused && (focused === this.#navPrev || focused === this.#navNext)
      this.#navPrev?.remove()
      this.#navNext?.remove()
      this.#navPrev = null
      this.#navNext = null
      if (arrowFocused) this.#repairControlFocus(focused)
      return
    }
    if (!this.#navPrev) {
      this.#navPrev = this.#createNavButton('prev', svgIcon([["path",{"d":"M15 6l-6 6l6 6"}]], 28, true), () => this.prev())
      this.#overlay.appendChild(this.#navPrev)
    }
    if (!this.#navNext) {
      this.#navNext = this.#createNavButton('next', svgIcon([["path",{"d":"M9 6l6 6l-6 6"}]], 28, true), () => this.next())
      this.#overlay.appendChild(this.#navNext)
    }
  }

  #focusableElements() {
    const document = this.#document
    return [...this.#overlay.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])',
    )].filter(element => {
      if (element === this.#ordinaryGuard || !isHtmlElement(element) || element.getClientRects().length === 0) return false
      if (element.hasAttribute('tabindex') && element.tabIndex < 0) return false
      if (element.tagName === 'SUMMARY' && !element.hasAttribute('tabindex')
        && (firstDetailsSummary(element.parentElement) !== element || hasPositiveDetailsOwner(element))) return false
      if (element.matches(':disabled') || element.closest('[inert]') || hiddenByClosedDetails(element)) return false
      // offsetParent is null for *visible* position:fixed controls. Check
      // actual visibility rather than relying on that DOM property.
      const style = document.defaultView?.getComputedStyle(element) ?? globalThis.getComputedStyle(element)
      return style.visibility === 'visible'
    }).sort((a, b) => {
      const positiveA = isOuterPositive(a)
      const positiveB = isOuterPositive(b)
      if (positiveA && positiveB) return a.tabIndex - b.tabIndex
      if (positiveA !== positiveB) return positiveA ? -1 : 1
      return 0 // Stable DOM order for equal or ordinary tab indices.
    })
  }

  // Let the browser traverse nested native focus scopes (including a
  // details disclosure and its locally ordered children).
  // When one precedes the first ordinary control, let the browser navigate
  // back through that content. The focus guard handles the outer boundary.
  #canWrapBefore(first) {
    if (!this.#slideContainer.contains(first)) return false
    for (const element of this.#slideContainer.querySelectorAll('*')) {
      // An unchecked radio can be first in the DOM but not the native
      // Tab stop. Enter through the guard and let the browser select the
      // proper member (including when selection or form ownership changes).
      if (element === first) return !(element.tagName === 'INPUT' && element.type === 'radio' && element.name)
      if (element.shadowRoot || element.matches('iframe, video[controls], audio[controls]')) return false
      if (element.tagName === 'DETAILS' && element.tabIndex <= 0 && !hasPositiveDetailsOwner(element)
        && !hiddenByClosedDetails(element) && element.getClientRects().length) return false
    }
    return false
  }

  /** @param {KeyboardEvent} event */
  #trapFocus(event) {
    if (!this.#overlay) return
    const document = this.#document
    const focusable = this.#focusableElements()
    const positive = focusable.filter(isOuterPositive)
    if (this.#ordinaryGuard) this.#ordinaryGuard.tabIndex = positive.length ? 0 : -1
    if (focusable.length === 0) {
      event.preventDefault()
      this.#overlay.focus({ preventScroll: true })
      return
    }
    const first = focusable[0]
    const last = lastItem(focusable)
    const active = document.activeElement
    if (!this.#overlay.contains(active)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
      return
    }

    if (positive.length) {
      const index = positive.indexOf(active)
      const firstOrdinary = focusable[positive.length]
      if (active === this.#overlay) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (index >= 0) {
        if (event.shiftKey || index < positive.length - 1) {
          event.preventDefault()
          ;(event.shiftKey ? positive[index - 1] ?? last : positive[index + 1]).focus()
          return
        }
        // The browser would continue through the surrounding document's
        // zero-tabindex controls. Start at the dialog's ordinary sequence.
        if (firstOrdinary && this.#canWrapBefore(firstOrdinary)) {
          event.preventDefault()
          firstOrdinary.focus()
        } else {
          // Native traversal must reach shadow or iframe contents that are
          // absent from the outer document's focusable-element query.
          this.#enteringOrdinary = true
          try { this.#ordinaryGuard?.focus({ preventScroll: true }) }
          finally { this.#enteringOrdinary = false }
        }
        return
      }
      if (event.shiftKey && active === firstOrdinary && this.#canWrapBefore(firstOrdinary)) {
        event.preventDefault()
        lastItem(positive).focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
      return
    }

    if (event.shiftKey && (active === this.#overlay
      || (active === first && this.#canWrapBefore(first)))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      // Start native Tab navigation at the overlay, including embedded content.
      this.#overlay.focus({ preventScroll: true })
    }
  }

  #releaseOpenResources() {
    if (this.#releasingResources) return
    this.#releasingResources = true
    try {
      const document = this.#document
      const state = modalState(document)
      const wasTopmost = lastItem(state.instances) === this
      const previousFocus = this.#previousFocus
      this.#teardownDOM()
      const index = state.instances.lastIndexOf(this)
      if (index !== -1) state.instances.splice(index, 1)
      if (this.#bodyScrollLocked) {
        unlockBodyScroll(document)
        this.#bodyScrollLocked = false
      }

      const underneath = lastItem(state.instances)
      // Cleanup can synchronously close the top gallery while this lower
      // gallery is still tearing down. The final removal owns host focus.
      if (!underneath) {
        restoreFocus(document, state.rootFocus)
      } else if (wasTopmost && underneath.#overlay && !underneath.#releasingResources) {
        restoreFocus(document, previousFocus, underneath.#overlay)
      }
      if (state.instances.length === 0) {
        state.rootFocus = null
        modalStates.delete(document)
      }
    } finally {
      this.#releasingResources = false
    }
  }

  /** Revoke ownership before calling arbitrary renderer teardown. */
  #clearSlideElements() {
    const entries = [...this.#slideElements.values()]
    this.#slideElements.clear()
    for (const entry of entries) this.#disposeSlideEntry(entry)
  }

  #disposeSlideEntry(entry) {
    this.#activeMedia.delete(entry.el)
    try {
      observeTeardown(entry.cleanup?.(), reportSlideCleanup)
    } catch (error) {
      reportSlideCleanup(error)
    } finally {
      entry.el.remove()
    }
  }

  /* ═══════════════ Slides ═══════════════ */

  /**
   * @param {number} index
   */
  #renderSlide(index) {
    const container = this.#slideContainer
    if (!container || this.#destroyed || this.#closing || this.#slideElements.has(index)) return

    const slide = this.#slides[index]
    if (!slide) return

    const generation = this.#lifecycleVersion
    if (this.#renderingSlides.get(index) === generation) return
    this.#renderingSlides.set(index, generation)
    let rendered
    try {
      rendered = this.#renderer.render(slide)
    } finally {
      if (this.#renderingSlides.get(index) === generation) this.#renderingSlides.delete(index)
    }
    const { element, cleanup } = rendered

    // User render callbacks can replace slides or tear down the gallery.
    // Never attach obsolete content or leak its renderer-owned resources.
    if (this.#destroyed || this.#closing || this.#slideContainer !== container
      || this.#lifecycleVersion !== generation || this.#slides[index] !== slide) {
      this.#disposeSlideEntry({ el: element, cleanup })
      return
    }

    const document = this.#document
    const transformEl = document.createElement('div')
    transformEl.className = 'expose__slide-transform'
    transformEl.appendChild(element)

    const wrapper = document.createElement('div')
    wrapper.className = 'expose__slide'
    wrapper.style.display = 'none'
    wrapper.appendChild(transformEl)

    const entry = { el: wrapper, transformEl, contentEl: element, cleanup }
    // Connecting a custom element can synchronously replace or destroy its slide.
    // Register the wrapper first so reentrant teardown can release it.
    this.#slideElements.set(index, entry)
    container.appendChild(wrapper)
    if (this.#destroyed || this.#closing || this.#lifecycleVersion !== generation
      || this.#slideElements.get(index) !== entry) return

    this.#events.emit('slide:load', { index, element: wrapper })
  }

  /**
   * @param {number} index
   */
  #showSlide(index) {
    for (const [i, entry] of this.#slideElements) {
      entry.el.style.display = i === index ? '' : 'none'
    }
  }

  #preloadNeighbors() {
    if (this.#slideElements.size === this.#slides.length) return
    const index = this.#currentIndex
    const generation = this.#lifecycleVersion
    const isCurrent = () => !this.#closing && !this.#destroyed
      && this.#lifecycleVersion === generation && this.#currentIndex === index
    const preload = Math.min(this.#options.preload ?? 1, this.#furthestSlideDistance())
    for (let offset = 1; offset <= preload; offset++) {
      const next = this.#resolveIndex(index + offset)
      if (next !== null) this.#renderSlide(next)
      if (!isCurrent()) return
      const prev = this.#resolveIndex(index - offset)
      if (prev !== null && prev !== next) this.#renderSlide(prev)
      if (!isCurrent() || this.#slideElements.size === this.#slides.length) return
    }
  }

  #furthestSlideDistance() {
    const count = this.#slides.length
    return this.#options.loop ? Math.floor(count / 2)
      : Math.max(this.#currentIndex, count - 1 - this.#currentIndex)
  }

  /** Keep only the selected slide and its configured preload window. */
  #evictOutsideWindow() {
    if (this.#currentIndex < 0) return
    const preload = this.#options.preload ?? 1
    if (preload >= this.#furthestSlideDistance()) return
    const { loop } = this.#options
    const index = this.#currentIndex
    const count = this.#slides.length
    const generation = this.#lifecycleVersion
    const navigation = this.#navigationWindow
    const retained = navigation?.generation === generation ? navigation : null
    for (const [entryIndex, entry] of this.#slideElements) {
      // Reentrant additions can change the preload window while navigation
      // still needs both its outgoing slide and its pending destination.
      if (retained && (entryIndex === retained.from || entryIndex === retained.to)) continue
      const distance = Math.abs(entryIndex - index)
      if (distance <= preload || (loop && count - distance <= preload)) continue
      this.#slideElements.delete(entryIndex)
      this.#disposeSlideEntry(entry)
      // Cleanup callbacks may synchronously replace the slide collection.
      // The old eviction window must not consume the new generation's DOM.
      if (this.#destroyed || this.#closing || this.#lifecycleVersion !== generation
        || this.#currentIndex !== index || this.#slides.length !== count
        || this.#navigationWindow !== navigation) return
    }
  }

  #activateMedia(index) {
    const entry = this.#slideElements.get(index)
    if (!entry || this.#activeMedia.has(entry.el)) return
    // Reserve this visit before activating native media. A nested collection
    // publication may already have activated the wrapper during open().
    // The superseded opening continuation must not resume a user-paused video.
    this.#activeMedia.add(entry.el)
    for (const iframe of entry.el.querySelectorAll('iframe[data-expose-src]')) {
      if (iframe.dataset.exposeActive === 'true') continue
      iframe.src = iframe.dataset.exposeSrc
      iframe.dataset.exposeActive = 'true'
    }
    for (const video of entry.el.querySelectorAll('video[data-expose-autoplay]')) {
      try {
        const pending = video.play()
        if (pending?.catch) pending.catch(() => {})
      } catch { /* autoplay may be denied by browser policy */ }
    }
  }

  /**
   * @param {number} index
   * @param {1 | -1} direction
   */
  async #goToAnimated(index, direction) {
    const prevIndex = this.#currentIndex
    const lifecycleVersion = this.#lifecycleVersion
    // Let preload, cleanup and change callbacks finish observing one selection
    // before navigation requested by those callbacks can replace it.
    if (this.#publishingSlide) {
      await Promise.resolve()
      if (this.#lifecycleVersion !== lifecycleVersion || this.#currentIndex !== prevIndex
        || this.#isAnimating || this.#closing || !this.#isOpen) return
    }
    const retiredFocus = this.#focusedSlideControl(this.#slideElements.get(prevIndex)?.el ?? null)
    const navigation = { from: prevIndex, to: index, generation: lifecycleVersion }
    this.#navigationWindow = navigation
    this.#isAnimating = true

    let currentEntry
    let nextEntry
    try {
      this.#renderSlide(index)
      // slide:load callbacks may replace the entire collection or close the
      // overlay. Never resume navigation with entries from a newer generation.
      if (this.#lifecycleVersion !== lifecycleVersion || this.#destroyed
        || !this.#isOpen || this.#closing) return
      currentEntry = this.#slideElements.get(prevIndex)
      nextEntry = this.#slideElements.get(index)
      if (!nextEntry) throw new Error('Expose: navigation target could not be rendered')

      if (currentEntry) this.#stopMedia(currentEntry.el)
      this.#currentIndex = index
      this.#activateMedia(index)

      if (currentEntry && currentEntry !== nextEntry) {
        const animationController = this.#newController()
        this.#animationController = animationController
        try {
          await this.#animationManager.transition(
            currentEntry.el, nextEntry.el, direction, this.#getAnimationName(), animationController.signal,
          )
        } finally {
          if (this.#animationController === animationController) this.#animationController = null
        }
      }
    } catch (error) {
      reportError(failure => console.error('Expose: slide transition failed', failure), error)
    } finally {
      const stillCurrent = this.#lifecycleVersion === lifecycleVersion
      this.#resetTransitionStyles(currentEntry?.el, nextEntry?.el, stillCurrent)
      if (this.#navigationWindow === navigation) this.#navigationWindow = null
      if (stillCurrent) this.#isAnimating = false
    }

    this.#publishSlide(lifecycleVersion, false, retiredFocus)
  }

  #focusedSlideControl(container = this.#slideContainer) {
    // Document focus is retargeted at an open shadow host. Remember the
    // actual control so reusing its custom content can restore that control.
    const [active] = focusPath(this.#document)
    return active && container && containsFocusTarget(container, active) ? active : null
  }

  #publishSlide(generation, collectionChanged, retiredFocus = null) {
    const isCurrent = () => !this.#destroyed && this.#isOpen && !this.#closing
      && this.#lifecycleVersion === generation && this.#slideContainer !== null
    if (!isCurrent()) return
    const publishing = this.#publishingSlide
    this.#publishingSlide = true
    try {
      const index = this.#currentIndex
      if (collectionChanged) this.#renderSlide(index)
      if (!isCurrent() || !this.#slideElements.has(index)) return
      // An animation or collection teardown may already have blurred the
      // outgoing control. Prefer live focus, otherwise use the retired owner.
      const focused = this.#focusedSlideControl() ?? retiredFocus
      this.#showSlide(index)
      this.#preloadNeighbors()
      if (!isCurrent()) return
      this.#evictOutsideWindow()
      if (!isCurrent()) return
      if (collectionChanged) {
        // A retained wrapper may already own the current activation, or a
        // mutation during open() may publish it before its first activation.
        // Activate once per visit, before exposing the selected media to callbacks.
        this.#activateMedia(index)
        this.#syncNavigation()
      }
      if (!isCurrent()) return
      if (focused) {
        const selected = this.#slideElements.get(index)?.el
        const retained = selected && containsFocusTarget(selected, focused)
        if (!retained) this.#repairControlFocus(focused)
        else if (!this.#document.activeElement || this.#document.activeElement === this.#document.body) {
          // A released custom element may be reused by the new slide. Restore
          // its focused control if possible; a disabled control needs fallback.
          this.#repairControlFocus(focused, focused)
          if (isCurrent() && (!this.#document.activeElement || this.#document.activeElement === this.#document.body)) {
            this.#repairControlFocus(focused)
          }
        }
      }
      if (!isCurrent()) return
      this.#updateToolbar()
      if (isCurrent()) this.#events.emit('slide:change', { index, slide: this.#slides[index] })
    } finally {
      this.#publishingSlide = publishing
    }
  }

  #resetTransitionStyles(current, next, resetContainer) {
    for (const element of [current, next]) {
      if (!element) continue
      for (const prop of ['opacity', 'transform', 'transform-origin', 'filter', 'clip-path', 'z-index']) {
        element.style.removeProperty(prop)
      }
    }
    if (resetContainer && this.#slideContainer) this.#slideContainer.style.removeProperty('perspective')
  }

  #getAnimationName() {
    const view = this.#document?.defaultView
    const match = view?.matchMedia?.bind(view) ?? globalThis.matchMedia
    return typeof match === 'function' && match('(prefers-reduced-motion: reduce)').matches
      ? 'none' : this.#options.animation
  }

  #updateToolbar() {
    if (!this.#toolbar) return
    const slide = this.#slides[this.#currentIndex]
    if (!slide) return
    const toolbar = this.#toolbar
    const focused = this.#document.activeElement
    const toolbarFocused = focused && toolbar.element.contains(focused)
    toolbar.updateCounter(this.#currentIndex, this.#slides.length)
    toolbar.updateVisibility(slide)
    if (!this.#overlay || this.#closing || this.#destroyed || this.#toolbar !== toolbar) return
    if (toolbarFocused && (!toolbar.element.contains(focused) || focused.style?.display === 'none')) {
      this.#repairControlFocus(focused)
    }
    if (!this.#overlay || this.#closing || this.#destroyed || this.#toolbar !== toolbar) return

    // Navigation arrows visibility (only relevant when loop is off)
    if (!this.#options.loop) {
      const focused = this.#document.activeElement
      const showPrevious = this.#currentIndex > 0
      const showNext = this.#currentIndex < this.#slides.length - 1
      if (this.#navPrev) this.#navPrev.style.display = showPrevious ? '' : 'none'
      if (this.#navNext) this.#navNext.style.display = showNext ? '' : 'none'
      if (focused && focused === this.#navPrev && !showPrevious) {
        this.#repairControlFocus(focused, showNext ? this.#navNext : null)
      } else if (focused && focused === this.#navNext && !showNext) {
        this.#repairControlFocus(focused, showPrevious ? this.#navPrev : null)
      }
    }
  }

  #repairControlFocus(focused, replacement = null) {
    const document = this.#document
    // CSS hiding or DOM removal can blur a focused control to the body.
    // Avoid stealing focus from a newer modal or host focus handler.
    if (!focused || !this.#overlay || this.#closing || this.#destroyed || lastItem(modalState(document).instances) !== this) return
    const active = document.activeElement
    if (active && active !== focused && active !== document.body && !focusPath(document).includes(focused)) return
    ;(replacement?.isConnected ? replacement : this.#overlay).focus({ preventScroll: true })
  }

  /**
   * @param {string} dir
   * @param {import('./types.js').ToolbarIcon} icon
   * @param {() => void} onClick
   * @returns {HTMLButtonElement}
   */
  #createNavButton(dir, icon, onClick) {
    const btn = this.#document.createElement('button')
    btn.type = 'button'
    btn.className = `expose__nav expose__nav--${dir}`
    btn.setAttribute('aria-label', dir === 'prev' ? 'Previous slide' : 'Next slide')
    setToolbarIcon(btn, icon)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      onClick()
    }, { signal: this.#domController?.signal })
    return btn
  }

  /**
   * @param {HTMLElement} el
   */
  #stopMedia(el) {
    this.#activeMedia.delete(el)
    for (const video of el.querySelectorAll('video')) video.pause()
    for (const iframe of el.querySelectorAll('iframe[data-expose-src]')) {
      iframe.dataset.exposeActive = 'false'
      iframe.src = 'about:blank'
    }
  }

  /* ── Touch/swipe ── */

  #onTouchStart = (e) => {
    if (e.defaultPrevented || e.touches.length !== 1 || this.#swipeBlocks.size > 0
      || isControlEvent(e) || ownsHorizontalScroll(e, this.#slideContainer)) {
      return this.#onTouchCancel()
    }
    const t = e.touches[0]
    this.#touchStart = { x: t.clientX, y: t.clientY, time: Date.now(), id: t.identifier }
    this.#swiping = false
  }

  #onTouchMove = (e) => {
    if (e.defaultPrevented || e.touches.length !== 1 || this.#swipeBlocks.size > 0
      || e.touches[0].identifier !== this.#touchStart?.id) {
      return this.#onTouchCancel()
    }
    if (!this.#touchStart) return
    const t = e.touches[0]
    const dx = t.clientX - this.#touchStart.x
    const dy = t.clientY - this.#touchStart.y
    if (!this.#swiping && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
      this.#swiping = true
    }
    if (this.#swiping) e.preventDefault()
  }

  #onTouchEnd = (e) => {
    if (e.defaultPrevented || !this.#touchStart || !this.#swiping || this.#swipeBlocks.size > 0) {
      return this.#onTouchCancel()
    }
    const t = Array.from(e.changedTouches).find(touch => touch.identifier === this.#touchStart?.id)
    if (!t) {
      return this.#onTouchCancel()
    }
    const dx = t.clientX - this.#touchStart.x
    const elapsed = Date.now() - this.#touchStart.time
    this.#onTouchCancel()
    if (Math.abs(dx) >= 50 || (Math.abs(dx) > 30 && elapsed < 300)) {
      if (dx < 0) this.next(); else this.prev()
    }
  }

  #onTouchCancel = () => {
    this.#touchStart = null
    this.#swiping = false
  }

  #bindTouch() {
    if (!this.#slideContainer) return
    const signal = this.#domController?.signal
    this.#slideContainer.addEventListener('touchstart', this.#onTouchStart, { passive: true, signal })
    this.#slideContainer.addEventListener('touchmove', this.#onTouchMove, { passive: false, signal })
    this.#slideContainer.addEventListener('touchend', this.#onTouchEnd, { passive: true, signal })
    this.#slideContainer.addEventListener('touchcancel', this.#onTouchCancel, { passive: true, signal })
  }

  #unbindTouch() {
    if (!this.#slideContainer) return
    this.#slideContainer.removeEventListener('touchstart', this.#onTouchStart)
    this.#slideContainer.removeEventListener('touchmove', this.#onTouchMove)
    this.#slideContainer.removeEventListener('touchend', this.#onTouchEnd)
    this.#slideContainer.removeEventListener('touchcancel', this.#onTouchCancel)
    this.#touchStart = null
    this.#swiping = false
  }

  /**
   * @param {number} index
   * @returns {number | null}
   */
  #resolveIndex(index) {
    const len = this.#slides.length
    if (len === 0) return null

    if (this.#options.loop) {
      return ((index % len) + len) % len
    }

    if (index < 0 || index >= len) return null
    return index
  }
}
