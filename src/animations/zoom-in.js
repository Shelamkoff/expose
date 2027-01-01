import { crossFade, cssTransition } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('zoom-in', {
  enter(overlay, duration, signal) {
    return cssTransition(overlay,
      () => { overlay.style.opacity = '0'; overlay.style.transform = 'scale3d(0.8, 0.8, 1)' },
      () => { overlay.style.opacity = '1'; overlay.style.transform = 'scale3d(1, 1, 1)' },
      duration,
      'transform,opacity',
      signal,
    )
  },
  exit(overlay, duration, signal) {
    return cssTransition(overlay,
      () => { overlay.style.opacity = '1'; overlay.style.transform = 'scale3d(1, 1, 1)' },
      () => { overlay.style.opacity = '0'; overlay.style.transform = 'scale3d(0.8, 0.8, 1)' },
      duration,
      'transform,opacity',
      signal,
    )
  },
  transition(current, next, direction, duration, signal) {
    return crossFade(current, next, duration, signal, {
      incoming: `scale3d(${direction === 1 ? '1.1, 1.1' : '0.9, 0.9'}, 1)`,
      outgoing: `scale3d(${direction === 1 ? '0.9, 0.9' : '1.1, 1.1'}, 1)`,
      rest: { transform: 'scale3d(1, 1, 1)', opacity: '1' },
    })
  },
})
