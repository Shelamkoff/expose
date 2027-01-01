import { crossFade, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('swirl', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    return crossFade(current, next, duration, signal, {
      incoming: `scale(0) rotate(${-direction * 180}deg)`,
      outgoing: `scale(0) rotate(${direction * 180}deg)`,
      rest: { transform: 'scale(1) rotate(0)' },
    })
  },
})
