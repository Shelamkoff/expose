import { transitionTiles, scatterTransform, fadeEnter, fadeExit } from './_helpers.js'
import { AnimationManager } from '../AnimationManager.js'

AnimationManager.register('scatter', {
  enter: fadeEnter,
  exit: fadeExit,
  transition(current, next, direction, duration, signal) {
    const half = duration / 2
    return transitionTiles(current, next, duration, signal, {
      cols: 5, rows: 4, half,
      enterFrom: ({ cx, cy }) => scatterTransform(cx, cy, -direction),
      animate({ el, cx, cy }, entering) {
        const delay = Math.random() * half * 0.25
        el.style.transition = entering
          ? `transform ${half * 0.75}ms cubic-bezier(.3,.6,.6,1) ${delay}ms,opacity ${half * 0.4}ms ease ${delay}ms`
          : `transform ${half * 0.75}ms cubic-bezier(.4,0,.7,.4) ${delay}ms,opacity ${half * 0.5}ms ease ${delay + half * 0.25}ms`
        el.style.transform = entering ? 'none' : scatterTransform(cx, cy, direction)
        el.style.opacity = entering ? '1' : '0'
      },
    })
  },
})
