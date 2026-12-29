# Expose: Transform

```js
import { createTransform } from '@shelamkoff/expose'
const transform = createTransform()
```

Adds image-only controls for clockwise/counter-clockwise rotation in 90-degree steps and horizontal/vertical flipping. The returned plugin exposes `rotateCW()`, `rotateCCW()`, `flipH()`, and `flipV()`. Commands have no effect unless the gallery is open and the selected image is rendered. Per-slide transform state is kept while navigating and cleared on close or whenever the slide collection changes.
