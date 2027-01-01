import { transitionPair, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('drop', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    return transitionPair(current, next, duration, signal, {
      incoming: 'translate3d(0, -100%, 0)',
      outgoing: 'translate3d(0,100%,0)',
      rest: { transform: 'translate3d(0,0,0)' },
      fadeIn: false,
    })
  },
})
