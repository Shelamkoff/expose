import { revealSlide, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('wipe', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    const start = direction === 1 ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)'
    return revealSlide(current, next, start, 'inset(0)', duration, signal)
  },
})
