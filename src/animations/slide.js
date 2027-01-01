import { cssTransition, transitionPair } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('slide', {
  enter(overlay, duration, signal) {
    return cssTransition(overlay,
      () => { overlay.style.opacity = '0'; overlay.style.transform = 'translate3d(0, 30px, 0)' },
      () => { overlay.style.opacity = '1'; overlay.style.transform = 'translate3d(0, 0, 0)' },
      duration,
      'transform,opacity',
      signal,
    )
  },
  exit(overlay, duration, signal) {
    return cssTransition(overlay,
      () => { overlay.style.opacity = '1'; overlay.style.transform = 'translate3d(0, 0, 0)' },
      () => { overlay.style.opacity = '0'; overlay.style.transform = 'translate3d(0, 30px, 0)' },
      duration,
      'transform,opacity',
      signal,
    )
  },
  transition(current, next, direction, duration, signal) {
    const offset = direction === 1 ? '100%' : '-100%'
    const offsetReverse = direction === 1 ? '-100%' : '100%'

    return transitionPair(current, next, duration, signal, {
      incoming: `translate3d(${offset}, 0, 0)`,
      outgoing: `translate3d(${offsetReverse}, 0, 0)`,
      rest: { transform: 'translate3d(0, 0, 0)' },
      fadeIn: false, fadeOut: false,
    })
  },
})
