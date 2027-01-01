import { crossFade, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('rotate', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    return crossFade(current, next, duration, signal, {
      incoming: `rotate(${-direction * 90}deg) scale(0.5)`,
      outgoing: `rotate(${direction * 90}deg) scale(0.5)`,
      rest: { transform: 'rotate(0) scale(1)' },
    })
  },
})
