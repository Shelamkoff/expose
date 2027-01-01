import { transitionPair, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('stack', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    return transitionPair(current, next, duration, signal, {
      incoming: 'scale(1.15)',
      outgoing: 'scale(0.75)',
      rest: { transform: 'scale(1)', opacity: '1' },
    })
  },
})
