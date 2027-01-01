import { revealSlide, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('iris', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    return revealSlide(current, next, 'circle(0% at 50% 50%)', 'circle(75% at 50% 50%)', duration, signal)
  },
})
