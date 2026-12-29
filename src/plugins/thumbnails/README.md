# Expose: Thumbnails

```js
import { createThumbnails } from '@shelamkoff/expose'
const plugin = createThumbnails({ width: 60, height: 45 })
```

Creates an accessible, auto-scrolling thumbnail strip. Explicit `slide.thumb`, image-source fallbacks, and video poster fallbacks pass through the gallery URL policy; a video URL itself is not used as an image thumbnail. Width and height default to `60 × 45` and must be positive finite numbers. The strip rebuilds after `slides:change` and is removed on close.

A strip resize keeps the previously visible active thumbnail in view (or the
focused thumbnail when keyboard focus is inside the strip), without moving
focus or overriding deliberate scrolling away from the active item.

Rebuilding a strip also keeps its focused thumbnail visible, even when it is
far away from the selected slide. Explicit slide navigation still reveals
the active thumbnail.
