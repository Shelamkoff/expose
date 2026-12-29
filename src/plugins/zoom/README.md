# Expose: Zoom

```js
import { createZoom } from '@shelamkoff/expose'
const zoom = createZoom({ min: 1, max: 4, step: 0.5 })
```

Adds toolbar controls, wheel zoom, pointer pan, two-pointer pinch, and double-click toggle between the configured minimum and a higher available scale for image slides. The plugin exposes `zoomIn()`, `zoomOut()`, and `getScale()`; zoom commands have no effect without an attached selected image in an open session, and outside an open session `getScale()` returns the configured minimum. Defaults are `min: 1`, `max: 4`, and `step: 0.5`; finite options must satisfy `1 <= min <= max` and `step > 0`. Images remain pannable at a configured minimum above 1x; magnified images retain ownership of swipe gestures until zoom detaches. Zoom resets on slide change and is released on close. Double-click zoom uses the browser-recognized gesture; unrelated clicks and clicks after panning do not form a library-defined double-click.

A pointer press or active pointer movement already canceled by the application is ignored by zoom. A captured gesture still releases on pointerup, cancellation or loss of pointer capture; the next accepted movement of an active gesture uses its ordinary absolute geometry.
