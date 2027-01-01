# Expose: Autoplay

```js
import { createAutoplay } from '@shelamkoff/expose'
const autoplay = createAutoplay({ interval: 3000 })
```

Adds a toggle button and progress bar; autoplay starts only when the user toggles it or `start()` is called while the gallery is open and has more than one slide. The returned plugin exposes `start()`, `stop()`, `toggle()`, and `isActive()`. It waits for each navigation Promise before scheduling the next timeout, stops immediately at the final non-loop slide or when fewer than two slides remain, and clears its timer on close or destruction. A rejected navigation stops autoplay and reports the error to the console. `interval` must be positive. Reduced motion shows a static playback indicator. When motion is restored, the animated bar resumes the elapsed phase of the current countdown without restarting its timer.
