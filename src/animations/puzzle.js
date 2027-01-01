import { transitionTiles, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('puzzle', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    const cols = 6, rows = 4
    const half = Math.max(duration, 350)
    const maxDist = cols + rows - 2
    return transitionTiles(current, next, duration, signal, {
      cols, rows, half,
      enterFrom: () => 'scale(0.3) rotate(-15deg)',
      animate({ el, col, row }, entering) {
        const dist = direction === 1 ? col + row : maxDist - col - row
        const delay = (dist / maxDist) * half * 0.7
        el.style.transition = `transform ${half * 0.5}ms ease ${delay}ms, opacity ${half * 0.4}ms ease ${delay}ms`
        el.style.transform = entering ? 'none' : 'scale(0.3) rotate(15deg)'
        el.style.opacity = entering ? '1' : '0'
      },
    })
  },
})
