import { svgIcon } from '../toolbarIcons.js'
const ICONS = {
  play: svgIcon([["path",{"d":"M7 4v16l13 -8l-13 -8"}]], 20, true),
  pause: svgIcon([["path",{"d":"M6 6a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -12"}],["path",{"d":"M14 6a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1l0 -12"}]], 20, true),
}

/**
 * Autoplay plugin - automatic slide progression with progress bar.
 *
 * @param {object} [options]
 * @param {number} [options.interval=3000] - ms between slides
 * @returns {import('../types').ExposePlugin}
 */
export function createAutoplay(options = {}) {
  /** @type {import('../types').PluginContext | null} */
  let ctx = null
  /** @type {Array<() => void>} */
  let unsubs = []
  /** @type {{ host: Pick<typeof globalThis, 'clearTimeout'>, id: ReturnType<typeof setTimeout> | null } | null} */
  let pending = null
  let active = false
  /** @type {HTMLElement | null} */
  let bar = null

  const interval = options.interval ?? 3000
  if (!Number.isFinite(interval) || interval <= 0) {
    throw new RangeError('Expose autoplay interval must be a positive number')
  }

  function showBar() {
    if (!bar || !active) return
    bar.style.display = ''
    bar.style.animationDuration = interval + 'ms'
    bar.classList.remove('expose__autoplay-bar--active')
    void bar.offsetWidth
    bar.classList.add('expose__autoplay-bar--active')
  }

  function hideBar() {
    if (!bar) return
    bar.classList.remove('expose__autoplay-bar--active')
    bar.style.display = 'none'
  }

  function cancelStep() {
    const step = pending
    pending = null
    if (step?.id != null) step.host.clearTimeout(step.id)
  }

  function syncInactiveUi() {
    ctx?.toolbar.setToggleState('autoplay', false)
    hideBar()
  }

  function isAtEnd(context) {
    const count = context.getSlideCount()
    return count <= 1 || (!context.options?.loop && context.getIndex() >= count - 1)
  }

  function start() {
    if (!ctx?.isOpen() || isAtEnd(ctx)) {
      stop()
      return false
    }
    if (active) return true
    active = true
    const c = ctx
    schedule(c)
    c.toolbar.setToggleState('autoplay', true)
    showBar()
    c.emit('autoplay:start')
    return true
  }

  function stop() {
    if (!active) {
      syncInactiveUi()
      return false
    }
    active = false
    cancelStep()
    ctx?.toolbar.setToggleState('autoplay', false)
    hideBar()
    ctx?.emit('autoplay:stop')
    return true
  }

  function toggle() {
    if (active) stop()
    else start()
  }

  /** @param {import('../types').PluginContext} context
   * @param {number} [remaining]
   */
  function schedule(context, remaining = interval) {
    cancelStep()
    if (!active) return
    const host = context.getOverlay?.()?.ownerDocument?.defaultView ?? context.options?.ownerDocument?.defaultView ?? globalThis
    // Keep ownership through next(). A stopped session may finish after a restart.
    const step = { host, id: /** @type {ReturnType<typeof setTimeout> | null} */ (null) }
    pending = step
    // A native timer converts delays above the signed 32-bit limit to near zero.
    const delay = Math.min(remaining, 2147483647)
    step.id = host.setTimeout(async () => {
      if (pending !== step) return
      step.id = null
      if (!active || !context.isOpen()) return
      if (remaining > delay) {
        schedule(context, remaining - delay)
        return
      }
      if (isAtEnd(context)) {
        stop()
        return
      }
      try {
        await context.next()
      } catch (error) {
        if (pending === step) stop()
        try { console.error('Expose: autoplay navigation failed', error) } catch {}
        return
      }
      if (pending !== step) return
      schedule(context)
      showBar()
    }, delay)
  }

  return {
    name: 'autoplay',

    install(context) {
      ctx = context

      context.toolbar.add({
        name: 'autoplay',
        icon: ICONS.play,
        title: 'Autoplay',
        toggle: true,
        onClick: () => toggle(),
        onStateChange: (isActive) => isActive ? ICONS.pause : ICONS.play,
      })

      const onSlidesChanged = () => {
        if (!active) return
        if (isAtEnd(context)) {
          stop()
          return
        }
        // A slide event can arrive before the current navigation settles.
        if (pending?.id === null) return
        schedule(context)
        showBar()
      }

      unsubs.push(
        context.on('open', () => {
          const overlay = context.getOverlay()
          if (!overlay) return

          bar = (overlay.ownerDocument ?? globalThis.document).createElement('div')
          bar.className = 'expose__autoplay-bar'
          bar.style.display = 'none'
          overlay.appendChild(bar)
        }),

        context.on('slide:change', onSlidesChanged),
        context.on('slides:change', onSlidesChanged),

        context.on('close', () => {
          stop()
          bar?.remove()
          bar = null
        }),
      )
    },

    destroy() {
      stop()
      unsubs.forEach(fn => fn())
      unsubs = []
      bar?.remove()
      bar = null
      ctx?.toolbar.remove('autoplay')
      ctx = null
    },

    start,
    stop,
    toggle,
    isActive() { return active },
  }
}
