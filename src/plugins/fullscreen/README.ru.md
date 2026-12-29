# Expose: fullscreen

```js
import { createFullscreen } from '@shelamkoff/expose'
const fullscreen = createFullscreen()
```

Добавляет кнопку Fullscreen API и shortcut F для верхней галереи. `fullscreen:change` следует браузерному событию; rejected request логируется без ложного active state.

При открытии другой галереи в том же документе сначала ожидается выход из полноэкранного режима, которым владеет нижний оверлей библиотеки. Если выход не завершился или остался другой владелец полноэкранного режима, новый `open()` отклоняется без открытия оверлея.
