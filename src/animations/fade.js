import { fadeEnter, fadeExit, fadeFallback } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('fade', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, _direction, duration, signal) {
    return fadeFallback(current, next, duration, signal)
  },
})
