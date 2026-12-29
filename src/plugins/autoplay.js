import { svgIcon } from '../toolbarIcons.js'
const MAX_DELAY = 2_147_483_647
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
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  let timerHost = globalThis
  let active = false
  let destroying = false
  let session = 0
  let scheduleId = 0
  /** @type {HTMLElement | null} */
  let bar = null

  const interval = options.interval ?? 3000
  if (!Number.isFinite(interval) || interval <= 0) {
    throw new RangeError('Expose autoplay interval must be a positive number')
  }

  function showBar() {
    if (!bar) return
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

  function restartBar() {
    if (!bar || !active) return
    bar.classList.remove('expose__autoplay-bar--active')
    void bar.offsetWidth
    bar.style.animationDuration = interval + 'ms'
    bar.classList.add('expose__autoplay-bar--active')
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
    if (destroying) return false
    if (!ctx?.isOpen() || isAtEnd(ctx)) {
      stop()
      return false
    }
    if (active) return true
    active = true
    const c = ctx
    try {
      schedule(c)
    } catch (error) {
      // A failed start must not claim playback without a timer.
      active = false
      session++
      syncInactiveUi()
      throw error
    }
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
    session++
    if (timer !== null) {
      timerHost.clearTimeout(timer)
      timer = null
    }
    ctx?.toolbar.setToggleState('autoplay', false)
    hideBar()
    ctx?.emit('autoplay:stop')
    return true
  }

  function toggle() {
    if (active) stop()
    else start()
  }

  function reportTimerFailure(error, scheduledSession) {
    if (session !== scheduledSession || !active) return
    stop()
    console.error('Expose: autoplay timer failed', error)
  }

  function reschedule(context) {
    const scheduledSession = session
    try {
      schedule(context)
    } catch (error) {
      reportTimerFailure(error, scheduledSession)
    }
  }

  /** @param {import('../types').PluginContext} context */
  function schedule(context) {
    // A slide change replaces the timer without ending pending navigation.
    const scheduledSession = session
    const id = ++scheduleId
    if (timer !== null) timerHost.clearTimeout(timer)
    timer = null
    if (!active) return
    timerHost = context.getOverlay?.()?.ownerDocument?.defaultView ?? context.options?.ownerDocument?.defaultView ?? globalThis
    // Native timers wrap longer intervals. Account for time spent in
    // background tabs before scheduling the final part of the wait.
    const now = () => (timerHost.performance ?? globalThis.performance).now()
    const deadline = interval > MAX_DELAY ? now() + interval : null
    const advance = async () => {
      if (session !== scheduledSession || id !== scheduleId) return
      if (deadline !== null) {
        const remaining = deadline - now()
        if (remaining > 0) {
          timer = null
          try {
            timer = timerHost.setTimeout(advance, Math.min(remaining, MAX_DELAY))
          } catch (error) {
            reportTimerFailure(error, scheduledSession)
          }
          return
        }
      }
      timer = null
      if (!active || !context.isOpen()) return
      if (isAtEnd(context)) {
        stop()
        return
      }
      try {
        await context.next()
      } catch (error) {
        // Navigation can settle after a stop, close or restart.
        if (session !== scheduledSession) return
        stop()
        console.error('Expose: autoplay navigation failed', error)
        return
      }
      if (session === scheduledSession && active && timer === null) reschedule(context)
    }
    timer = timerHost.setTimeout(advance, Math.min(interval, MAX_DELAY))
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

      unsubs.push(
        context.on('open', () => {
          const overlay = context.getOverlay()
          if (!overlay) return

          bar = (overlay.ownerDocument ?? globalThis.document).createElement('div')
          bar.className = 'expose__autoplay-bar'
          bar.style.display = 'none'
          overlay.appendChild(bar)
          if (active) showBar()
        }),

        context.on('slide:change', () => {
          if (!active) return
          if (isAtEnd(context)) {
            stop()
            return
          }
          reschedule(context)
          restartBar()
        }),

        context.on('slides:change', () => {
          if (!active) return
          if (isAtEnd(context)) {
            stop()
            return
          }
          reschedule(context)
          restartBar()
        }),

        context.on('close', () => {
          stop()
          bar?.remove()
          bar = null
        }),
      )
    },

    destroy() {
      if (!ctx || destroying) return
      // stop() dispatches synchronously. An observer must not reopen this
      // installation while its timer, toolbar and listeners are retiring.
      destroying = true
      try {
        try {
          stop()
        } finally {
          unsubs.forEach(fn => fn())
          unsubs = []
          bar?.remove()
          bar = null
          ctx.toolbar.remove('autoplay')
        }
      } finally {
        ctx = null
        timerHost = globalThis
        destroying = false
      }
    },

    start,
    stop,
    toggle,
    isActive() { return active },
  }
}
