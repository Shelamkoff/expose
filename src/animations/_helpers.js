/**
 * Run a CSS transition via inline styles.
 * @param {HTMLElement} el
 * @param {() => void} setup — set initial styles
 * @param {() => void} go — set target styles (triggers transition)
 * @param {number} duration
 * @param {string} [props='transform,opacity']
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function cssTransition(el, setup, go, duration, props = 'transform,opacity', signal) {
  const view = el.ownerDocument?.defaultView ?? globalThis
  if (signal?.aborted) return Promise.reject(createAbortError())
  const reset = () => { el.style.transition = '' }
  try {
    setup()
    el.offsetHeight // eslint-disable-line no-unused-expressions
    el.style.transition = props.split(',').map(p => `${p.trim()} ${duration}ms ease`).join(',')
    go()
  } catch (error) {
    reset()
    return Promise.reject(error)
  }
  return waitForTimer(duration, signal, view, reset)
}

/**
 * Run a callback on the next animation frame, unless the operation is aborted.
 * @param {() => void} callback
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function animationFrame(callback, signal, view = globalThis) {
  return animationFrames(() => { callback(); return false }, signal, view)
}

/** The step returns true while more frames are needed. Reset synchronously
 * before an abort listener can hand the same elements to a new transition. */
export function animationFrames(step, signal, view, reset = undefined) {
  return new Promise((resolve, reject) => {
    let frame = null
    let settled = false
    const finish = (...errors) => {
      if (settled) return
      settled = true
      try { signal?.removeEventListener('abort', onAbort) } catch (error) { errors.push(error) }
      try { if (frame !== null) view.cancelAnimationFrame(frame) } catch (error) { errors.push(error) }
      try { reset?.(errors.length === 0) } catch (error) { errors.push(error) }
      if (errors.length) reject(errors[0])
      else resolve()
    }
    const onAbort = () => finish(createAbortError())
    const schedule = () => {
      if (settled) return
      frame = view.requestAnimationFrame(tick)
      if (settled) view.cancelAnimationFrame(frame)
    }
    const tick = timestamp => {
      if (settled) return
      frame = null
      try {
        if (step(timestamp)) schedule()
        else finish()
      } catch (error) { finish(error) }
    }
    if (signal?.aborted) return onAbort()
    try {
      signal?.addEventListener('abort', onAbort, { once: true })
      schedule()
    } catch (error) { finish(error) }
  })
}

/**
 * Wait for a duration, unless the operation is aborted.
 * @param {number} duration
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function animationDelay(duration, signal, view = globalThis) {
  return waitForTimer(duration, signal, view)
}

function waitForTimer(duration, signal, view, reset) {
  return new Promise((resolve, reject) => {
    let timer = null
    let settled = false
    const finish = (...failures) => {
      if (settled) return
      settled = true
      // Attempt every release. Preserve the original cancellation or
      // scheduling error, even if a host cleanup hook also fails.
      try { signal?.removeEventListener('abort', onAbort) } catch (error) { failures.push(error) }
      try { if (timer !== null) view.clearTimeout(timer) } catch (error) { failures.push(error) }
      try { reset?.() } catch (error) { failures.push(error) }
      if (failures.length) reject(failures[0])
      else resolve()
    }
    const onAbort = () => finish(createAbortError())
    if (signal?.aborted) return onAbort()

    try {
      signal?.addEventListener('abort', onAbort, { once: true })
      if (settled) return
      timer = view.setTimeout(() => finish(), duration)
      if (settled) view.clearTimeout(timer)
    } catch (error) {
      finish(error)
    }
  })
}

/** @returns {Error} */
export function createAbortError() {
  if (typeof DOMException === 'function') return new DOMException('Animation aborted', 'AbortError')
  const error = new Error('Animation aborted')
  error.name = 'AbortError'
  return error
}

/**
 * Create a grid of tile divs over an image, each showing a portion via background-image.
 * @param {HTMLImageElement} img
 * @param {HTMLElement} container
 * @param {number} cols
 * @param {number} rows
 * @param {AbortSignal} [signal]
 */
export function scatterTiles(img, container, cols, rows, signal) {
  const cr = container.getBoundingClientRect()
  const ir = img.getBoundingClientRect()
  const document = container.ownerDocument ?? globalThis.document
  const grid = document.createElement('div')
  grid.style.cssText = 'position:absolute;inset:0;z-index:5;pointer-events:none'
  const tw = ir.width / cols, th = ir.height / rows
  const ox = ir.left - cr.left, oy = ir.top - cr.top
  const tiles = []
  const imageUrl = img.currentSrc || img.src
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const el = document.createElement('div')
      el.style.cssText =
        `position:absolute;left:${ox + c * tw}px;top:${oy + r * th}px;` +
        `width:${tw}px;height:${th}px;will-change:transform,opacity;backface-visibility:hidden`
      el.style.backgroundImage = `url("${imageUrl}")`
      el.style.backgroundSize = `${ir.width}px ${ir.height}px`
      el.style.backgroundPosition = `${-c * tw}px ${-r * th}px`
      grid.appendChild(el)
      tiles.push({ el, cx: c - cols / 2 + 0.5, cy: r - rows / 2 + 0.5, col: c, row: r })
    }
  }
  container.appendChild(grid)
  const visibility = img.style.visibility
  img.style.visibility = 'hidden'
  // Release synchronously on cancellation, before another slide can reuse
  // the image. A delayed finally must not reset its new visibility.
  let released = false
  const dispose = () => {
    if (released) return
    released = true
    signal?.removeEventListener('abort', dispose)
    img.style.visibility = visibility
    grid.remove()
  }
  if (signal?.aborted) dispose()
  else signal?.addEventListener('abort', dispose, { once: true })
  return { grid, tiles, dispose }
}

/** @typedef {ReturnType<typeof scatterTiles>['tiles'][number]} Tile */
/** Run the same two image phases for tiled transitions. Each animation
 * controls its grid, timing and tile styles. Both grids belong to this run.
 * @param {HTMLElement} current
 * @param {HTMLElement} next
 * @param {number} duration
 * @param {AbortSignal | undefined} signal
 * @param {{ cols: number, rows: number, half: number,
 *   enterFrom: (tile: Tile) => string, animate: (tile: Tile, entering: boolean) => void }} effect
 */
export async function transitionTiles(current, next, duration, signal, effect) {
  if (duration === 0) {
    current.style.display = 'none'
    next.style.display = ''
    return
  }
  const img = current.querySelector('img')
  if (!img) return transitionPair(current, next, duration, signal)

  const view = current.ownerDocument?.defaultView ?? globalThis
  const { cols, rows, half, enterFrom, animate } = effect
  const first = scatterTiles(img, current, cols, rows, signal)
  let second
  try {
    await animationFrame(() => first.tiles.forEach(tile => animate(tile, false)), signal, view)
    await animationDelay(half, signal, view)
    if (signal?.aborted) return
    first.dispose()
    current.style.display = 'none'
    next.style.display = ''

    const nextImg = next.querySelector('img')
    if (!nextImg) return
    second = scatterTiles(nextImg, next, cols, rows, signal)
    for (const tile of second.tiles) {
      tile.el.style.transform = enterFrom(tile)
      tile.el.style.opacity = '0'
    }
    await animationFrame(() => second.tiles.forEach(tile => animate(tile, true)), signal, view)
    await animationDelay(half, signal, view)
  } finally {
    first.dispose()
    second?.dispose()
  }
}

export function scatterTransform(cx, cy, dir) {
  const spread = 100 + Math.random() * 120
  const tx = cx * spread * dir + (Math.random() - 0.5) * 60
  const ty = cy * spread + (Math.random() - 0.5) * 60
  const rot = (Math.random() - 0.5) * 120
  const sc = 0.2 + Math.random() * 0.3
  return `translate(${tx}px,${ty}px) rotate(${rot}deg) scale(${sc})`
}

/**
 * Fade enter reused by tile-based animations.
 * @param {HTMLElement} overlay
 * @param {number} duration
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function fadeEnter(overlay, duration, signal) {
  return cssTransition(overlay,
    () => { overlay.style.opacity = '0' },
    () => { overlay.style.opacity = '1' },
    duration,
    'transform,opacity',
    signal,
  )
}

/**
 * Fade exit reused by tile-based animations.
 * @param {HTMLElement} overlay
 * @param {number} duration
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function fadeExit(overlay, duration, signal) {
  return cssTransition(overlay,
    () => { overlay.style.opacity = '1' },
    () => { overlay.style.opacity = '0' },
    duration,
    'transform,opacity',
    signal,
  )
}

/**
 * Reveal the next slide through an animated CSS clip path.
 * @param {HTMLElement} current
 * @param {HTMLElement} next
 * @param {string} from
 * @param {string} to
 * @param {number} duration
 * @param {AbortSignal} [signal]
 */
export async function revealSlide(current, next, from, to, duration, signal) {
  next.style.display = ''
  next.style.opacity = '1'
  next.style.zIndex = '2'
  next.style.clipPath = from
  await cssTransition(next, () => {}, () => { next.style.clipPath = to }, duration, 'clip-path', signal)
  if (signal?.aborted) return
  current.style.display = 'none'
  next.style.clipPath = ''
  next.style.zIndex = ''
}

/**
 * Move the outgoing and incoming slides together, with optional fades.
 * @param {HTMLElement} current
 * @param {HTMLElement} next
 * @param {number} duration
 * @param {AbortSignal} [signal]
 * @param {{ incoming: string, outgoing: string, rest: {transform: string, opacity?: string},
 *   fadeIn?: boolean, fadeOut?: boolean }} [motion]
 * @returns {Promise<void>}
 */
export async function transitionPair(current, next, duration, signal, motion) {
  const fadeIn = motion?.fadeIn !== false
  next.style.display = ''
  next.style.opacity = fadeIn ? '0' : '1'
  if (motion) next.style.transform = motion.incoming
  await Promise.all([
    cssTransition(current,
      () => Object.assign(current.style, motion?.rest ?? { opacity: '1' }),
      () => {
        if (motion?.fadeOut !== false) current.style.opacity = '0'
        if (motion) current.style.transform = motion.outgoing
      },
      duration, 'transform,opacity', signal,
    ),
    cssTransition(next,
      () => {},
      () => {
        if (fadeIn) next.style.opacity = '1'
        if (motion) next.style.transform = motion.rest.transform
      },
      duration, 'transform,opacity', signal,
    ),
  ])
  if (signal?.aborted) return
  current.style.display = 'none'
  current.style.opacity = ''
  if (fadeIn) next.style.opacity = ''
  if (motion) {
    current.style.transform = ''
    next.style.transform = ''
  }
}

export { transitionPair as crossFade, transitionPair as fadeFallback }
