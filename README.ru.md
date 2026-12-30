# @shelamkoff/expose

[![Quality](https://github.com/Shelamkoff/expose/actions/workflows/quality.yml/badge.svg?branch=master)](https://github.com/Shelamkoff/expose/actions/workflows/quality.yml)
[![версия npm](https://img.shields.io/npm/v/%40shelamkoff%2Fexpose)](https://www.npmjs.com/package/@shelamkoff/expose)
[![Онлайн-демо](https://img.shields.io/badge/demo-live-4357b4)](https://shelamkoff.github.io/expose/)
[![Лицензия MIT](https://img.shields.io/badge/license-MIT-2ea44f)](./LICENSE)

Независимая от UI-фреймворков полноэкранная галерея и lightbox для изображений, видео, встроенных страниц и контента приложения. Она предоставляет асинхронную навигацию, именованные анимации, управляемую панель действий, типизированные события, управление фокусом и прокруткой, а также подключаемые плагины в виде ESM-пакета для современных браузеров.

[Онлайн-демо](https://shelamkoff.github.io/expose/) · [npm](https://www.npmjs.com/package/@shelamkoff/expose) · [English README](./README.md)

## Возможности

- Слайды с изображениями, видео, iframe и контентом приложения.
- Именованные переходы и плагины масштаба, миниатюр, подписей, автопоказа, трансформации, скачивания и полноэкранного режима.
- Управление с клавиатуры и жестами, восстановление фокуса и безопасная блокировка прокрутки.
- Независимый от фреймворков JavaScript API с объявлениями TypeScript.

## Установка

```bash
npm install @shelamkoff/expose
```

Один раз подключите обязательные стили:

```js
import '@shelamkoff/expose/styles.css'
```

Экспорт `exposeStylesUrl` позволяет приложению самостоятельно создать элемент `<link>`.

В режиме разработки Vite получает адрес CSS через `?url`, в том числе при предварительной сборке зависимостей. Если ваш сборщик не поддерживает `?url`, используйте обычный импорт `@shelamkoff/expose/styles.css` и стандартную точку входа ESM.

## Быстрый старт

```js
import {
  Expose,
  createCaptions,
  createFullscreen,
  createThumbnails,
  createZoom,
} from '@shelamkoff/expose'
import '@shelamkoff/expose/styles.css'

const gallery = new Expose([
  {
    src: '/photos/forest.jpg',
    thumb: '/photos/forest-thumb.jpg',
    alt: 'Лес',
    caption: 'Зимний лес',
  },
  {
    src: {
      type: 'video',
      url: '/video/trailer.mp4',
      poster: '/video/poster.jpg',
    },
  },
], {
  toolbar: ['counter'],
  counterFormat: '{current} / {total}',
  plugins: [
    createCaptions(),
    createThumbnails(),
    createZoom(),
    createFullscreen(),
  ],
})

const unsubscribe = gallery.on('slide:change', ({ index, slide }) => {
  console.log(index, slide.caption)
})

await gallery.open(0)

// При освобождении ресурсов:
unsubscribe()
await gallery.close()
gallery.destroy()
```

Методы `open()`, `close()`, `next()`, `prev()` и `goTo()` асинхронны, потому что ожидают завершения текущей анимации. Используйте `await`, если последующее состояние приложения зависит от завершения операции.

## Источники слайда

```ts
interface SlideData {
  src: string | ImageSource | VideoSource | IFrameSource | RenderFunction
  caption?: string
  thumb?: string
  alt?: string
  download?: string | boolean
  preview?: string | (() => HTMLElement)
}
```

### Изображение

```js
const imageSlide = {
  src: {
    type: 'image',
    url: '/photo.jpg',
    srcset: '/photo-640.jpg 640w, /photo-1280.jpg 1280w',
    sizes: '100vw',
  },
  alt: 'Доступное описание',
}
```

### Видео

```js
const videoSlide = {
  src: {
    type: 'video',
    url: '/clip.mp4',
    autoplay: false,
    muted: false,
    loop: false,
    poster: '/poster.jpg',
  },
}
```

### Встроенная страница

```js
const iframeSlide = {
  src: {
    type: 'iframe',
    title: 'Интерактивная карта',
    url: 'https://example.com/embed',
    allow: 'fullscreen',
    sandbox: 'allow-scripts allow-same-origin',
  },
}
```

Укажите описательный `src.title` для iframe. Если он не задан или пуст, используется первое непустое значение `slide.alt`, `slide.caption` или резервный текст "Embedded content".

### Пользовательский рендеринг

```js
const customSlide = {
  src: () => {
    const element = document.createElement('article')
    element.textContent = 'Контент приложения'

    return {
      element,
      destroy() {
        // Освободите ресурсы рендерера здесь.
      },
    }
  },
}
```

Тип строкового адреса определяется по расширению. Если адрес неоднозначен, передавайте объект с явным `type`. Функция рендеринга может вернуть `HTMLElement` или объект `{ element, destroy }`. Возврат должен быть синхронным: Promise вызывает ошибку рендеринга; отклонение Promise перехватывается.

## Конфигурация

| Поле | Тип | По умолчанию | Назначение |
| --- | --- | --- | --- |
| `loop` | `boolean` | `true` | Переносит навигацию через границы списка. |
| `navigation` | `boolean` | `true` | Показывает стрелки назад и вперёд. Клавиатура и жесты настраиваются отдельно. |
| `closeOnBackdrop` | `boolean` | `true` | Закрывает галерею при нажатии на видимый фон вне контента слайда, но не при перемещении, свайпе или перетаскивании. |
| `animation` | `string` | `'fade'` | Имя зарегистрированной анимации. |
| `animationDuration` | `number` | `300` | Неотрицательная длительность в миллисекундах. |
| `preload` | `number` | `1` | Число соседних слайдов, сохраняемых с каждой стороны; остальные освобождаются. |
| `startIndex` | `number` | `0` | Начальный индекс, если `open()` вызван без аргумента. |
| `toolbar` | `ToolbarItem[]` | `[]` | Счётчик `'counter'` и пользовательские кнопки. |
| `counterFormat` | `string` | `'{current} / {total}'` | Шаблон счётчика. Подставляются все вхождения `{current}` и `{total}`; анимируется только первое текущее число. |
| `plugins` | `ExposePlugin[]` | `[]` | Плагины, устанавливаемые при создании. |

Некорректная конфигурация или структура слайда приводит к синхронному исключению при создании или изменении данных. Счётчик всегда прокручивается вверх, включая переход с последнего слайда на первый.

## Публичный API

| Метод | Результат | Назначение |
| --- | --- | --- |
| `Expose.registerAnimation(name, animation)` | `void` | Регистрирует глобальную именованную анимацию. |
| `use(plugin)` | `this` | Устанавливает плагин, пока галерея закрыта. |
| `getPlugin(name)` | плагин или `undefined` | Возвращает публичный объект установленного плагина. |
| `open(index?)` | `Promise<void>` | Создаёт и открывает оверлей. Для пустой галереи ничего не делает. |
| `close()` | `Promise<void>` | Закрывает оверлей. Повторные вызовы используют уже выполняющуюся операцию. |
| `next()` / `prev()` | `Promise<void>` | Переходит на один слайд, если галерея открыта и не анимируется. |
| `goTo(index)` | `Promise<void>` | Переходит к допустимому индексу. |
| `getIndex()` | `number` | Возвращает текущий индекс или `-1`, если слайд не выбран. |
| `getSlide()` | слайд или `null` | Возвращает текущий слайд. |
| `getSlides()` | `SlideData[]` | Возвращает защитную копию массива. |
| `setSlides(slides)` | `void` | Заменяет все слайды. Пустой массив закрывает открытую галерею. |
| `addSlide(slide)` | `void` | Добавляет слайд в конец. |
| `removeSlide(index)` | `void` | Удаляет слайд, если переход не выполняется. Удаление последнего закрывает галерею. |
| `isOpen()` | `boolean` | Возвращает состояние оверлея. |
| `on` / `off` / `once` | подписка на события | Управляет обработчиками; `on` и `once` возвращают функции отписки. |
| `destroy()` | `void` | Навсегда освобождает анимации, плагины, DOM оверлея, блокировку прокрутки и обработчики. |

Слайды разрешено менять в открытой галерее, кроме этапа закрытия и указанного ограничения `removeSlide()`. При `setSlides()` сначала публикуется выбранный слайд новой коллекции, затем выполняется навигация, запрошенная из очистки рендерера или обработчика загрузки слайда. Вложенная замена или закрытие отменяют устаревшие запросы навигации. Пустая замена или удаление последнего слайда закрывает галерею, даже если очистка рендерера или обработчик добавляет слайды для следующего открытия, если только её не отменяет вложенная замена. После `destroy()` экземпляр использовать нельзя.

Несколько галерей совместно используют блокировку прокрутки документа со счётчиком владельцев. При открытии новой галереи в том же документе, если нижняя галерея владеет полноэкранным режимом, `open()` сначала ожидает выхода именно из этого режима. Если выход не завершился, Promise отклоняется без создания нового оверлея и перехвата фокуса. `close()` или `destroy()` отменяет ожидающее открытие; сторонний полноэкранный элемент при этом не закрывается. Глобальные клавиши обрабатывает только верхняя открытая галерея. После закрытия последней галереи фокус возвращается к исходному элементу страницы. Если навигация или изменение коллекции скрывает либо удаляет сфокусированный элемент слайда, фокус возвращается к диалогу, если он не сохранён в выбранном контенте и приложение не перенесло его на другой элемент. При повторном использовании сфокусированного элемента пользовательского контента фокус сохраняется и внутри открытых shadow DOM. В нативных элементах details с обычной позицией в порядке Tab элементы раскрытия сохраняют локальный порядок браузера, а скрытые потомки пропускаются. Положительный tabindex самого details сохраняет прежнюю политику внешнего порядка; нативный локальный порядок в такой конфигурации не гарантируется.

Одновременно сохраняется не более `2 * preload + 1` отрисованных слайдов (или меньше, если слайдов недостаточно). При повторном открытии слайда его рендерер может вызываться снова, поэтому пользовательские рендереры должны освобождать ресурсы в `destroy()`. Соседние видео не воспроизводятся автоматически; неактивные iframe не загружаются до выбора. Медиа активируется один раз при каждом выборе отрисованного слайда; изменение коллекции с сохранением уже активного слайда не возобновляет видео, поставленное на паузу вручную. При настройке `prefers-reduced-motion: reduce` анимации заменяются на `none`. Счётчик обновляется без прокрутки, а полоса автопоказа становится статическим индикатором. При восстановлении движения она показывает прошедшую часть текущего интервала без перезапуска таймера.

## События

| Событие | Данные |
| --- | --- |
| `open` / `open:complete` | `{ index }` |
| `close` / `close:complete` | без данных |
| `slide:change` | `{ index, slide }` |
| `slide:load` | `{ index, element }` |
| `slides:change` | `{ slides }` |
| `zoom:change` | `{ scale }` |
| `fullscreen:change` | `{ active }` |
| `rotate` | `{ rotation }` |
| `flip` | `{ flipH, flipV }` |
| `autoplay:start` / `autoplay:stop` | без данных |
| `destroy` | без данных |

## Владение документом

Используйте `new Expose(slides, { ownerDocument: iframe.contentDocument })`, чтобы открыть галерею внутри same-origin iframe. Стек модальных окон, клавиатурный ввод, блокировка прокрутки, восстановление фокуса и DOM встроенных плагинов принадлежат указанному документу. Подключите CSS в нём же. Пользовательский рендерер слайда получает документ первым аргументом.

## Кнопки панели действий

```js
const gallery = new Expose(slides, {
  toolbar: [
    'counter',
    {
      name: 'copy-link',
      title: 'Копировать ссылку',
      icon: '<svg viewBox="0 0 24 24" aria-hidden="true">...</svg>',
      visible: slide => typeof slide.src === 'string',
      async onClick() {
        await navigator.clipboard.writeText(location.href)
      },
    },
  ],
})
```

Кнопка также может определять `className`, `toggle`, `active` и `onStateChange(active)`. Имена кнопок должны быть уникальны. Строка `icon` вставляется как доверенный HTML. Вместо строки можно передать `icon: ownerDocument => ownerDocument.createElement('span')` или вернуть отсоединённый SVG-элемент. `onStateChange` поддерживает тот же тип иконки. Все встроенные элементы управления создаются через DOM API и работают при строгой политике Trusted Types без HTML-политики.

## Анимации

Анимация реализует `enter`, `exit` и `transition`. Каждый метод может вернуть промис и получает необязательный `AbortSignal` последним аргументом:

```js
Expose.registerAnimation('instant', {
  enter(overlay) {
    overlay.style.opacity = '1'
  },
  exit(overlay) {
    overlay.style.opacity = '0'
  },
  transition(current, next) {
    current.hidden = true
    next.hidden = false
  },
})
```

При отмене сигнала остановите принадлежащие анимации таймеры и кадры. Исключение пользовательской анимации перехватывается, после чего галерея восстанавливает устойчивое визуальное состояние. При сбое актуальной enter-анимации оверлей восстанавливает исходные inline-стили transform, transform-origin, filter, clip-path, perspective, z-index и transition и становится видимым; остальные стили приложения и успешные пользовательские анимации не сбрасываются.

## Встроенные плагины

- [Подписи](src/plugins/captions/README.ru.md) — подписи слайдов.
- [Зум](src/plugins/zoom/README.ru.md) — масштабирование и перемещение изображений.
- [Миниатюры](src/plugins/thumbnails/README.ru.md) — навигация по миниатюрам.
- [Автовоспроизведение](src/plugins/autoplay/README.ru.md) — интервальное переключение.
- [Преобразования](src/plugins/transform/README.ru.md) — поворот и отражение.
- [Скачивание](src/plugins/download/README.ru.md) — скачивание или открытие источника.
- [Полный экран](src/plugins/fullscreen/README.ru.md) — интеграция с Fullscreen API.

Хуки плагина синхронные. Если `install(context)` возвращает Promise, Expose выбрасывает `TypeError`. Ошибки отклонённых Promise из хуков удаления записываются при очистке. Плагин устанавливается при закрытой галерее, а его экземпляр принадлежит одной активной галерее. Откат установки и уничтожение галереи отзывают контекст.

## Создание плагина

```js
export function createSharePlugin() {
  let context = null

  return {
    name: 'share',

    install(pluginContext) {
      context = pluginContext
      pluginContext.toolbar.add({
        name: 'share',
        title: 'Поделиться',
        icon: '<svg viewBox="0 0 24 24" aria-hidden="true">...</svg>',
        visible: slide => pluginContext.resolveType(slide.src) === 'image',
        async onClick() {
          const slide = pluginContext.getSlide()
          const source = typeof slide?.src === 'object' ? slide.src.url : slide?.src
          if (typeof source === 'string' && navigator.share) {
            try {
              await navigator.share({ url: source })
            } catch {
              // Отмена пользователем ожидаема.
            }
          }
        },
      })
    },

    destroy() {
      context = null
    },
  }
}
```

Замороженный контекст плагина предоставляет подписки с автоматическим владением, асинхронную навигацию, состояние и настройки только для чтения, актуальные ссылки на DOM оверлея и слайда, управляемую регистрацию кнопок, `gestures.setSwipeBlocked(boolean)` для блокировки навигации во время жестов zoom/pan и `resolveType(source)`. При ошибке установки и при уничтожении галереи подписки и кнопки удаляются автоматически. Глобальные обработчики, наблюдатели, таймеры, кадры, объектные URL, сторонние объекты и DOM за пределами управляемого оверлея остаются ответственностью плагина.

## Граница безопасности

Адреса медиа проверяются до назначения DOM. Активные схемы отклоняются. Встроенные страницы допускают относительные, HTTP- и HTTPS-адреса, но не документы `data:` и `blob:`. Политика пользовательского `sandbox` остаётся ответственностью приложения. Явное `sandbox: ''` включает наиболее строгий sandbox, отсутствие поля оставляет iframe без ограничений sandbox. Клавиши из сфокусированного iframe другого происхождения не могут обрабатываться родительской страницей браузера; закрыть галерею можно кнопкой панели. Функции рендеринга и HTML иконок считаются доверенным кодом разработчика; проверяйте или очищайте используемые там данные приложения.

## Демо

Онлайн-демо использует локальную копию MIT-модуля EventBus (`assets/event-bus.js`) и не требует стороннего CDN для загрузки JavaScript. Сам npm-пакет продолжает использовать зависимость `@shelamkoff/event-bus`.

[Откройте онлайн-демо](https://shelamkoff.github.io/expose/), чтобы проверить разные типы слайдов, анимации, действия панели и встроенные плагины.

Локальный демо-сервер запрещает доступ к скрытым конфигурационным файлам и Git-метаданным. Для локального запуска той же страницы:

```bash
npm install
npm run demo
```

Откройте `http://127.0.0.1:4173/`.

## Проверка качества

```bash
npm ci
npx playwright install chromium
npm run check
```

## Экспорты пакета

- `@shelamkoff/expose` — JavaScript API и объявления TypeScript.
- `@shelamkoff/expose/styles.css` — обязательные стили галереи.
- `@shelamkoff/expose/package.json` — метаданные пакета.

## Лицензия

MIT.
