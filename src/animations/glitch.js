import { animationFrames, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('glitch', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    const view = current.ownerDocument?.defaultView ?? globalThis
    if (duration === 0) {
      current.style.display = 'none'
      next.style.display = ''
      next.style.opacity = ''
      return
    }
    const STEPS = 8
    const step = duration / STEPS
    next.style.display = ''
    next.style.opacity = '0'

    let i = 0
    let start = null
    return animationFrames(ts => {
      start ??= ts
      const elapsed = ts - start
      const newI = Math.min(STEPS, Math.floor(elapsed / step) + 1)

      if (newI > i) {
        i = newI
        const progress = i / STEPS
        const showNext = progress > 0.4 && (progress > 0.7 || Math.random() > 0.4)
        const jx = (Math.random() - 0.5) * 20 * (1 - progress)
        const jy = (Math.random() - 0.5) * 10 * (1 - progress)

        if (showNext) {
          next.style.opacity = '1'
          next.style.transform = i < STEPS ? `translate(${jx}px,${jy}px)` : ''
          current.style.opacity = String(Math.max(0, 1 - progress * 1.5))
        } else {
          next.style.opacity = '0'
          current.style.opacity = '1'
          current.style.transform = `translate(${jx}px,${jy}px)`
        }
      }
      return i < STEPS
    }, signal, view, completed => {
      current.style.opacity = ''
      current.style.transform = ''
      next.style.opacity = ''
      next.style.transform = ''
      current.style.display = completed ? 'none' : ''
      next.style.display = completed ? '' : 'none'
    })
  },
})
