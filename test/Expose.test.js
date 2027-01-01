import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { Expose } from '../src/Expose.js'
import { createAutoplay } from '../src/plugins/autoplay.js'
import { createFullscreen, createCaptions, createThumbnails } from '../src/plugins/index.js'

// Small DOM fixture for deterministic lifecycle assertions; browser gestures
// and layout remain covered by tests/browser/lifecycle.js.
class Element {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.parentElement = null
    this.className = ''
    this.dataset = {}
    this.attributes = new Map()
    this.handlers = new Map()
    const propertyName = property => property.startsWith('--') ? property : property.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
    this.style = {
      getPropertyValue(property) { return this[propertyName(property)] ?? '' },
      getPropertyPriority() { return '' },
      setProperty(property, value) { this[propertyName(property)] = value },
      removeProperty(property) { this[propertyName(property)] = '' },
    }
    this.classList = {
      add: name => { this.className += ' ' + name },
      remove: name => { this.className = this.className.split(' ').filter(value => value !== name).join(' ') },
      contains: name => this.className.split(' ').includes(name),
      toggle: (name, enabled) => {
        if (enabled) this.classList.add(name)
        else this.classList.remove(name)
      },
    }
  }

  appendChild(element) {
    element.remove()
    element.parentElement = this
    this.children.push(element)
    return element
  }

  replaceChildren(...elements) {
    for (const element of [...this.children]) element.remove()
    for (const element of elements) this.appendChild(element)
  }
  get parentNode() { return this.parentElement }
  get ownerDocument() { return globalThis.document }
  get nodeType() { return 1 }

  remove() {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter(child => child !== this)
    this.parentElement = null
  }

  setAttribute(name, value) { this.attributes.set(name, value) }
  removeAttribute(name) { this.attributes.delete(name) }
  addEventListener(type, handler) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set())
    this.handlers.get(type).add(handler)
  }
  removeEventListener(type, handler) { this.handlers.get(type)?.delete(handler) }
  dispatchEvent(event) {
    event.target ??= this
    for (const handler of this.handlers.get(event.type) ?? []) handler(event)
  }
  get offsetHeight() { return this.style.display === 'none' ? 0 : 100 }
  get offsetWidth() { return 100 }
  get offsetParent() { return this.parentElement }
  getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 } }
  get isConnected() {
    let node = this
    while (node) {
      if (node === globalThis.document?.body) return true
      node = node.parentElement
    }
    return false
  }
  contains(node) {
    while (node) {
      if (node === this) return true
      node = node.parentElement
    }
    return false
  }
  focus() { globalThis.document.activeElement = this }
  pause() { this.paused = true }
  play() { this.paused = false; return Promise.resolve() }
  load() {}
  scrollBy() {}
  get innerHTML() { return this._html ?? '' }
  set innerHTML(value) { this._html = value; if (value === '') this.children = [] }
  get textContent() { return this._text ?? '' }
  set textContent(value) { this._text = value }

  #matches(selector) {
    const match = /^(\w+)?(?:\.([\w-]+))?(?:\[data-([\w-]+)\])?$/.exec(selector)
    if (!match) return false
    if (match[1] && this.tagName !== match[1].toUpperCase()) return false
    if (match[2] && !this.classList.contains(match[2])) return false
    if (match[3]) {
      const key = match[3].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
      return Object.hasOwn(this.dataset, key)
    }
    return true
  }

  querySelectorAll(selector) {
    const results = []
    const visit = node => {
      for (const child of node.children) {
        if (child.#matches(selector)) results.push(child)
        visit(child)
      }
    }
    visit(this)
    return results
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}

async function withDOM(run) {
  const old = { document: globalThis.document, HTMLElement: globalThis.HTMLElement, location: globalThis.location, matchMedia: globalThis.matchMedia }
  const root = new Element('html')
  const body = new Element('body')
  root.appendChild(body)
  const document = {
    body,
    documentElement: root,
    baseURI: 'https://example.test/',
    activeElement: null,
    fullscreenElement: null,
    createElement: name => new Element(name),
    createElementNS: (_namespace, name) => new Element(name),
    addEventListener() {},
    removeEventListener() {},
    querySelector: selector => body.querySelector(selector),
    querySelectorAll: selector => body.querySelectorAll(selector),
    exitFullscreen: async () => {},
  }
  const button = new Element('button')
  body.appendChild(button)
  document.activeElement = button
  globalThis.document = document
  globalThis.HTMLElement = Element
  globalThis.location = { href: document.baseURI }
  globalThis.matchMedia = () => ({ matches: false })
  try { return await run({ document, button }) } finally {
    Object.assign(globalThis, old)
  }
}

const slides = count => Array.from({ length: count }, (_, index) => ({ src: `/image-${index}.jpg` }))

test('removeSlide keeps an open non-preloaded gallery visible', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(3), { preload: 0, animation: 'none' })
  try {
    await gallery.open(0)
    gallery.removeSlide(0)
    assert.equal(gallery.getIndex(), 0)
    assert.equal(gallery.getSlide().src, '/image-1.jpg')
    assert.equal(document.querySelectorAll('.expose__slide').length, 1)
    assert.equal(document.querySelector('.expose__slide').style.display, '')
    await gallery.goTo(1)
    gallery.removeSlide(1)
    assert.equal(gallery.getIndex(), 0)
    assert.equal(gallery.getSlide().src, '/image-1.jpg')
    assert.equal(document.querySelectorAll('.expose__slide').length, 1)
  } finally { gallery.destroy() }
}))

test('removing a preloaded slide does not resurrect it when its cleanup appends a slide', async () => withDOM(async ({ document }) => {
  const [first, next, appended] = slides(3)
  let renderCount = 0
  let cleanupCount = 0
  const retired = {
    src: () => {
      renderCount++
      return {
        element: document.createElement('article'),
        destroy() {
          if (++cleanupCount === 1) gallery.addSlide(appended)
        },
      }
    },
  }
  const gallery = new Expose([first, retired, next], { animation: 'none', preload: 1, loop: false })
  try {
    await gallery.open(0)
    gallery.removeSlide(1)
    await gallery.goTo(1)
    assert.deepEqual(gallery.getSlides(), [first, next, appended])
    assert.equal(gallery.getSlide(), next)
    const visible = document.querySelectorAll('.expose__slide').filter(el => el.style.display !== 'none')
    assert.deepEqual(visible.map(el => el.querySelector('img')?.src), [next.src])
    assert.equal(renderCount, 1)
    assert.equal(cleanupCount, 1)
  } finally { gallery.destroy() }
}))

test('Ogg video URLs open as videos without an explicit media type', async () => withDOM(async ({ document }) => {
  const url = '/media/Clip.OGV?download=1#t=2'
  const gallery = new Expose([{ src: url }], { animation: 'none' })
  try {
    await gallery.open()
    const video = document.querySelector('video')
    assert.ok(video, 'the .ogv video path should select the native video renderer')
    assert.equal(video.src, url)
    assert.equal(video.controls, true)
    assert.equal(document.querySelector('img'), null)
  } finally { gallery.destroy() }
}))

test('removing neighboring slides does not resume a manually paused autoplay video', async () => withDOM(async ({ document }) => {
  const [before, after] = slides(2)
  const selected = { src: { type: 'video', url: '/local.mp4', autoplay: true } }
  const replacement = { src: { type: 'video', url: '/next.mp4', autoplay: true } }
  const gallery = new Expose([before, selected, after, replacement], { animation: 'none', preload: 1, loop: false })
  try {
    await gallery.open(1)
    const activeVideo = () => document.querySelectorAll('.expose__slide')
      .find(el => el.style.display !== 'none')?.querySelector('video')
    const video = activeVideo()
    assert.equal(video.paused, false)
    video.pause()
    let resumes = 0
    video.play = () => { resumes++; video.paused = false; return Promise.resolve() }
    gallery.removeSlide(2)
    assert.equal(activeVideo(), video)
    assert.equal(video.paused, true)
    gallery.removeSlide(0)
    assert.equal(gallery.getSlide(), selected)
    assert.equal(activeVideo(), video)
    assert.equal(video.paused, true)
    assert.equal(resumes, 0)
    gallery.removeSlide(0)
    assert.equal(gallery.getSlide(), replacement)
    assert.notEqual(activeVideo(), video)
    assert.equal(activeVideo().paused, false)
  } finally { gallery.destroy() }
}))

test('rendered slide count remains limited when traversing a large gallery', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(80), { preload: 1, animation: 'none', loop: false })
  try {
    await gallery.open()
    for (let index = 1; index < 80; index++) {
      await gallery.goTo(index)
      assert.ok(document.querySelectorAll('.expose__slide').length <= 3, `too many slides after ${index}`)
    }
  } finally { gallery.destroy() }
}))

test('looping preloads both wrapped sides and evicts only distant slides', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(6), { preload: 2, animation: 'none' })
  const loaded = []
  gallery.on('slide:load', ({ index }) => loaded.push(index))

  try {
    await gallery.open(0)
    assert.deepEqual(loaded, [0, 1, 5, 2, 4])
    await gallery.goTo(3)
    assert.deepEqual(loaded, [0, 1, 5, 2, 4, 3])
    const mounted = document.querySelectorAll('.expose__image').map(image => image.src).sort()
    assert.deepEqual(mounted, [1, 2, 3, 4, 5].map(index => `/image-${index}.jpg`))
  } finally { gallery.destroy() }
}))

test('a live custom renderer element cannot be moved into a second slide', async t => withDOM(async ({ document }) => {
  const logged = t.mock.method(console, 'error', () => {})
  const element = document.createElement('article')
  let disposed = 0
  const shared = { element, destroy() { disposed++ } }
  const renderer = () => shared
  const gallery = new Expose([{ src: renderer }, { src: renderer }], { animation: 'none', preload: 1 })
  try {
    await gallery.open(0)
    const entries = document.querySelectorAll('.expose__slide')
    assert.equal(entries[0].querySelector('article'), element)
    assert.equal(entries[1].querySelector('.expose__slide-content--custom').textContent, 'Render error')
    assert.equal(logged.mock.calls.length, 1)
    assert.equal(disposed, 0)
    await gallery.close()
    assert.equal(disposed, 1)
    gallery.setSlides([{ src: renderer }])
    await gallery.open()
    assert.equal(document.querySelector('article'), element)
    await gallery.close()
    assert.equal(disposed, 2)
  } finally { gallery.destroy() }
}))

test('evicted custom renderers release their owned resources', async () => withDOM(async ({ document }) => {
  let destroyed = 0
  const custom = Array.from({ length: 9 }, () => ({
    src: () => ({ element: document.createElement('article'), destroy: () => { destroyed++ } }),
  }))
  const gallery = new Expose(custom, { preload: 0, animation: 'none' })
  try {
    await gallery.open()
    await gallery.goTo(5)
    assert.equal(destroyed, 1)
    assert.equal(document.querySelectorAll('.expose__slide').length, 1)
  } finally { gallery.destroy() }
  assert.equal(destroyed, 2)
}))

test('only the active iframe is loaded; outgoing iframe becomes inert', async () => withDOM(async ({ document }) => {
  const gallery = new Expose([
    { src: { type: 'iframe', url: 'https://example.test/embed' } },
    { src: '/image.jpg' },
  ], { animation: 'none', preload: 1 })
  try {
    await gallery.open(1)
    let iframe = document.querySelector('iframe')
    assert.equal(iframe.src, 'about:blank')
    await gallery.goTo(0)
    iframe = document.querySelector('iframe')
    assert.equal(iframe.src, 'https://example.test/embed')
    await gallery.goTo(1)
    assert.equal(iframe.src, 'about:blank')
  } finally { gallery.destroy() }
}))

test('close prevents navigation during its same-tick microtask gap', async () => withDOM(async () => {
  const gallery = new Expose(slides(2), { animation: 'none' })
  try {
    await gallery.open()
    const closing = gallery.close()
    await gallery.next()
    assert.equal(gallery.getIndex(), 0)
    await closing
    assert.equal(gallery.isOpen(), false)
  } finally { gallery.destroy() }
}))

test('closing from the first preloaded slide stops invoking further renderers', async () => withDOM(async ({ document }) => {
  const rendered = []
  const gallery = new Expose([0, 1, 2].map(index => ({
    src() {
      rendered.push(index)
      return document.createElement('div')
    },
  })), { preload: 1, animation: 'none' })

  try {
    let closing
    gallery.on('slide:load', ({ index }) => {
      if (index === 1) closing = gallery.close()
    })
    await gallery.open(0)
    await closing
    assert.deepEqual(rendered, [0, 1])
    assert.equal(gallery.isOpen(), false)
  } finally { gallery.destroy() }
}))

test('adding a slide from a renderer does not render the same preloaded slide twice', async () => withDOM(async ({ document }) => {
  let additions = 0
  let renders = 0
  let disposals = 0
  const gallery = new Expose([
    ...slides(1),
    {
      src() {
        renders++
        if (additions++ === 0) gallery.addSlide({ src: '/extra.jpg' })
        return { element: document.createElement('div'), destroy() { disposals++ } }
      },
    },
  ], { preload: 1, animation: 'none' })

  try {
    await gallery.open(0)
    assert.equal(gallery.getSlides().length, 3)
    assert.equal(renders, 1)
    assert.equal(document.querySelectorAll('.expose__slide').length, 3)
  } finally { gallery.destroy() }
  assert.equal(disposals, 1)
}))

test('adding a slide whose preload replaces the collection skips the obsolete change event', async () => withDOM(async () => {
  const replacement = { src: '/replacement.jpg' }
  const gallery = new Expose(slides(1), { preload: 1, animation: 'none' })
  const events = []
  gallery.on('slide:load', ({ index }) => {
    if (index === 1) gallery.setSlides([replacement])
  })
  gallery.on('slides:change', ({ slides: current }) => events.push(current))

  try {
    await gallery.open(0)
    gallery.addSlide({ src: '/addition.jpg' })
    assert.deepEqual(gallery.getSlides(), [replacement])
    assert.deepEqual(events, [[replacement]])
  } finally { gallery.destroy() }
}))

test('adding a slide from the navigation target load keeps that target mounted', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(3), { preload: 0, animation: 'none' })
  gallery.on('slide:load', ({ index }) => {
    if (index === 2) gallery.addSlide({ src: '/addition.jpg' })
  })

  try {
    await gallery.open(0)
    await gallery.goTo(2)
    assert.equal(gallery.getIndex(), 2)
    assert.equal(document.querySelector('.expose__image')?.src, '/image-2.jpg')
    assert.equal(gallery.getSlides().length, 4)
  } finally { gallery.destroy() }
}))

test('adding a slide during navigation keeps the outgoing wrapper until the transition ends', async () => withDOM(async ({ document }) => {
  let release
  let started
  const pending = new Promise(resolve => { release = resolve })
  const transitionStarted = new Promise(resolve => { started = resolve })
  Expose.registerAnimation('pending-slide-addition-test', {
    enter() {},
    exit() {},
    transition(current) {
      started(current)
      return pending
    },
  })
  const gallery = new Expose(slides(3), { preload: 0, animation: 'pending-slide-addition-test' })

  try {
    await gallery.open(0)
    const navigation = gallery.goTo(2)
    const outgoing = await transitionStarted
    gallery.addSlide({ src: '/addition.jpg' })
    assert.ok(outgoing.isConnected, 'the active transition still needs the outgoing slide')
    release()
    await navigation
    assert.equal(outgoing.isConnected, false)
    assert.equal(document.querySelector('.expose__image')?.src, '/image-2.jpg')
  } finally {
    release()
    gallery.destroy()
  }
}))

test('reduced-motion counter updates immediately without retaining a rolling transition', async () => withDOM(async ({ document }) => {
  globalThis.matchMedia = () => ({ matches: true })
  const gallery = new Expose(slides(3), { animation: 'fade', toolbar: ['counter'] })
  try {
    await gallery.open()
    await gallery.goTo(1)
    const number = document.querySelector('.expose__counter-num')
    assert.equal(number.textContent, '2')
    assert.ok(!number.style.transform)
    assert.ok(!number.style.opacity)
    assert.equal(number.style.transition, 'none')
  } finally { gallery.destroy() }
}))

test('autoplay started by an earlier open callback displays its progress bar', async () => withDOM(async ({ document }) => {
  const autoplay = createAutoplay({ interval: 60000 })
  const gallery = new Expose(slides(3), { animation: 'none' })
  gallery.on('open', () => autoplay.start())
  gallery.use(autoplay)
  const bar = () => document.querySelector('.expose__autoplay-bar')
  try {
    await gallery.open()
    assert.equal(autoplay.isActive(), true)
    assert.equal(bar().style.display, '')
    assert.equal(bar().classList.contains('expose__autoplay-bar--active'), true)
    await gallery.next()
    assert.equal(bar().style.display, '')
    autoplay.stop()
    assert.equal(bar().style.display, 'none')
  } finally { gallery.destroy() }
}))

test('closing refuses autoplay starts from code, stop listeners and the outgoing toolbar', async () => withDOM(async ({ document }) => {
  const autoplay = createAutoplay()
  const gallery = new Expose(slides(3), { animation: 'none', plugins: [autoplay] })
  const starts = []
  gallery.on('autoplay:start', () => starts.push(gallery.getIndex()))
  try {
    await gallery.open()
    const closing = gallery.close()
    assert.equal(autoplay.start(), false)
    await closing
    await gallery.open()
    assert.equal(autoplay.start(), true)
    gallery.once('autoplay:stop', () => autoplay.start())
    gallery.once('close', () => {
      document.querySelector('button[data-name]').dispatchEvent({ type: 'click', stopPropagation() {} })
    })
    await gallery.close()
    assert.deepEqual(starts, [0])
    assert.equal(autoplay.isActive(), false)
    await gallery.open()
    assert.equal(autoplay.start(), true)
  } finally { gallery.destroy() }
}))

test('a close:complete listener can reopen and render the gallery immediately', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(3), { preload: 0, animation: 'none' })
  try {
    await gallery.open(0)
    let reopen
    gallery.once('close:complete', () => { reopen = gallery.open(2) })
    await gallery.close()
    await reopen

    assert.equal(gallery.isOpen(), true)
    assert.equal(gallery.getIndex(), 2)
    assert.equal(document.querySelector('.expose__image')?.src, '/image-2.jpg')
    await gallery.close()
    assert.equal(gallery.isOpen(), false)
  } finally { gallery.destroy() }
}))

test('failed custom animation cannot leave selected slide invisible', async () => withDOM(async ({ document }) => {
  Expose.registerAnimation('broken-styles-test', {
    enter(overlay) { overlay.style.opacity = '1' },
    exit(overlay) { overlay.style.opacity = '0' },
    transition(_from, to) {
      to.style.opacity = '0'
      to.style.filter = 'blur(10px)'
      throw new Error('broken animation')
    },
  })
  const old = console.error
  console.error = () => {}
  const gallery = new Expose(slides(2), { animation: 'broken-styles-test', preload: 0 })
  try {
    await gallery.open()
    await gallery.goTo(1)
    assert.equal(gallery.getIndex(), 1)
    const wrapper = document.querySelector('.expose__slide')
    assert.equal(wrapper.style.opacity, '')
    assert.equal(wrapper.style.filter, '')
    assert.equal(wrapper.style.display, '')
  } finally {
    gallery.destroy()
    console.error = old
  }
}))

test('a failed custom enter restores owned visual styles and preserves the current gallery', async () => withDOM(async ({ document, button: opener }) => {
  const originalError = console.error
  const failure = new Error('enter failed after setup')
  const reported = []
  console.error = (_, error) => reported.push(error)
  try {
    for (const asyncFailure of [false, true]) {
      let failed = false
      const animation = `broken-enter-styles-${asyncFailure}`
      Expose.registerAnimation(animation, {
        enter(overlay) {
          if (failed) { overlay.style.opacity = '1'; overlay.style.transform = 'translateX(2px)'; return }
          failed = true
          overlay.style.opacity = '0'
          overlay.style.transform = 'translateX(100vw)'
          overlay.style.clipPath = 'inset(100%)'
          overlay.style.filter = 'blur(20px)'
          overlay.style.perspective = '300px'
          overlay.style.transition = 'transform 5000ms ease'
          overlay.style.setProperty('--application-color', 'blue')
          if (asyncFailure) return Promise.reject(failure)
          throw failure
        },
        exit(overlay) { overlay.style.opacity = '0' },
        transition(current, next) { current.style.display = 'none'; next.style.display = '' },
      })
      const gallery = new Expose(slides(2), { animation, preload: 0 })
      gallery.on('open', () => {
        const overlay = document.querySelector('.expose')
        overlay.style.perspective = '1200px'
        overlay.style.transition = 'opacity 0ms linear'
      })
      try {
        opener.focus()
        await gallery.open()
        const overlay = document.querySelector('.expose')
        assert.equal(overlay.style.opacity, '1')
        assert.equal(overlay.style.transform, '')
        assert.equal(overlay.style.clipPath, '')
        assert.equal(overlay.style.filter, '')
        assert.equal(overlay.style.perspective, '1200px')
        assert.equal(overlay.style.transition, 'opacity 0ms linear')
        assert.equal(overlay.style.getPropertyValue('--application-color'), 'blue')
        assert.equal(gallery.isOpen(), true)
        await gallery.next()
        assert.equal(gallery.getIndex(), 1)
        await gallery.close()
        assert.equal(document.activeElement, opener)
        await gallery.open(0)
        assert.equal(document.querySelector('.expose').style.transform, 'translateX(2px)', 'successful custom styles remain owned by the animation')
        await gallery.close()
      } finally { gallery.destroy() }
    }
    assert.deepEqual(reported, [failure, failure])
  } finally { console.error = originalError }
}))


test('stacked galleries restore focus without Array.prototype.at', async () => withDOM(async ({ document, button }) => {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'at')
  const first = new Expose(slides(1), { animation: 'none' })
  const second = new Expose(slides(1), { animation: 'none' })
  try {
    delete Array.prototype.at
    await first.open()
    const previous = document.activeElement
    await second.open()
    await second.close()
    assert.equal(document.activeElement, previous)
    await first.close()
    assert.equal(document.activeElement, button)
  } finally {
    if (descriptor) Object.defineProperty(Array.prototype, 'at', descriptor)
    second.destroy()
    first.destroy()
  }
}))

test('last gallery restores focus even if underlying gallery closed first', async () => withDOM(async ({ document, button }) => {
  const first = new Expose(slides(1), { animation: 'none' })
  const second = new Expose(slides(1), { animation: 'none' })
  try {
    await first.open()
    await second.open()
    await first.close()
    assert.equal(second.isOpen(), true)
    await second.close()
    assert.equal(document.activeElement, button)
  } finally {
    first.destroy()
    second.destroy()
  }
}))

test('closing the lower gallery restores host focus when cleanup destroys the top gallery', async () => withDOM(async ({ document, button }) => {
  const upper = new Expose(slides(1), { animation: 'none' })
  const lower = new Expose([{
    src: () => ({ element: document.createElement('article'), destroy: () => upper.destroy() }),
  }], { animation: 'none' })
  try {
    await lower.open()
    await upper.open()
    await lower.close()
    assert.equal(lower.isOpen(), false)
    assert.equal(upper.isOpen(), false)
    assert.equal(document.activeElement, button)
  } finally { upper.destroy(); lower.destroy() }
}))

test('plugin swipe claim prevents navigation and is released on cleanup', async () => withDOM(async ({ document }) => {
  let gestures
  const gallery = new Expose(slides(2), {
    animation: 'none',
    plugins: [{ name: 'gesture-test', install(context) { gestures = context.gestures } }],
  })
  const swipe = (target, type, touches, changedTouches = touches) => target.dispatchEvent({
    type, touches, changedTouches, preventDefault() {},
  })
  try {
    await gallery.open()
    const track = document.querySelector('.expose__slides')
    gestures.setSwipeBlocked(true)
    swipe(track, 'touchstart', [{ clientX: 90, clientY: 10 }])
    swipe(track, 'touchmove', [{ clientX: 0, clientY: 10 }])
    swipe(track, 'touchend', [], [{ clientX: 0, clientY: 10 }])
    assert.equal(gallery.getIndex(), 0)
    gestures.setSwipeBlocked(false)
    swipe(track, 'touchstart', [{ clientX: 90, clientY: 10 }])
    swipe(track, 'touchmove', [{ clientX: 0, clientY: 10 }])
    swipe(track, 'touchcancel', [], [{ clientX: 0, clientY: 10 }])
    swipe(track, 'touchend', [], [{ clientX: 0, clientY: 10 }])
    assert.equal(gallery.getIndex(), 0)
    swipe(track, 'touchstart', [{ clientX: 90, clientY: 10 }])
    swipe(track, 'touchmove', [{ clientX: 0, clientY: 10 }])
    swipe(track, 'touchend', [], [{ clientX: 0, clientY: 10 }])
    await Promise.resolve()
    assert.equal(gallery.getIndex(), 1)
  } finally { gallery.destroy() }
}))

test('changing slides in an open listener does not lock future navigation', async () => withDOM(async () => {
  const gallery = new Expose(slides(2), { animation: 'none' })
  let completes = 0
  gallery.on('open', () => gallery.setSlides(slides(3)))
  gallery.on('open:complete', () => { completes++ })
  try {
    await gallery.open()
    assert.equal(completes, 1, 'opening should still complete after replacing slides')
    await gallery.goTo(1)
    assert.equal(gallery.getIndex(), 1, 'navigation is stuck in animating state')
  } finally { gallery.destroy() }
}))

test('replacing slides during an in-flight enter does not suppress open:complete', async () => withDOM(async () => {
  Expose.registerAnimation('await-interrupted-enter', {
    enter(_overlay, _duration, signal) {
      return new Promise(resolve => signal?.addEventListener('abort', resolve, { once: true }))
    },
    exit() {},
    transition(from, to) { from.style.display = 'none'; to.style.display = '' },
  })
  const gallery = new Expose(slides(2), { animation: 'await-interrupted-enter' })
  let completes = 0
  gallery.on('open:complete', () => { completes++ })
  try {
    const opening = gallery.open()
    gallery.setSlides(slides(3))
    await opening
    assert.equal(completes, 1, 'an open overlay needs a completion event')
    await gallery.goTo(1)
    assert.equal(gallery.getIndex(), 1)
  } finally { gallery.destroy() }
}))

test('destroying inside an open listener never attempts to animate a removed overlay', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(1), { animation: 'none' })
  const errors = []
  const original = console.error
  console.error = (...args) => { errors.push(args) }
  gallery.on('open', () => gallery.destroy())
  try {
    await gallery.open()
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
    assert.deepEqual(errors, [])
  } finally {
    gallery.destroy()
    console.error = original
  }
}))

test('navigation from a neighbor load publishes both selections in order', async () => withDOM(async () => {
  const gallery = new Expose(slides(3), { animation: 'none', preload: 1, loop: false })
  const changes = []
  let continued
  try {
    await gallery.open()
    gallery.on('slide:load', ({ index }) => {
      if (index === 2) continued = gallery.next()
    })
    gallery.on('slide:change', ({ index, slide }) => {
      changes.push([index, slide.src, gallery.getIndex()])
    })
    await gallery.next()
    await continued
    assert.deepEqual(changes, [[1, '/image-1.jpg', 1], [2, '/image-2.jpg', 2]])
  } finally { gallery.destroy() }
}))

test('a load callback during collection replacement observes the replacement before advancing', async () => withDOM(async () => {
  const gallery = new Expose([{ src: '/start.jpg' }], { animation: 'none', preload: 1, loop: false })
  const changes = []
  let continued
  try {
    await gallery.open()
    gallery.on('slide:load', ({ index }) => {
      if (index === 1) continued = gallery.next()
    })
    gallery.on('slide:change', ({ slide }) => changes.push(slide.src))
    gallery.setSlides(slides(2))
    await continued
    assert.deepEqual(changes, ['/image-0.jpg', '/image-1.jpg'])
  } finally { gallery.destroy() }
}))

test('replacing slides from slide:load must cancel obsolete navigation without errors', async () => withDOM(async () => {
  const gallery = new Expose(slides(3), { animation: 'none', preload: 0 })
  const errors = []
  let replaced = false
  const original = console.error
  try {
    await gallery.open()
    gallery.on('slide:load', ({ index }) => {
      if (index !== 1 || replaced) return
      replaced = true
      gallery.setSlides([{ src: '/replacement-0.jpg' }, { src: '/replacement-1.jpg' }])
    })
    console.error = (...args) => { errors.push(args) }
    await gallery.goTo(1)
    assert.equal(replaced, true)
    assert.equal(gallery.getIndex(), 0)
    assert.equal(gallery.getSlide().src, '/replacement-0.jpg')
    assert.equal(errors.length, 0, 'obsolete navigation logged a spurious render error')
    await gallery.goTo(1)
    assert.equal(gallery.getSlide().src, '/replacement-1.jpg')
  } finally {
    console.error = original
    gallery.destroy()
  }
}))

test('an aborted transition cannot clear a reentrant replacement', async () => withDOM(async ({ document }) => {
  let gallery
  let started = false
  Expose.registerAnimation('nested-abort-test', {
    enter() {}, exit() {},
    transition(_current, _next, _direction, _duration, signal) {
      started = true
      return new Promise(resolve => signal.addEventListener('abort', () => {
        gallery.setSlides([{ src: '/inner.jpg' }])
        resolve()
      }, { once: true }))
    },
  })
  gallery = new Expose(slides(3), { animation: 'nested-abort-test', preload: 0 })
  try {
    await gallery.open()
    const pending = gallery.next()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(started)
    gallery.setSlides([{ src: '/outer.jpg' }])
    await pending
    assert.equal(gallery.getSlide()?.src, '/inner.jpg')
    assert.equal(document.querySelectorAll('.expose__slide').length, 1)
  } finally { gallery.destroy() }
}))

test('preloading during slide disposal cannot remount the retiring slide', async () => withDOM(async ({ document }) => {
  let renders = 0, releases = 0
  const gallery = new Expose([
    { src: () => {
      renders++
      return {
        element: document.createElement('article'),
        destroy() { if (++releases === 1) gallery.addSlide({ src: '/C.jpg' }) },
      }
    } },
    { src: '/B.jpg' },
  ], { preload: 1, animation: 'none', loop: false })
  try {
    await gallery.open(1)
    gallery.removeSlide(0)
    assert.deepEqual(gallery.getSlides().map(slide => slide.src), ['/B.jpg', '/C.jpg'])
    const wrappers = document.querySelectorAll('.expose__slide')
    assert.equal(wrappers.length, 2)
    assert.equal(wrappers.filter(element => element.style.display !== 'none').length, 1)
    assert.equal(renders, 1)
    assert.equal(releases, 1)
  } finally { gallery.destroy() }
}))

test('interrupting a 3D transition resets shared container perspective', async () => withDOM(async ({ document }) => {
  Expose.registerAnimation('interrupted-perspective-test', {
    enter(overlay) { overlay.style.opacity = '1' },
    exit(overlay) { overlay.style.opacity = '0' },
    transition(current, _next, _direction, _duration, signal) {
      current.parentElement.style.perspective = '1200px'
      return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    },
  })
  const gallery = new Expose(slides(3), { animation: 'interrupted-perspective-test', preload: 0 })
  try {
    await gallery.open()
    const pending = gallery.next()
    await new Promise(resolve => setImmediate(resolve))
    const container = document.querySelector('.expose__slides')
    assert.equal(container.style.perspective, '1200px')
    gallery.setSlides(slides(2))
    await pending
    assert.equal(container.style.perspective, '')
  } finally { gallery.destroy() }
}))

test('destroying from a close listener avoids animating a removed overlay', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(1), { animation: 'none' })
  const errors = []
  const previous = console.error
  console.error = (...args) => errors.push(args)
  try {
    await gallery.open()
    gallery.on('close', () => gallery.destroy())
    await gallery.close()
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
    assert.deepEqual(errors, [])
  } finally {
    console.error = previous
    gallery.destroy()
  }
}))

test('sparse slide arrays are rejected before creating or replacing the collection', () => {
  const sparse = Array(2)
  sparse[1] = { src: '/valid.jpg' }
  assert.throws(() => new Expose(sparse), /each slide must be an object/)

  const original = slides(1)
  const gallery = new Expose(original)
  try {
    assert.throws(() => gallery.setSlides(sparse), /each slide must be an object/)
    assert.deepEqual(gallery.getSlides(), original)
  } finally { gallery.destroy() }
})

test('setSlides while closed preserves a valid selected index and nullable slide contract', async () => withDOM(async () => {
  const gallery = new Expose(slides(4), { animation: 'none' })
  try {
    await gallery.open(3)
    await gallery.close()
    gallery.setSlides([{ src: '/replacement.jpg' }])
    assert.equal(gallery.getIndex(), 0)
    assert.equal(gallery.getSlide()?.src, '/replacement.jpg')
    gallery.setSlides([])
    assert.equal(gallery.getIndex(), -1)
    assert.equal(gallery.getSlide(), null)
  } finally { gallery.destroy() }
}))

test('next and prev on a single slide never emit changes or reload media', async () => withDOM(async ({ document }) => {
  const gallery = new Expose([
    { src: { type: 'iframe', url: 'https://example.test/embed' } },
  ], { animation: 'none' })
  let changes = 0
  gallery.on('slide:change', () => { changes++ })
  try {
    await gallery.open()
    const frame = document.querySelector('iframe')
    const source = frame.src
    await gallery.next()
    await gallery.prev()
    assert.equal(changes, 0)
    assert.equal(frame.src, source)
    assert.equal(gallery.getIndex(), 0)
  } finally { gallery.destroy() }
}))

test('synchronous destroy inside custom renderer does not crash opening', async () => withDOM(async ({ document }) => {
  let gallery
  let rendererDisposed = 0
  gallery = new Expose([{
    src: () => {
      gallery.destroy()
      return { element: document.createElement('article'), destroy: () => { rendererDisposed++ } }
    },
  }], { preload: 0, animation: 'none' })
  await gallery.open()
  assert.equal(gallery.isOpen(), false)
  assert.equal(document.querySelector('.expose'), null)
  assert.equal(rendererDisposed, 1)
}))

test('a rejected asynchronous custom renderer is safely observed', async () => withDOM(async ({ document }) => {
  const errors = []
  const prior = console.error
  console.error = (...args) => errors.push(args)
  const gallery = new Expose([{
    src: () => Promise.reject(new Error('late render rejection')),
  }], { animation: 'none', preload: 0 })
  try {
    await gallery.open()
    await new Promise(resolve => setImmediate(resolve))
    assert.match(document.querySelector('.expose__slide-content').textContent, /Render error/)
    assert.ok(errors.some(args => String(args[0]).includes('render function failed')))
  } finally {
    gallery.destroy()
    console.error = prior
  }
}))

for (const mode of ['fulfilled Promise value', 'getter-backed thenable']) {
  test(`an unsupported async custom renderer observes ${mode} once without propagating it`, async () => withDOM(async ({ document, button }) => {
    const errors = []
    const previousError = console.error
    console.error = (...args) => errors.push(args)
    let reads = 0
    let calls = 0
    let receiver
    const thenable = {
      get then() {
        reads++
        if (reads !== 1) return undefined
        return function (_resolve, reject) {
          calls++
          receiver = this
          reject(new Error('async renderer rejected'))
        }
      },
    }
    const value = {
      get then() {
        if (++reads === 1) return undefined
        throw new Error('ignored renderer fulfillment was re-inspected')
      },
    }
    const gallery = new Expose([
      { src: () => mode === 'fulfilled Promise value' ? Promise.resolve(value) : thenable },
      { src: () => {
        const element = document.createElement('article')
        element.textContent = 'Available slide'
        return element
      } },
    ], { animation: 'none', preload: 0 })
    try {
      await gallery.open()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(reads, 1)
      if (mode === 'getter-backed thenable') {
        assert.equal(calls, 1)
        assert.equal(receiver, thenable)
      }
      assert.equal(document.querySelector('.expose__slide-content').textContent, 'Render error')
      assert.equal(errors.length, 1)
      assert.match(errors[0][1].message, /must return synchronously/)
      await gallery.next()
      assert.equal(gallery.getIndex(), 1)
      assert.equal(document.querySelector('article').textContent, 'Available slide')
      await gallery.close()
      assert.equal(document.activeElement, button)
    } finally {
      gallery.destroy()
      console.error = previousError
    }
  }))
}

for (const stage of ['selected', 'preloaded']) {
  for (const mode of ['throw', 'reject', 'foreign-reject', 'thenable', 'fulfilled', 'foreign-fulfilled']) {
    test(`renderer fallback survives ${mode} logger for a ${stage} slide`, async t => withDOM(async ({ document, button }) => {
      const failure = new Error('renderer unavailable')
      const logFailure = new Error('logger unavailable')
      let calls = 0
      let reads = 0
      const value = { get then() { reads++; return undefined } }
      const logger = t.mock.method(console, 'error', () => {
        if (mode === 'throw') throw logFailure
        if (mode === 'reject') return Promise.reject(logFailure)
        if (mode === 'foreign-reject') return runInNewContext('Promise.reject(error)', { error: logFailure })
        if (mode === 'thenable') return { then(_resolve, reject) { calls++; reject(logFailure) } }
        if (mode === 'foreign-fulfilled') return runInNewContext('Promise.resolve(value)', { value })
        return Promise.resolve(value)
      })
      let cleanups = 0
      const broken = { src: () => { throw failure } }
      const healthy = { src: () => {
        const element = document.createElement('article')
        element.textContent = 'Available slide'
        return { element, destroy() { cleanups++ } }
      } }
      const gallery = new Expose(stage === 'selected' ? [broken, healthy] : [healthy, broken], {
        animation: 'none', preload: 1, loop: false,
      })
      try {
        await gallery.open()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(gallery.isOpen(), true)
        assert.deepEqual(logger.mock.calls.map(call => call.arguments), [['Expose: render function failed', failure]])
        const selectedContent = () => document.querySelectorAll('.expose__slide')
          .find(slide => slide.style.display !== 'none')?.querySelector('.expose__slide-content')
        assert.equal(selectedContent().textContent, stage === 'selected' ? 'Render error' : '')
        await gallery.next()
        assert.equal(gallery.getIndex(), 1)
        if (stage === 'preloaded') assert.equal(selectedContent().textContent, 'Render error')
        else assert.equal(selectedContent().querySelector('article').textContent, 'Available slide')
        if (mode === 'thenable') assert.equal(calls, 1)
        if (mode.endsWith('fulfilled')) assert.equal(reads, 1)
        await gallery.close()
        assert.equal(document.activeElement, button)
        assert.equal(cleanups, 1)
        assert.equal(document.querySelector('.expose'), null)
      } finally { gallery.destroy() }
    }))
  }
}

test('evicting a custom slide that destroys its gallery releases resources exactly once', async () => withDOM(async ({ document }) => {
  let gallery
  let cleanupCount = 0
  gallery = new Expose([
    { src: () => ({
      element: document.createElement('article'),
      destroy() { cleanupCount++; gallery.destroy() },
    }) },
    { src: '/next.jpg' },
  ], { animation: 'none', preload: 0 })
  try {
    await gallery.open()
    await gallery.next()
    assert.equal(cleanupCount, 1, 'eviction and nested gallery destroy cleaned the same slide twice')
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
  } finally { gallery.destroy() }
}))

test('closing a gallery with renderer-owned destroy reentrancy disposes once', async () => withDOM(async ({ document }) => {
  let gallery
  let cleanupCount = 0
  gallery = new Expose([
    { src: () => ({
      element: document.createElement('article'),
      destroy() { cleanupCount++; gallery.destroy() },
    }) },
  ], { animation: 'none', preload: 0 })
  try {
    await gallery.open()
    await gallery.close()
    assert.equal(cleanupCount, 1, 'reentrant teardown cleaned the same slide twice')
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
  } finally { gallery.destroy() }
}))

test('a broken error logger cannot strand an open gallery or skip slide cleanup', async () => withDOM(async ({ document }) => {
  const cleaned = []
  const gallery = new Expose([0, 1].map(index => ({
    src: () => ({
      element: document.createElement('article'),
      destroy() {
        cleaned.push(index)
        throw new Error('cleanup failed')
      },
    }),
  })), { animation: 'none', preload: 1 })
  const original = console.error
  try {
    await gallery.open()
    console.error = () => { throw new Error('logger failed') }
    gallery.destroy()
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
    assert.deepEqual(cleaned.sort(), [0, 1])
  } finally {
    console.error = original
    gallery.destroy()
  }
}))

test('renderer cleanup returning a rejected Promise is observed without unhandled rejection', async () => withDOM(async ({ document }) => {
  const errors = []
  const original = console.error
  const gallery = new Expose([
    { src: () => ({
      element: document.createElement('article'),
      destroy: () => Promise.reject(new Error('asynchronous renderer cleanup failed')),
    }) },
  ], { animation: 'none', preload: 0 })
  console.error = (...args) => { errors.push(args) }
  try {
    await gallery.open()
    await gallery.close()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(errors.length, 1)
    assert.match(String(errors[0][0]), /slide cleanup failed/)
    assert.match(String(errors[0][1]?.message), /asynchronous renderer cleanup failed/)
  } finally {
    console.error = original
    gallery.destroy()
  }
}))

test('eviction cleanup may replace the gallery without removing the replacement', async () => withDOM(async ({ document }) => {
  let gallery
  let cleanupCalls = 0
  let slideChanges = 0
  gallery = new Expose([
    { src: () => ({
      element: document.createElement('article'),
      destroy() {
        cleanupCalls++
        gallery.setSlides([{ src: '/replacement.jpg' }])
      },
    }) },
    { src: '/next.jpg' },
  ], { animation: 'none', preload: 0 })
  gallery.on('slide:change', () => { slideChanges++ })
  try {
    await gallery.open()
    await gallery.next()
    assert.equal(cleanupCalls, 1)
    assert.equal(gallery.getSlide()?.src, '/replacement.jpg')
    assert.equal(document.querySelectorAll('.expose__slide').length, 1,
      'stale eviction removed the replacement slide')
    assert.equal(document.querySelector('.expose__slide').style.display, '')
    assert.equal(slideChanges, 1, 'obsolete transition emitted a second slide change')
  } finally { gallery.destroy() }
}))

test('reentrant setSlides from renderer cleanup does not dispatch obsolete events', async () => withDOM(async ({ document }) => {
  let gallery
  let cleanups = 0
  const changedSlides = []
  const replacedCollections = []
  gallery = new Expose([{
    src: () => ({
      element: document.createElement('article'),
      destroy() {
        if (++cleanups === 1) gallery.setSlides([{ src: '/inner.jpg' }])
      },
    }),
  }], { preload: 0, animation: 'none' })
  gallery.on('slide:change', ({ slide }) => changedSlides.push(slide.src))
  gallery.on('slides:change', ({ slides }) => replacedCollections.push(slides[0]?.src))
  try {
    await gallery.open()
    gallery.setSlides([{ src: '/outer.jpg' }])
    assert.equal(gallery.getSlide()?.src, '/inner.jpg')
    assert.equal(document.querySelectorAll('.expose__slide').length, 1)
    assert.deepEqual(changedSlides, ['/inner.jpg'], 'obsolete replacement emitted slide change')
    assert.deepEqual(replacedCollections, ['/inner.jpg'], 'obsolete replacement emitted slides change')
  } finally { gallery.destroy() }
}))

test('an explicit empty iframe sandbox is enforced instead of omitted', async () => withDOM(async ({ document }) => {
  const gallery = new Expose([
    { src: { type: 'iframe', url: 'https://example.test/embed', sandbox: '' } },
  ], { preload: 0, animation: 'none' })
  try {
    await gallery.open()
    const frame = document.querySelector('iframe')
    assert.equal(frame.attributes.get('sandbox'), '',
      'empty sandbox is a security boundary; omitting it grants the iframe more permissions')
  } finally { gallery.destroy() }
}))

test('iframe slides have descriptive titles with a nonempty fallback', async () => withDOM(async ({ document }) => {
  const sources = [
    { src: { type: 'iframe', url: '/one.html', title: '  Map of the route  ' }, alt: 'Alternate' },
    { src: { type: 'iframe', url: '/two.html', title: ' ' }, alt: 'Floor plan' },
    { src: { type: 'iframe', url: '/three.html' }, caption: 'Contact form' },
    { src: { type: 'iframe', url: '/four.html' }, alt: ' ' },
  ]
  const gallery = new Expose(sources, { animation: 'none', preload: 0 })
  try {
    await gallery.open()
    for (const [index, title] of ['Map of the route', 'Floor plan', 'Contact form', 'Embedded content'].entries()) {
      if (index) await gallery.goTo(index)
      assert.equal(document.querySelector('iframe').attributes.get('title'), title)
    }
  } finally { gallery.destroy() }
}))

test('empty replacement still closes when a change listener adds a slide', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(2), { animation: 'none', preload: 0 })
  gallery.on('slides:change', ({ slides: current }) => {
    if (current.length === 0) gallery.addSlide({ src: '/replenished.jpg' })
  })
  try {
    await gallery.open()
    gallery.setSlides([])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(gallery.isOpen(), false, 'setSlides([]) must close even when a listener adds a slide')
    assert.equal(document.querySelector('.expose'), null)
    assert.equal(gallery.getSlides().length, 1)
    await gallery.open()
    assert.equal(gallery.getSlide()?.src, '/replenished.jpg')
  } finally { gallery.destroy() }
}))

test('slide:change reentrancy replaces once and suppresses stale collection event', async () => withDOM(async () => {
  const gallery = new Expose(slides(2), { animation: 'none', preload: 0 })
  const collections = []
  const transitions = []
  gallery.on('slide:change', ({ slide }) => {
    transitions.push(slide.src)
    if (slide.src === '/outer.jpg') gallery.setSlides([{ src: '/inner.jpg' }])
  })
  gallery.on('slides:change', ({ slides: current }) => collections.push(current[0]?.src))
  try {
    await gallery.open()
    gallery.setSlides([{ src: '/outer.jpg' }])
    assert.deepEqual(transitions, ['/outer.jpg', '/inner.jpg'])
    assert.deepEqual(collections, ['/inner.jpg'])
    assert.equal(gallery.getSlide()?.src, '/inner.jpg')
  } finally { gallery.destroy() }
}))

test('reentrant removal of the same slide from renderer cleanup is not applied twice', async () => withDOM(async ({ document }) => {
  let gallery
  let destroyed = 0
  gallery = new Expose([
    {
      src: () => ({
        element: document.createElement('article'),
        destroy() {
          destroyed += 1
          if (destroyed === 1) gallery.removeSlide(0)
        },
      }),
    },
    { src: '/second.jpg' },
    { src: '/third.jpg' },
  ], { preload: 0, animation: 'none', loop: false })
  try {
    await gallery.open()
    gallery.removeSlide(0)
    assert.equal(destroyed, 1)
    assert.deepEqual(gallery.getSlides().map(slide => slide.src), ['/second.jpg', '/third.jpg'])
    assert.equal(gallery.getSlide()?.src, '/second.jpg')
    assert.equal(document.querySelectorAll('.expose__slide').length, 1)
  } finally { gallery.destroy() }
}))

test('next and previous wrap only the open gallery and release change listeners', async () => withDOM(async () => {
  const gallery = new Expose(slides(3), { animation: 'none', loop: true, preload: 0 })
  try {
    await gallery.open(2)
    const changes = []
    const listen = ({ index }) => changes.push(index)
    gallery.on('slide:change', listen)
    await gallery.next()
    assert.equal(gallery.getSlide().src, '/image-0.jpg')
    gallery.off('slide:change', listen)
    await gallery.prev()
    assert.equal(gallery.getIndex(), 2)
    assert.deepEqual(changes, [0])
  } finally { gallery.destroy() }
}))

test('a late contextual action is hidden on the current slide without reevaluating other actions', async () => withDOM(async ({ document }) => {
  const items = slides(2)
  let toolbar
  let calls = 0
  const gallery = new Expose(items, {
    animation: 'none',
    toolbar: [{ name: 'early', icon: 'E', onClick() {}, visible() { calls++; return true } }],
    plugins: [{ name: 'actions', install(context) { toolbar = context.toolbar } }],
  })
  try {
    await gallery.open(0)
    const previousCalls = calls
    toolbar.add({ name: 'late', icon: 'L', onClick() {}, visible: slide => slide === items[1] })
    const button = document.querySelectorAll('button').find(el => el.dataset.name === 'late')
    assert.equal(button.style.display, 'none')
    assert.equal(calls, previousCalls)
    await gallery.goTo(1)
    assert.equal(button.style.display, '')
  } finally { gallery.destroy() }
}))

test('the public entry registers the built-in animations and supports immediate switching', async () => {
  const { AnimationManager } = await import('../src/index.js')
  const names = [
    'blinds', 'blur', 'cube', 'drop', 'fade', 'flip', 'fold', 'glitch', 'iris',
    'none', 'puzzle', 'rotate', 'scatter', 'slide', 'stack', 'swirl', 'wipe', 'zoom-in',
  ]
  for (const name of names) {
    for (const method of ['enter', 'transition', 'exit']) {
      assert.equal(typeof AnimationManager.get(name)?.[method], 'function', name + '.' + method)
    }
  }
  const instant = AnimationManager.get('none')
  const overlay = new Element('div')
  const current = new Element('div')
  const next = new Element('div')
  next.style.display = 'none'
  instant.enter(overlay)
  assert.equal(overlay.style.opacity, '1')
  instant.transition(current, next)
  assert.equal(current.style.display, 'none')
  assert.equal(next.style.display, '')
  instant.exit(overlay)
  assert.equal(overlay.style.opacity, '0')
})

test('a composition Escape leaves the gallery open until an ordinary Escape', async () => withDOM(async ({ document }) => {
  const events = new EventTarget()
  document.addEventListener = events.addEventListener.bind(events)
  document.removeEventListener = events.removeEventListener.bind(events)
  const gallery = new Expose(slides(1), { animation: 'none' })
  const escape = flags => events.dispatchEvent(Object.assign(
    new Event('keydown', { cancelable: true }), { key: 'Escape' }, flags,
  ))
  try {
    await gallery.open()
    assert.equal(escape({ isComposing: true }), true)
    assert.equal(escape({ keyCode: 229 }), true)
    assert.equal(gallery.isOpen(), true)
    assert.equal(escape({}), false)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(gallery.isOpen(), false)
  } finally { gallery.destroy() }
}))

test('rotation and flips follow each image and are cleared when replacing the gallery', async () => withDOM(async ({ document }) => {
  const { createTransform } = await import('../src/plugins/transform.js')
  const gallery = new Expose(slides(2), { preload: 0, animation: 'none' })
  const transform = createTransform()
  gallery.use(transform)
  const surface = () => document.querySelector('.expose__slide-transform')
  try {
    await gallery.open(0)
    transform.rotateCW()
    transform.flipH()
    assert.match(surface().style.transform, /rotate\(90deg\).*scaleX\(-1\)/)
    await gallery.goTo(1)
    transform.flipV()
    assert.match(surface().style.transform, /rotate\(0deg\).*scaleX\(1\).*scaleY\(-1\)/)
    await gallery.goTo(0)
    assert.match(surface().style.transform, /rotate\(90deg\).*scaleX\(-1\)/)
    transform.rotateCCW()
    gallery.setSlides([{ src: '/replacement.jpg' }])
    assert.doesNotMatch(surface().style.transform, /scale[XY]\(-1\)/)
    assert.equal(gallery.getSlide().src, '/replacement.jpg')
  } finally { gallery.destroy() }
  assert.doesNotThrow(() => transform.rotateCW())
}))

test('image-only plugin commands affect images but not closed galleries or video slides', async () => withDOM(async ({ document }) => {
  const { createTransform, createZoom } = await import('../src/plugins/index.js')
  const transform = createTransform()
  const zoom = createZoom()
  const gallery = new Expose([{ src: '/photo.jpg' }, { src: { type: 'video', url: '/local.mp4' } }],
    { animation: 'none', preload: 0, plugins: [transform, zoom] })
  const events = []
  for (const name of ['rotate', 'flip', 'zoom:change']) gallery.on(name, () => events.push(name))
  const commands = () => {
    transform.rotateCW()
    transform.flipH()
    zoom.zoomIn()
  }
  try {
    commands()
    assert.deepEqual(events, [])
    await gallery.open(0)
    commands()
    assert.match(document.querySelector('.expose__slide-transform').style.transform, /rotate\(90deg\).*scaleX\(-1\)/)
    assert.equal(zoom.getScale(), 1.5)
    assert.deepEqual(events, ['rotate', 'flip', 'zoom:change'])
    await gallery.goTo(1)
    const surface = document.querySelectorAll('.expose__slide').find(el => el.style.display !== 'none')
      .querySelector('.expose__slide-transform')
    const original = surface.style.transform
    events.length = 0
    commands()
    transform.rotateCCW()
    transform.flipV()
    zoom.zoomOut()
    assert.equal(surface.style.transform, original)
    assert.equal(zoom.getScale(), 1)
    assert.deepEqual(events, [])
    await gallery.close()
    commands()
    assert.deepEqual(events, [])
    await gallery.open(0)
    commands()
    assert.equal(zoom.getScale(), 1.5)
    assert.deepEqual(events, ['rotate', 'flip', 'zoom:change'])
  } finally { gallery.destroy() }
}))

test('zoom respects its bounds and releases the current image on slide changes and close', async () => withDOM(async () => {
  const { createZoom } = await import('../src/plugins/zoom.js')
  const gallery = new Expose(slides(2), { preload: 0, animation: 'none' })
  const zoom = createZoom({ step: 0.5, max: 2 })
  gallery.use(zoom)
  try {
    await gallery.open(0)
    zoom.zoomIn()
    assert.equal(zoom.getScale(), 1.5)
    zoom.zoomIn()
    zoom.zoomIn()
    assert.equal(zoom.getScale(), 2)
    await gallery.goTo(1)
    assert.equal(zoom.getScale(), 1)
    zoom.zoomOut()
    assert.equal(zoom.getScale(), 1)
    zoom.zoomIn()
    await gallery.close()
    assert.equal(zoom.getScale(), 1)
    await gallery.open(0)
    assert.equal(zoom.getScale(), 1)
  } finally { gallery.destroy() }
  zoom.zoomIn()
  assert.equal(zoom.getScale(), 1)
}))

test('closing a gallery during fullscreen handoff cannot promote the retired overlay', async () => withDOM(async ({ document }) => {
  const fullscreen = createFullscreen()
  const gallery = new Expose(slides(1), { animation: 'none', plugins: [fullscreen] })
  try {
    await gallery.open()
    const old = document.querySelector('.expose')
    const requests = []
    old.requestFullscreen = async () => { requests.push(old) }
    document.fullscreenElement = document.createElement('video')
    let finish
    document.exitFullscreen = () => new Promise(resolve => { finish = resolve })
    const pending = fullscreen.toggle()
    await gallery.close()
    await gallery.open()
    document.fullscreenElement = null
    finish()
    await pending
    assert.equal(requests.length, 0)
    const current = document.querySelector('.expose')
    current.requestFullscreen = async () => { document.fullscreenElement = current }
    await fullscreen.toggle()
    assert.equal(document.fullscreenElement, current)
    document.exitFullscreen = async () => { document.fullscreenElement = null }
    await fullscreen.toggle()
    assert.equal(document.fullscreenElement, null)
  } finally { gallery.destroy() }
}))

test('captions and thumbnail selection follow navigation, replacement and reopening', async () => withDOM(async ({ document }) => {
  const items = [{ src: '/lake.jpg', caption: 'Lake & trees' }, { src: '/stars.jpg' }]
  const gallery = new Expose(items, {
    animation: 'none', plugins: [createCaptions(), createThumbnails({ width: 72, height: 54 })],
  })
  const caption = () => document.querySelector('.expose__caption')
  const thumbs = () => document.querySelectorAll('.expose__thumb')
  const active = () => thumbs().map(node => node.attributes.get('aria-current') === 'true')
  try {
    await gallery.open()
    assert.equal(caption().textContent, 'Lake & trees')
    assert.deepEqual(active(), [true, false])
    assert.equal(thumbs()[0].style.width, '72px')
    assert.equal(thumbs()[1].style.height, '54px')
    const changed = new Promise(resolve => gallery.once('slide:change', resolve))
    thumbs()[1].dispatchEvent({ type: 'click', stopPropagation() {} })
    await changed
    assert.deepEqual(active(), [false, true])
    assert.equal(caption().style.display, 'none')
    gallery.setSlides([{ src: '/other.jpg', caption: 'Other' }])
    assert.deepEqual(active(), [true])
    assert.equal(caption().textContent, 'Other')
    assert.equal(caption().style.display, '')
    await gallery.close()
    assert.equal(caption(), null)
    assert.equal(thumbs().length, 0)
    await gallery.open()
    assert.equal(document.querySelectorAll('.expose__caption').length, 1)
    assert.deepEqual(active(), [true])
  } finally { gallery.destroy() }
  assert.equal(thumbs().length, 0)
  assert.equal(caption(), null)
}))

test('transition directions preserve rotation, swirl and zoom before cleaning up both slides', async () => withDOM(async ({ document }) => {
  const { AnimationManager } = await import('../src/index.js')
  document.defaultView = { setTimeout: setImmediate, clearTimeout: clearImmediate }
  for (const direction of [1, -1]) {
    for (const [name, outgoing, resting] of [
      ['rotate', `rotate(${direction * 90}deg) scale(0.5)`, 'rotate(0) scale(1)'],
      ['swirl', `scale(0) rotate(${direction * 180}deg)`, 'scale(1) rotate(0)'],
      ['zoom-in', direction === 1 ? 'scale3d(0.9, 0.9, 1)' : 'scale3d(1.1, 1.1, 1)', 'scale3d(1, 1, 1)'],
    ]) {
      const current = document.createElement('div')
      const next = document.createElement('div')
      const finished = AnimationManager.get(name).transition(current, next, direction, 64)
      assert.equal(current.style.transform, outgoing)
      assert.equal(next.style.transform, resting)
      assert.equal(current.style.opacity, '0')
      assert.equal(next.style.opacity, '1')
      await finished
      for (const slide of [current, next]) {
        assert.equal(slide.style.transform, '')
        assert.equal(slide.style.opacity, '')
        assert.equal(slide.style.transition, '')
      }
    }
  }
}))

test('thumbnail selection follows a replacement from an earlier slide change listener', async () => withDOM(async ({ document }) => {
  const gallery = new Expose([{ src: '/first.jpg' }, { src: '/second.jpg' }], { animation: 'none' })
  gallery.on('slide:change', ({ index }) => {
    if (index === 1) gallery.setSlides([{ src: '/replacement.jpg' }])
  })
  gallery.use(createThumbnails())
  try {
    await gallery.open()
    await gallery.goTo(1)
    assert.equal(gallery.getIndex(), 0)
    const buttons = document.querySelectorAll('.expose__thumb')
    assert.equal(buttons.length, 1)
    assert.equal(buttons[0].attributes.get('aria-current'), 'true')
  } finally { gallery.destroy() }
}))

test('focused thumbnails follow their slide when the collection changes', async () => withDOM(async ({ document, button }) => {
  const [first, focused, last, appended] = slides(4)
  const gallery = new Expose([first, focused, last], { animation: 'none', plugins: [createThumbnails()] })
  const thumbs = () => document.querySelectorAll('.expose__thumb')
  const expectFocus = index => assert.equal(document.activeElement, thumbs()[index])
  try {
    await gallery.open()
    thumbs()[1].focus()
    await gallery.goTo(1)
    gallery.addSlide(appended)
    expectFocus(1)
    gallery.removeSlide(0)
    expectFocus(0)
    gallery.setSlides([appended, last, focused])
    expectFocus(2)
    gallery.removeSlide(2)
    expectFocus(1)
    button.focus()
    gallery.addSlide(first)
    assert.equal(document.activeElement, button)
  } finally { gallery.destroy() }
}))

test('tile transitions display the same selected responsive images as the slides', async () => withDOM(async ({ document }) => {
  const { AnimationManager } = await import('../src/index.js')
  const observed = []
  document.defaultView = {
    requestAnimationFrame: callback => setImmediate(() => callback(0)),
    cancelAnimationFrame: clearImmediate,
    setTimeout: callback => setImmediate(callback),
    clearTimeout: clearImmediate,
  }
  for (const [name, expected] of [['blinds', 8], ['scatter', 40], ['puzzle', 48]]) {
    const track = document.createElement('div')
    const from = track.appendChild(document.createElement('div'))
    const to = track.appendChild(document.createElement('div'))
    for (const [slide, label] of [[from, 'from'], [to, 'to']]) {
      const image = slide.appendChild(document.createElement('img'))
      image.src = '/fallback-' + label + '.png'
      image.currentSrc = label === 'from' ? '/selected-from.png' : ''
      const append = slide.appendChild.bind(slide)
      slide.appendChild = element => {
        for (const tile of element.children) observed.push(tile.style.backgroundImage)
        return append(element)
      }
    }
    observed.length = 0
    await new AnimationManager(64).transition(from, to, 1, name)
    const expectedImages = Array.from({ length: expected }, (_, i) =>
      name === 'blinds' || i < expected / 2 ? 'url("/selected-from.png")' : 'url("/fallback-to.png")')
    assert.deepEqual(observed, expectedImages, name)
  }
}))

test('scatter and puzzle divide the requested transition duration between their two phases', async () => withDOM(async ({ document }) => {
  const { AnimationManager } = await import('../src/index.js')
  const delays = []
  document.defaultView = {
    requestAnimationFrame: callback => setImmediate(() => callback(0)),
    cancelAnimationFrame: clearImmediate,
    setTimeout: (callback, delay) => { delays.push(delay); return setImmediate(callback) },
    clearTimeout: clearImmediate,
  }
  for (const name of ['scatter', 'puzzle']) {
    for (const duration of [0, 15, 500]) {
      const track = document.createElement('div')
      const from = track.appendChild(document.createElement('div'))
      const to = track.appendChild(document.createElement('div'))
      from.appendChild(document.createElement('img')).src = '/from.png'
      to.appendChild(document.createElement('img')).src = '/to.png'
      to.style.display = 'none'
      delays.length = 0
      await new AnimationManager(duration).transition(from, to, 1, name)
      assert.deepEqual(delays, duration === 0 ? [] : [duration / 2, duration / 2], name + ' ' + duration + 'ms')
      assert.equal(from.style.display, 'none')
      assert.equal(to.style.display, '')
    }
  }
}))

test('built-in transitions keep the destination visible and remove temporary image tiles', async t => withDOM(async ({ document }) => {
  const { AnimationManager } = await import('../src/index.js')
  // Only the scheduling boundary is virtual. A frame advances time without
  // waiting through the full duration of every transition in the suite.
  let now = 0
  document.defaultView = {
    requestAnimationFrame: callback => setImmediate(() => callback(now += 16)),
    cancelAnimationFrame: clearImmediate,
    setTimeout: callback => setImmediate(callback),
    clearTimeout: clearImmediate,
  }
  const manager = new AnimationManager(64)
  for (const name of [
    'fade', 'slide', 'zoom-in', 'flip', 'none', 'scatter', 'puzzle', 'cube', 'stack',
    'wipe', 'iris', 'blinds', 'blur', 'drop', 'rotate', 'fold', 'swirl', 'glitch',
  ]) {
    await t.test(name, async () => {
      assert.ok(AnimationManager.get(name), 'animation registered by public entry')
      const overlay = document.createElement('div')
      const track = overlay.appendChild(document.createElement('div'))
      const a = track.appendChild(document.createElement('div'))
      const b = track.appendChild(document.createElement('div'))
      const left = a.appendChild(document.createElement('img'))
      const right = b.appendChild(document.createElement('img'))
      left.src = '/left.png'
      right.src = '/right.png'
      b.style.display = 'none'
      await manager.enter(overlay, name)
      assert.equal(overlay.style.opacity, '1')
      for (const [from, to, direction] of [[a, b, 1], [b, a, -1]]) {
        await manager.transition(from, to, direction, name)
        assert.equal(from.style.display, 'none')
        assert.notEqual(to.style.display, 'none')
        assert.notEqual(to.style.opacity, '0')
        assert.notEqual(left.style.visibility, 'hidden')
        assert.notEqual(right.style.visibility, 'hidden')
        assert.deepEqual(a.children, [left])
        assert.deepEqual(b.children, [right])
        assert.ok(!to.style.transition && !track.style.perspective)
      }
      await manager.exit(overlay, name)
      assert.equal(overlay.style.opacity, '0')
    })
  }
}))

test('slide content keeps horizontal arrows only when it can scroll horizontally', async () => withDOM(async ({ document }) => {
  const events = new EventTarget()
  document.addEventListener = events.addEventListener.bind(events)
  document.removeEventListener = events.removeEventListener.bind(events)
  const region = document.createElement('section')
  const child = region.appendChild(document.createElement('button'))
  const gallery = new Expose([{ src: () => region }, ...slides(1)], { animation: 'none' })
  try {
    await gallery.open()
    document.defaultView = { getComputedStyle: node => node.style }
    const track = document.querySelector('.expose__slides')
    const arrow = () => events.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
      key: 'ArrowRight', composedPath: () => [child, region, track, document],
    }))
    region.clientWidth = 100
    region.scrollWidth = 200
    for (const value of ['auto', 'scroll', 'overlay']) {
      region.style.overflowX = value
      assert.equal(arrow(), true)
      assert.equal(gallery.getIndex(), 0)
    }
    region.style.overflowX = 'hidden'
    assert.equal(arrow(), false)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(gallery.getIndex(), 1)
  } finally { gallery.destroy() }
}))

test('native media controls keep their seek and fullscreen keys inside the gallery', async () => withDOM(async ({ document }) => {
  const events = new EventTarget()
  document.addEventListener = events.addEventListener.bind(events)
  document.removeEventListener = events.removeEventListener.bind(events)
  const gallery = new Expose(slides(2), { animation: 'none' })
  const keydown = (key, path) => events.dispatchEvent(Object.assign(
    new Event('keydown', { cancelable: true }), { key, composedPath: () => path },
  ))
  try {
    await gallery.open()
    for (const tag of ['video', 'audio']) {
      const media = document.createElement(tag)
      media.controls = true
      assert.equal(keydown('ArrowRight', [media]), true)
      assert.equal(keydown('f', [document.createElement('span'), media]), true)
    }
    assert.equal(gallery.getIndex(), 0)
    assert.equal(keydown('ArrowRight', [document.createElement('div')]), false)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(gallery.getIndex(), 1)
  } finally { gallery.destroy() }
}))

test('a failing slide and logger cannot strand other slides or the modal on close', async t => withDOM(async ({ document }) => {
  const cleaned = []
  const gallery = new Expose([0, 1].map(index => ({
    src: () => ({
      element: document.createElement('article'),
      destroy() {
        cleaned.push(index)
        if (!index) throw new Error('renderer failed')
      },
    }),
  })), { animation: 'none', preload: 1 })
  t.mock.method(console, 'error', () => { throw new Error('logger failed') })
  try {
    await gallery.open()
    await gallery.close()
    assert.deepEqual(cleaned, [0, 1])
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
  } finally { gallery.destroy() }
}))

test('async cleanup diagnostics cannot leak a second rejection', async t => withDOM(async ({ document }) => {
  const logger = t.mock.method(console, 'error', async () => { throw new Error('offline') })
  const gallery = new Expose([{
    src: () => ({
      element: document.createElement('article'),
      async destroy() { throw new Error('teardown failed') },
    }),
  }], { animation: 'none' })
  try {
    await gallery.open()
    await gallery.close()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(logger.mock.callCount(), 1)
    assert.equal(gallery.isOpen(), false)
  } finally { gallery.destroy() }
}))

for (const target of ['slide', 'plugin']) {
  for (const mode of ['throw', 'reject']) {
    test(`lifecycle ignores the fulfilled logger value after a ${target} ${mode}`, async t => withDOM(async ({ document }) => {
      const failure = new Error('ordinary teardown failed')
      const reports = []
      const cleaned = []
      let reads = 0
      const result = Promise.resolve({
        get then() {
          if (++reads !== 1) throw new Error('ignored lifecycle logger value was re-inspected')
          return undefined
        },
      })
      t.mock.method(console, 'error', (...args) => { reports.push(args); return result })
      function fail() {
        cleaned.push('failing')
        if (mode === 'throw') throw failure
        return Promise.reject(failure)
      }
      const gallery = new Expose([{
        src: () => ({ element: document.createElement('article'), destroy: target === 'slide' ? fail : undefined }),
      }, {
        src: () => ({ element: document.createElement('article'), destroy: () => cleaned.push('healthy slide') }),
      }], { animation: 'none', preload: 1 })
      if (target === 'plugin') {
        gallery.use({ name: 'healthy', install() {}, destroy: () => cleaned.push('healthy plugin') })
        gallery.use({ name: 'failing', install() {}, destroy: fail })
      }
      try {
        await gallery.open()
        if (target === 'slide') await gallery.close()
        else gallery.destroy()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(reads, 1)
        assert.deepEqual(reports, [[target === 'slide' ? 'Expose: slide cleanup failed' : 'Expose: plugin "failing" failed to destroy', failure]])
        assert.deepEqual(cleaned, target === 'slide' ? ['failing', 'healthy slide'] : ['failing', 'healthy plugin', 'healthy slide'])
        assert.equal(gallery.isOpen(), false)
        assert.equal(document.querySelector('.expose'), null)
      } finally { gallery.destroy() }
    }))
  }
}

for (const target of ['slide', 'plugin']) {
  for (const settlement of ['thenable rejection', 'thenable fulfillment', 'promise fulfillment']) {
    test(`lifecycle observes ${target} teardown ${settlement} without duplicate lookup`, async t => withDOM(async ({ document }) => {
      const failure = new Error('ordinary teardown rejection')
      const reports = []
      const cleaned = []
      let reads = 0
      let calls = 0
      const result = settlement === 'promise fulfillment'
        ? Promise.resolve({
          get then() {
            if (++reads !== 1) throw new Error('ignored teardown value was re-inspected')
            return undefined
          },
        })
        : {
          get then() {
            if (++reads !== 1) return undefined
            return function (resolve, reject) {
              assert.equal(this, result)
              calls++
              if (settlement === 'thenable rejection') reject(failure)
              else resolve(42)
            }
          },
        }
      t.mock.method(console, 'error', (...args) => { reports.push(args) })
      function cleanup() { cleaned.push('observed'); return result }
      const gallery = new Expose([{
        src: () => ({ element: document.createElement('article'), destroy: target === 'slide' ? cleanup : undefined }),
      }, {
        src: () => ({ element: document.createElement('article'), destroy: () => cleaned.push('healthy slide') }),
      }], { animation: 'none', preload: 1 })
      if (target === 'plugin') {
        gallery.use({ name: 'healthy', install() {}, destroy: () => cleaned.push('healthy plugin') })
        gallery.use({ name: 'observed', install() {}, destroy: cleanup })
      }
      try {
        await gallery.open()
        if (target === 'slide') await gallery.close()
        else gallery.destroy()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(reads, 1)
        assert.equal(calls, settlement === 'promise fulfillment' ? 0 : 1)
        assert.deepEqual(reports, settlement === 'thenable rejection' ? [[target === 'slide' ? 'Expose: slide cleanup failed' : 'Expose: plugin "observed" failed to destroy', failure]] : [])
        assert.deepEqual(cleaned, target === 'slide' ? ['observed', 'healthy slide'] : ['observed', 'healthy plugin', 'healthy slide'])
        assert.equal(gallery.isOpen(), false)
        assert.equal(document.querySelector('.expose'), null)
      } finally { gallery.destroy() }
    }))
  }
}

test('a fullscreen handoff cannot take fullscreen back from a newer owner', async () => withDOM(async ({ document }) => {
  const fullscreen = createFullscreen()
  const gallery = new Expose(slides(1), { animation: 'none', plugins: [fullscreen] })
  try {
    await gallery.open()
    const overlay = document.querySelector('.expose')
    const replacement = document.createElement('video')
    overlay.requestFullscreen = async () => { document.fullscreenElement = overlay }
    document.fullscreenElement = document.createElement('video')
    let finish
    document.exitFullscreen = () => new Promise(resolve => { finish = resolve })
    const pending = fullscreen.toggle()
    document.fullscreenElement = replacement
    finish()
    await pending
    assert.equal(document.fullscreenElement, replacement)
  } finally { gallery.destroy() }
}))

test('a synchronous fullscreen exit failure cannot strand an open dialog', async () => withDOM(async ({ document, button }) => {
  const gallery = new Expose(slides(1), { animation: 'none' })
  try {
    await gallery.open()
    document.fullscreenElement = document.querySelector('.expose')
    document.exitFullscreen = () => { throw new Error('document is not active') }
    await gallery.close()
    assert.equal(gallery.isOpen(), false)
    assert.equal(document.querySelector('.expose'), null)
    assert.equal(document.activeElement, button)
    document.fullscreenElement = null
    await gallery.open()
    assert.equal(document.querySelectorAll('.expose').length, 1)
  } finally { gallery.destroy() }
}))

test('close and DOM teardown share a pending fullscreen exit', async () => withDOM(async ({ document }) => {
  const gallery = new Expose(slides(1), { animation: 'none', plugins: [createFullscreen()] })
  let finish
  const exiting = new Promise(resolve => { finish = resolve })
  try {
    await gallery.open()
    document.fullscreenElement = document.querySelector('.expose')
    let exits = 0
    document.exitFullscreen = () => { exits++; return exiting }
    await gallery.close()
    assert.equal(exits, 1)
    assert.equal(document.querySelector('.expose'), null)
    document.fullscreenElement = null
    finish()
    await gallery.open()
    document.fullscreenElement = document.querySelector('.expose')
    gallery.destroy()
    assert.equal(exits, 2)
  } finally {
    finish()
    gallery.destroy()
  }
}))

test('a late fullscreen grant releases only the overlay that requested it', async () => withDOM(async ({ document }) => {
  const fullscreen = createFullscreen()
  const gallery = new Expose(slides(1), { animation: 'none', plugins: [fullscreen] })
  try {
    let exits = 0
    document.exitFullscreen = async () => { exits++; document.fullscreenElement = null }
    await gallery.open()
    for (const replaced of [false, true]) {
      const old = document.querySelector('.expose')
      let grant
      old.requestFullscreen = () => new Promise(resolve => { grant = resolve })
      const pending = fullscreen.toggle()
      await gallery.close()
      await gallery.open()
      const current = document.querySelector('.expose')
      document.fullscreenElement = replaced ? current : old
      grant()
      await pending
      assert.equal(document.fullscreenElement, replaced ? current : null)
      assert.equal(exits, 1)
    }
  } finally { gallery.destroy() }
}))

test('finite navigation keeps keyboard focus inside the modal when an arrow disappears', async () => withDOM(async ({ document, button }) => {
  const gallery = new Expose(slides(2), { loop: false, animation: 'none' })
  try {
    await gallery.open(0)
    const overlay = document.querySelector('.expose')
    const previous = overlay.querySelector('.expose__nav--prev')
    const next = overlay.querySelector('.expose__nav--next')
    assert.equal(previous.style.display, 'none')
    next.focus()
    await gallery.next()
    assert.equal(next.style.display, 'none')
    assert.equal(document.activeElement, previous)

    previous.focus()
    await gallery.prev()
    assert.equal(previous.style.display, 'none')
    assert.equal(document.activeElement, next)

    gallery.removeSlide(1)
    assert.equal(next.isConnected, false)
    assert.equal(document.activeElement, overlay)

    gallery.addSlide({ src: '/replacement.jpg' })
    button.focus()
    gallery.removeSlide(1)
    assert.equal(document.activeElement, button, 'do not steal a newer host focus')
  } finally { gallery.destroy() }
}))

test('gallery restores focus when a contextual toolbar action becomes unavailable', async () => withDOM(async ({ document, button: host }) => {
  const items = slides(2)
  let actions
  const gallery = new Expose(items, {
    animation: 'none',
    plugins: [{ name: 'focus-actions', install(context) { actions = context.toolbar } }],
    toolbar: [{ name: 'contextual', title: 'Contextual action', icon: 'X', onClick() {}, visible: slide => slide === items[0] }],
  })
  try {
    await gallery.open(0)
    const overlay = document.querySelector('.expose')
    const button = overlay.querySelectorAll('button').find(el => el.dataset.name === 'contextual')
    button.focus()
    await gallery.goTo(1)
    assert.equal(button.style.display, 'none')
    assert.ok(document.activeElement === overlay)

    actions.add({ name: 'temporary', title: 'Temporary action', icon: 'X', onClick() {} })
    const temporary = overlay.querySelectorAll('button').find(el => el.dataset.name === 'temporary')
    temporary.focus()
    actions.remove('temporary')
    assert.equal(temporary.isConnected, false)
    assert.ok(document.activeElement === overlay)

    await gallery.goTo(0)
    host.focus()
    await gallery.goTo(1)
    assert.equal(document.activeElement, host)
  } finally { gallery.destroy() }
}))


for (const { action, preload } of [
  { action: 'navigate', preload: 0 },
  { action: 'navigate', preload: 1 },
  { action: 'remove', preload: 0 },
  { action: 'replace', preload: 0 },
]) {
  test(`focus remains in the dialog when custom slide content is retired: ${action}, preload ${preload}`, async () => withDOM(async ({ document, button: host }) => {
    const old = document.createElement('button')
    const next = document.createElement('button')
    const gallery = new Expose([{ src: () => old }, { src: () => next }], { animation: 'none', preload, loop: false })
    const remove = Element.prototype.remove
    // A native removal clears focus if the removed subtree owns it. Model
    // that boundary here; the browser fixture also checks the actual DOM.
    Element.prototype.remove = function () {
      if (this.parentElement && this.contains(document.activeElement)) document.activeElement = document.body
      return remove.call(this)
    }
    try {
      await gallery.open(0)
      const overlay = document.querySelector('.expose')
      old.focus()
      if (action === 'navigate') await gallery.goTo(1)
      else if (action === 'remove') gallery.removeSlide(0)
      else gallery.setSlides([{ src: () => document.createElement('button') }])
      assert.equal(gallery.isOpen(), true)
      assert.ok(document.activeElement === overlay, 'retiring custom content must keep modal focus')
      if (action === 'navigate' && preload) assert.equal(old.isConnected, true)
      else assert.equal(old.isConnected, false)
      await gallery.close()
      assert.equal(document.activeElement, host)
    } finally { gallery.destroy(); Element.prototype.remove = remove }
  }))
}

test('retained custom content and newer focus keep ownership through slide replacement or removal', async () => withDOM(async ({ document, button: host }) => {
  const retained = document.createElement('button')
  const gallery = new Expose([{ src: () => document.createElement('button') }, { src: () => retained }], {
    animation: 'none', preload: 1, loop: false,
  })
  try {
    await gallery.open(1)
    retained.focus()
    gallery.removeSlide(0)
    assert.equal(document.activeElement, retained)
    assert.equal(retained.isConnected, true)
    const replacement = document.createElement('button')
    gallery.on('slide:load', ({ element }) => {
      if (element.contains(replacement)) replacement.focus()
    })
    gallery.setSlides([{ src: () => replacement }])
    assert.equal(document.activeElement, replacement)
  } finally { gallery.destroy() }

  let opened
  const top = new Expose([{ src: () => document.createElement('button') }], { animation: 'none' })
  for (const moveFocus of [() => host.focus(), () => { opened = top.open() }]) {
    const old = document.createElement('button')
    const lower = new Expose([{ src: () => ({ element: old, destroy: moveFocus }) }, {
      src: () => document.createElement('button'),
    }], { animation: 'none', preload: 0 })
    try {
      await lower.open(0)
      old.focus()
      await lower.goTo(1)
      if (opened) {
        await opened
        const overlays = document.querySelectorAll('.expose')
        assert.equal(document.activeElement, overlays[overlays.length - 1])
      } else assert.equal(document.activeElement, host)
    } finally { lower.destroy() }
  }
  top.destroy()
}))


test('reused custom content restores its live focused control, or the dialog if no longer focusable', async () => withDOM(async ({ document }) => {
  const remove = Element.prototype.remove
  Element.prototype.remove = function () {
    if (this.parentElement && this.contains(document.activeElement)) document.activeElement = document.body
    return remove.call(this)
  }
  try {
    for (const disabled of [false, true]) {
      const cached = document.createElement('button')
      cached.focus = () => { if (!cached.disabled) document.activeElement = cached }
      const gallery = new Expose([{ src: () => cached }], { animation: 'none', preload: 0 })
      try {
        await gallery.open()
        cached.focus()
        gallery.setSlides([{ src: () => { cached.disabled = disabled; return cached } }])
        assert.equal(cached.isConnected, true)
        const expected = disabled ? document.querySelector('.expose') : cached
        assert.ok(document.activeElement === expected, 'reused content must not leave focus on the body')
      } finally { gallery.destroy() }
    }
  } finally { Element.prototype.remove = remove }
}))


test('reused open-shadow content restores the actual focused descendant without stealing newer focus', async () => withDOM(async ({ document, button: opener }) => {
  const remove = Element.prototype.remove
  let root
  Element.prototype.remove = function () {
    if (this.parentElement && this.contains(document.activeElement)) {
      document.activeElement = document.body
      if (root) root.activeElement = null
    }
    return remove.call(this)
  }
  try {
    for (const action of ['retained', 'disabled', 'host']) {
      const cached = document.createElement('section')
      const host = document.createElement('div')
      cached.appendChild(host)
      const inner = document.createElement('input')
      root = { host, activeElement: null }
      host.shadowRoot = root
      // Native document focus is retargeted to this non-focusable shadow host.
      host.focus = () => {}
      inner.getRootNode = () => root
      Object.defineProperty(inner, 'isConnected', { get: () => host.isConnected })
      inner.focus = () => {
        if (!inner.disabled && inner.isConnected) {
          document.activeElement = host
          root.activeElement = inner
        }
      }
      opener.focus()
      const gallery = new Expose([{ src: () => cached }], { animation: 'none', preload: 0 })
      try {
        await gallery.open()
        inner.focus()
        assert.equal(document.activeElement, host)
        assert.equal(root.activeElement, inner)
        if (action === 'host') gallery.on('slide:load', () => opener.focus())
        gallery.setSlides([{ src: () => { inner.disabled = action === 'disabled'; return cached } }])
        assert.equal(inner.isConnected, true)
        const expected = action === 'retained' ? host : action === 'disabled' ? document.querySelector('.expose') : opener
        assert.equal(document.activeElement, expected, action)
        assert.equal(root.activeElement, action === 'retained' ? inner : null, action)
        await gallery.close()
        assert.equal(document.activeElement, opener)
      } finally { gallery.destroy() }
    }
  } finally { Element.prototype.remove = remove }
}))

for (const preload of [0, 1]) {
  test(`collection cleanup navigation publishes replacement before advancing (preload ${preload})`, async () => withDOM(async ({ document }) => {
    let gallery, continued, cleanups = 0
    const make = caption => ({
      caption,
      src: () => {
        const element = document.createElement('article')
        element.dataset.id = caption
        return element
      },
    })
    const retired = {
      caption: 'old',
      src: () => {
        const element = document.createElement('article')
        element.dataset.id = 'old'
        return {
          element,
          destroy() {
            cleanups++
            continued = gallery.goTo(1)
          },
        }
      },
    }
    const autoplay = createAutoplay({ interval: 60000 })
    gallery = new Expose([retired, make('old-next')], {
      animation: 'none', preload, loop: false, plugins: [createCaptions(), autoplay],
    })
    const observations = []
    const observe = (event, index, caption) => {
      const visible = document.querySelectorAll('.expose__slide')
        .filter(el => el.style.display !== 'none').map(el => el.querySelector('article')?.dataset.id)
      observations.push([event, index, caption, gallery.getIndex(),
        document.querySelector('.expose__caption').textContent, visible, autoplay.isActive()])
    }
    gallery.on('slide:change', ({ index, slide }) => observe('slide', index, slide.caption))
    gallery.on('slides:change', () => observe('slides', gallery.getIndex(), gallery.getSlide().caption))
    try {
      await gallery.open(0)
      assert.equal(autoplay.start(), true)
      gallery.setSlides([make('new0'), make('new1'), make('new2')])
      assert.equal(gallery.getIndex(), 0, 'replacement must commit before cleanup-requested navigation')
      await continued
      assert.equal(cleanups, 1)
      assert.equal(gallery.getIndex(), 1)
      assert.deepEqual(observations, [
        ['slide', 0, 'new0', 0, 'new0', ['new0'], true],
        ['slides', 0, 'new0', 0, 'new0', ['new0'], true],
        ['slide', 1, 'new1', 1, 'new1', ['new1'], true],
      ])
    } finally { gallery.destroy() }
  }))
}

test('cleanup navigation observes the clamped selection of a shorter replacement', async () => withDOM(async ({ document }) => {
  let gallery, continued, observedIndex
  const retired = {
    src: () => ({
      element: document.createElement('article'),
      destroy() {
        observedIndex = gallery.getIndex()
        continued = gallery.goTo(0)
      },
    }),
  }
  const replacement = [{ src: '/first.jpg' }, { src: '/second.jpg' }]
  gallery = new Expose([{ src: '/old-first.jpg' }, { src: '/old-second.jpg' }, retired], {
    animation: 'none', preload: 0, loop: false,
  })
  const changes = []
  gallery.on('slide:change', ({ index, slide }) => changes.push([index, slide.src]))
  try {
    await gallery.open(2)
    gallery.setSlides(replacement)
    assert.equal(observedIndex, 1)
    assert.equal(gallery.getSlide(), replacement[1])
    await continued
    assert.deepEqual(changes, [[1, '/second.jpg'], [0, '/first.jpg']])
    assert.equal(gallery.getSlide(), replacement[0])
  } finally { gallery.destroy() }
}))

for (const supersede of ['replace', 'close']) {
  test('cleanup-requested navigation cannot publish after nested ' + supersede, async () => withDOM(async ({ document }) => {
    let gallery, continued, closing
    const latest = { src: '/latest.jpg', caption: 'latest' }
    const retired = {
      src: () => ({
        element: document.createElement('article'),
        destroy() {
          continued = gallery.goTo(1)
          if (supersede === 'replace') gallery.setSlides([latest])
          else closing = gallery.close()
        },
      }),
    }
    gallery = new Expose([retired], { animation: 'none', preload: 0, plugins: [createCaptions()] })
    const changes = []
    gallery.on('slide:change', ({ slide }) => {
      const visible = document.querySelectorAll('.expose__slide').filter(el => el.style.display !== 'none')
      changes.push([slide.src, visible.length, document.querySelector('.expose__caption')?.textContent])
    })
    try {
      await gallery.open()
      gallery.setSlides([{ src: '/first.jpg' }, { src: '/second.jpg' }])
      await continued
      if (closing) await closing
      if (supersede === 'replace') {
        assert.equal(gallery.getSlide(), latest)
        assert.deepEqual(changes, [['/latest.jpg', 1, 'latest']])
      } else {
        assert.equal(gallery.isOpen(), false)
        assert.deepEqual(changes, [])
        assert.equal(document.querySelector('.expose'), null)
      }
    } finally { gallery.destroy() }
  }))
}

for (const preload of [0, 1]) {
  test(`empty replacement closes when renderer cleanup appends a slide (preload ${preload})`, async () => withDOM(async ({ document, button }) => {
    let gallery, cleanups = 0
    const appended = { src: '/replenished.jpg' }
    const retired = {
      src: () => ({
        element: document.createElement('article'),
        destroy() {
          cleanups++
          gallery.addSlide(appended)
        },
      }),
    }
    gallery = new Expose([retired, { src: '/old-next.jpg' }], { animation: 'none', preload, loop: false })
    const changes = [], collectionChanges = []
    gallery.on('slide:change', ({ slide }) => changes.push(slide))
    gallery.on('slides:change', ({ slides }) => collectionChanges.push([slides, gallery.getSlides()]))
    try {
      button.focus()
      await gallery.open()
      gallery.setSlides([])
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cleanups, 1)
      assert.equal(gallery.isOpen(), false)
      assert.equal(document.querySelector('.expose'), null)
      assert.equal(document.activeElement, button)
      assert.deepEqual(gallery.getSlides(), [appended])
      assert.equal(gallery.getSlide(), null)
      assert.deepEqual(changes, [])
      assert.ok(collectionChanges.length >= 1)
      for (const [published, current] of collectionChanges) assert.deepEqual(published, current)
      await gallery.open()
      assert.equal(gallery.getSlide(), appended)
    } finally { gallery.destroy() }
  }))
}

for (const preload of [0, 1]) for (const appendFrom of ['none', 'cleanup', 'event']) {
  test(`removing the sole slide closes even when ${appendFrom} appends content (preload ${preload})`, async () => withDOM(async ({ document, button }) => {
    let gallery, cleanups = 0, renders = 0
    const appended = { src: () => { renders++; return document.createElement('article') } }
    const retired = {
      src: () => ({ element: document.createElement('button'), destroy() {
        cleanups++
        if (appendFrom === 'cleanup') gallery.addSlide(appended)
      } }),
    }
    gallery = new Expose([retired], { animation: 'none', preload, loop: false })
    const events = []
    gallery.on('slide:change', ({ slide }) => events.push(['slide', slide]))
    gallery.on('slides:change', ({ slides }) => {
      events.push(['slides', slides, gallery.getSlides()])
      if (appendFrom === 'event' && slides.length === 0) gallery.addSlide(appended)
    })
    gallery.on('close', () => events.push(['close']))
    gallery.on('close:complete', () => events.push(['complete']))
    try {
      button.focus()
      await gallery.open()
      document.querySelector('.expose__slide').querySelector('button').focus()
      assert.equal(gallery.removeSlide(0), undefined)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cleanups, 1)
      assert.equal(gallery.isOpen(), false)
      assert.equal(document.querySelector('.expose'), null)
      assert.equal(document.activeElement, button)
      assert.equal(gallery.getSlide(), null)
      assert.equal(gallery.getIndex(), -1)
      assert.deepEqual(gallery.getSlides(), appendFrom === 'none' ? [] : [appended])
      assert.equal(events.filter(([name]) => name === 'slide').length, 0)
      assert.deepEqual(events.filter(([name]) => name !== 'slides'), [['close'], ['complete']])
      for (const [name, published, current] of events) if (name === 'slides') assert.deepEqual(published, current)
      if (appendFrom === 'none') assert.equal(events.filter(([name]) => name === 'slides').length, 1)
      else {
        const beforeOpen = renders
        await gallery.open()
        assert.equal(gallery.getSlide(), appended)
        assert.equal(renders, beforeOpen + 1)
      }
    } finally { gallery.destroy() }
  }))
}

for (const supersede of ['replace', 'close']) {
  test(`sole-slide removal honors nested ${supersede} from renderer cleanup`, async () => withDOM(async ({ document, button }) => {
    let gallery, closing, cleanups = 0, renders = 0, appendedRenders = 0, releases = 0
    const appended = { src: () => { appendedRenders++; return { element: document.createElement('article'), destroy() { releases++ } } } }
    const latest = { src: () => { renders++; return document.createElement('article') } }
    const retired = { src: () => ({ element: document.createElement('button'), destroy() {
      cleanups++
      gallery.addSlide(appended)
      if (supersede === 'replace') gallery.setSlides([latest])
      else closing = gallery.close()
    } }) }
    gallery = new Expose([retired], { animation: 'none', preload: 1, loop: false })
    const changes = []
    gallery.on('slide:change', ({ slide }) => changes.push(slide))
    try {
      button.focus()
      await gallery.open()
      assert.equal(gallery.removeSlide(0), undefined)
      if (closing) await closing
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cleanups, 1)
      if (supersede === 'replace') {
        assert.equal(gallery.isOpen(), true)
        assert.deepEqual(gallery.getSlides(), [latest])
        assert.equal(gallery.getSlide(), latest)
        assert.deepEqual(changes, [latest])
        assert.equal(renders, 1)
      } else {
        assert.equal(gallery.isOpen(), false)
        assert.deepEqual(gallery.getSlides(), [appended])
        assert.equal(gallery.getSlide(), null)
        assert.equal(document.activeElement, button)
        assert.deepEqual(changes, [])
      }
      assert.equal(releases, appendedRenders)
    } finally { gallery.destroy() }
  }))
}

test('removing the sole slide while closed emits one collection update without opening or closing', async () => withDOM(async ({ document }) => {
  let renders = 0
  const gallery = new Expose([{ src: () => { renders++; return document.createElement('article') } }], { animation: 'none' })
  const events = []
  gallery.on('slides:change', ({ slides }) => events.push(slides))
  gallery.on('close', () => events.push('close'))
  gallery.on('slide:change', () => events.push('slide'))
  try {
    assert.equal(gallery.removeSlide(0), undefined)
    assert.equal(gallery.isOpen(), false)
    assert.equal(gallery.getIndex(), -1)
    assert.equal(gallery.getSlide(), null)
    assert.equal(renders, 0)
    assert.deepEqual(events, [[]])
  } finally { gallery.destroy() }
}))

for (const supersede of ['replace', 'close']) {
  test(`empty replacement honors nested ${supersede} from renderer cleanup`, async () => withDOM(async ({ document, button }) => {
    let gallery, closing, cleanups = 0
    const latest = { src: '/latest.jpg' }
    const retired = {
      src: () => ({
        element: document.createElement('article'),
        destroy() {
          cleanups++
          gallery.addSlide({ src: '/appended.jpg' })
          if (supersede === 'replace') gallery.setSlides([latest])
          else closing = gallery.close()
        },
      }),
    }
    gallery = new Expose([retired], { animation: 'none', preload: 1, loop: false })
    const changes = []
    gallery.on('slide:change', ({ slide }) => changes.push(slide))
    try {
      button.focus()
      await gallery.open()
      gallery.setSlides([])
      if (closing) await closing
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(cleanups, 1)
      if (supersede === 'replace') {
        assert.equal(gallery.isOpen(), true)
        assert.equal(gallery.getSlide(), latest)
        assert.deepEqual(changes, [latest])
        assert.deepEqual(document.querySelectorAll('.expose__slide').filter(el => el.style.display !== 'none')
          .map(el => el.querySelector('img')?.src), [latest.src])
      } else {
        assert.equal(gallery.isOpen(), false)
        assert.equal(document.querySelector('.expose'), null)
        assert.equal(document.activeElement, button)
        assert.deepEqual(changes, [])
      }
    } finally { gallery.destroy() }
  }))
}

for (const placement of ['before', 'after']) {
  for (const [mutation, event] of [
    ['replace', 'slide:change'], ['same-descriptors', 'slide:change'],
    ['remove', 'slide:change'], ['append', 'slides:change'],
    ['replace', 'slides:change'], ['remove', 'slides:change'],
  ]) {
    test(`transform commands own the current collection (${mutation}, ${event}, listener ${placement})`, async () => withDOM(async ({ document }) => {
      const { createTransform } = await import('../src/plugins/transform.js')
      const transform = createTransform()
      const initial = slides(3)
      const gallery = new Expose(initial, { animation: 'none', preload: 1 })
      const otherTransform = createTransform()
      const other = new Expose(slides(2), { animation: 'none', preload: 0, plugins: [otherTransform] })
      let context, armed = false
      const observations = []
      const rotations = []
      const currentStyle = () => context.getSlideElement()?.transformEl.style.transform ?? ''
      const currentButton = () => context.getSlide()
      const callback = () => {
        if (!armed) return
        observations.push({ before: currentStyle(), selected: currentButton() })
        transform.rotateCW()
        observations.push({ after: currentStyle() })
      }
      if (placement === 'before') gallery.on(event, callback)
      gallery.use(transform)
      if (placement === 'after') gallery.on(event, callback)
      gallery.use({ name: 'observe-transform', install(ctx) { context = ctx } })
      gallery.on('rotate', ({ rotation }) => rotations.push(rotation))
      try {
        await other.open(0)
        otherTransform.rotateCCW()
        const otherSurface = document.querySelector('.expose__slide-transform')
        const otherStyle = otherSurface.style.transform
        await gallery.open(1)
        transform.rotateCW()
        transform.flipH()
        assert.match(currentStyle(), /rotate\(90deg\).*scaleX\(-1\)/)
        rotations.length = 0
        armed = true
        const replacement = slides(3)
        if (mutation === 'replace') gallery.setSlides(replacement)
        if (mutation === 'same-descriptors') gallery.setSlides(gallery.getSlides())
        if (mutation === 'remove') gallery.removeSlide(0)
        if (mutation === 'append') gallery.addSlide(replacement[0])
        armed = false
        const selected = mutation === 'replace' ? replacement[1] : initial[1]
        assert.equal(currentButton(), selected)
        assert.equal(observations.length, 2)
        assert.match(observations[0].before, /^(|rotate\(0deg\) scaleX\(1\) scaleY\(1\))$/)
        assert.equal(observations[0].selected, selected)
        assert.deepEqual(rotations, [90])
        const rotation = 'rotate(90deg) scaleX(1) scaleY(1)'
        assert.equal(observations[1].after, rotation)
        assert.equal(currentStyle(), rotation)
        const index = gallery.getIndex()
        await gallery.goTo(index === 0 ? 1 : 0)
        assert.match(currentStyle(), /^(|rotate\(0deg\) scaleX\(1\) scaleY\(1\))$/)
        await gallery.goTo(index)
        assert.equal(currentStyle(), rotation)
        assert.equal(otherSurface.style.transform, otherStyle)
        await gallery.close()
        await gallery.open(index)
        assert.match(currentStyle(), /^(|rotate\(0deg\) scaleX\(1\) scaleY\(1\))$/)
      } finally { gallery.destroy(); other.destroy() }
    }))
  }
}

test('transform is reset before public slide publication even without a new command', async () => withDOM(async () => {
  const { createTransform } = await import('../src/plugins/transform.js')
  const transform = createTransform()
  const gallery = new Expose(slides(3), { animation: 'none', preload: 1 })
  let context
  const observed = []
  gallery.on('slide:change', () => observed.push(context.getSlideElement()?.transformEl.style.transform ?? ''))
  gallery.use(transform)
  gallery.use({ name: 'observe-before-transform', install(ctx) { context = ctx } })
  try {
    await gallery.open(1)
    transform.rotateCW()
    transform.flipH()
    gallery.removeSlide(0)
    assert.deepEqual(observed, [''])
    assert.match(context.getSlideElement().transformEl.style.transform, /^(|rotate\(0deg\) scaleX\(1\) scaleY\(1\))$/)
  } finally { gallery.destroy() }
}))

test('a nested collection supersedes older transform commands without clearing the latest one', async () => withDOM(async () => {
  const { createTransform } = await import('../src/plugins/transform.js')
  const transform = createTransform()
  const gallery = new Expose(slides(3), { animation: 'none', preload: 1 })
  const intermediate = { src: '/intermediate.jpg' }
  const latest = { src: '/latest.jpg' }
  let context
  const rotations = []
  gallery.on('slide:change', ({ slide }) => {
    if (slide === intermediate) {
      transform.rotateCW()
      gallery.setSlides([latest])
    } else if (slide === latest) transform.rotateCCW()
  })
  gallery.use(transform)
  gallery.use({ name: 'observe-nested', install(ctx) { context = ctx } })
  gallery.on('rotate', ({ rotation }) => rotations.push(rotation))
  try {
    await gallery.open(0)
    transform.rotateCW()
    transform.flipH()
    rotations.length = 0
    gallery.setSlides([intermediate])
    assert.equal(gallery.getSlide(), latest)
    assert.deepEqual(rotations, [90, -90])
    const expected = 'rotate(-90deg) scaleX(1) scaleY(1)'
    assert.equal(context.getSlideElement().transformEl.style.transform, expected)
    // Invalid/no-op collection requests are not genuine collection commits.
    gallery.removeSlide(10)
    assert.throws(() => gallery.setSlides([null]), TypeError)
    assert.equal(context.getSlideElement().transformEl.style.transform, expected)
    // Public custom event emission is not itself a collection replacement.
    context.emit('slides:change', { slides: gallery.getSlides() })
    assert.equal(context.getSlideElement().transformEl.style.transform, expected)
  } finally { gallery.destroy() }
}))

test('stacked open waits for one owned fullscreen exit and only then publishes each gallery', async () => withDOM(async ({ document, button }) => {
  const a = new Expose(slides(3), { animation: 'none' })
  const b = new Expose(slides(3), { animation: 'none' })
  const c = new Expose(slides(3), { animation: 'none' })
  const opened = []
  b.on('open', ({ index }) => opened.push(['b', index]))
  c.on('open', ({ index }) => opened.push(['c', index]))
  let finish
  let exits = 0
  try {
    await a.open()
    const lower = document.querySelector('.expose')
    document.fullscreenElement = lower
    document.exitFullscreen = () => { exits++; return new Promise(resolve => { finish = resolve }) }
    const first = b.open(2)
    const repeated = b.open(0)
    const second = c.open(1)
    assert.equal(exits, 1, 'both admissions share the native exit')
    assert.equal(b.isOpen(), false)
    assert.equal(c.isOpen(), false)
    assert.equal(b.getIndex(), -1)
    assert.equal(c.getIndex(), -1)
    assert.equal(document.activeElement, lower)
    assert.deepEqual(document.querySelectorAll('.expose'), [lower])
    assert.deepEqual(opened, [])
    await repeated
    document.fullscreenElement = null
    finish()
    await Promise.all([first, second])
    const [aRoot, bRoot, cRoot] = document.querySelectorAll('.expose')
    assert.equal(aRoot, lower)
    assert.equal(document.activeElement, cRoot)
    assert.deepEqual(opened, [['b', 2], ['c', 1]])
    assert.equal(b.getIndex(), 2)
    assert.equal(c.getIndex(), 1)
    await c.close()
    assert.equal(document.activeElement, bRoot)
    await b.close()
    assert.equal(document.activeElement, lower)
    await a.close()
    assert.equal(document.activeElement, button)
  } finally { document.fullscreenElement = null; c.destroy(); b.destroy(); a.destroy() }
}))

for (const mode of ['throw', 'reject', 'unchanged', 'replacement']) {
  test(`stacked open leaves the lower gallery owned when fullscreen exit ${mode}`, async () => withDOM(async ({ document, button }) => {
    const a = new Expose(slides(2), { animation: 'none' })
    const b = new Expose(slides(2), { animation: 'none' })
    let opened = 0
    b.on('open', () => opened++)
    let exits = 0
    try {
      await a.open()
      const lower = document.querySelector('.expose')
      const replacement = document.createElement('video')
      document.fullscreenElement = lower
      document.exitFullscreen = () => {
        exits++
        if (mode === 'throw') throw new Error('exit failed')
        if (mode === 'reject') return Promise.reject(new Error('exit failed'))
        if (mode === 'replacement') document.fullscreenElement = replacement
        return Promise.resolve()
      }
      await assert.rejects(b.open())
      assert.equal(exits, 1)
      assert.equal(b.isOpen(), false)
      assert.equal(b.getIndex(), -1)
      assert.equal(opened, 0)
      assert.equal(a.isOpen(), true)
      assert.equal(document.activeElement, lower)
      assert.deepEqual(document.querySelectorAll('.expose'), [lower])
      assert.equal(document.fullscreenElement, mode === 'replacement' ? replacement : lower)
      if (mode === 'replacement') document.fullscreenElement = null
      else document.exitFullscreen = async () => { exits++; document.fullscreenElement = null }
      await b.open()
      assert.equal(exits, mode === 'replacement' ? 1 : 2)
      assert.equal(opened, 1, 'failed admission remains retryable against the same lower owner')
      await b.close(); await a.close()
      assert.equal(document.activeElement, button)
    } finally { document.fullscreenElement = null; b.destroy(); a.destroy() }
  }))
}

for (const mode of ['close', 'destroy', 'empty', 'empty-append', 'reopen', 'replace']) {
  test(`pending stacked open respects ${mode} before the native fullscreen exit settles`, async () => withDOM(async ({ document, button }) => {
    const a = new Expose(slides(3), { animation: 'none' })
    const b = new Expose(slides(3), { animation: 'none' })
    let finish
    let exits = 0
    const opened = []
    b.on('open', ({ index }) => opened.push(index))
    try {
      await a.open()
      const lower = document.querySelector('.expose')
      document.fullscreenElement = lower
      document.exitFullscreen = () => { exits++; return new Promise(resolve => { finish = resolve }) }
      const pending = b.open(2)
      let retiredSettled = false
      void pending.then(() => { retiredSettled = true })
      assert.equal(b.isOpen(), false)
      let replacement
      if (mode === 'close' || mode === 'reopen') {
        await b.close()
        if (mode === 'reopen') replacement = b.open(0)
      } else if (mode === 'destroy') b.destroy()
      else if (mode === 'empty' || mode === 'empty-append') {
        if (mode === 'empty-append') b.once('slides:change', () => b.addSlide(slides(1)[0]))
        b.setSlides([])
      } else b.setSlides(slides(1))
      assert.equal(exits, 1)
      assert.deepEqual(document.querySelectorAll('.expose'), [lower])
      assert.equal(document.activeElement, lower)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(retiredSettled, mode !== 'replace', 'canceled open settles before the shared native exit')
      document.fullscreenElement = null
      finish()
      await pending
      await replacement
      const admitted = mode === 'reopen' || mode === 'replace'
      assert.equal(b.isOpen(), admitted)
      assert.deepEqual(opened, admitted ? [0] : [])
      if (mode === 'empty-append') assert.equal(b.getSlides().length, 1, 'appended content is for a future explicit open')
      assert.equal(document.querySelectorAll('.expose').length, admitted ? 2 : 1)
      if (admitted) await b.close()
      await a.close()
      assert.equal(document.activeElement, button)
    } finally { document.fullscreenElement = null; b.destroy(); a.destroy() }
  }))
}

for (const retirement of ['close', 'destroy']) {
  test(`pending stacked open survives lower gallery ${retirement} without a duplicate fullscreen exit`, async () => withDOM(async ({ document, button }) => {
    const a = new Expose(slides(2), { animation: 'none', plugins: [createFullscreen()] })
    const b = new Expose(slides(2), { animation: 'none' })
    let exits = 0
    let finish
    try {
      await a.open()
      document.fullscreenElement = document.querySelector('.expose')
      document.exitFullscreen = () => { exits++; return new Promise(resolve => { finish = resolve }) }
      const pending = b.open()
      await a[retirement]()
      assert.equal(exits, 1)
      assert.equal(b.isOpen(), false)
      assert.equal(document.querySelector('.expose'), null)
      assert.equal(document.activeElement, button)
      document.fullscreenElement = null
      finish()
      await pending
      assert.equal(b.isOpen(), true)
      assert.equal(document.querySelectorAll('.expose').length, 1)
      assert.equal(document.activeElement, document.querySelector('.expose'))
      await b.close()
      assert.equal(document.activeElement, button, 'new modal state retains the original host focus')
    } finally { document.fullscreenElement = null; b.destroy(); a.destroy() }
  }))
}

test('stacked admission does not exit an unrelated external fullscreen element', async () => withDOM(async ({ document }) => {
  const a = new Expose(slides(2), { animation: 'none' })
  const b = new Expose(slides(2), { animation: 'none' })
  let exits = 0
  try {
    await a.open()
    const external = document.createElement('video')
    document.fullscreenElement = external
    document.exitFullscreen = async () => { exits++; document.fullscreenElement = null }
    await b.open()
    assert.equal(exits, 0)
    assert.equal(document.fullscreenElement, external)
    await b.close(); await a.close()
    assert.equal(exits, 0)
    assert.equal(document.fullscreenElement, external)
  } finally { document.fullscreenElement = null; b.destroy(); a.destroy() }
}))


for (const mode of ['close', 'destroy']) {
  test(`canceled stacked open ignores a later fullscreen exit rejection after ${mode}`, async () => withDOM(async ({ document, button }) => {
    const a = new Expose(slides(2), { animation: 'none' })
    const b = new Expose(slides(2), { animation: 'none' })
    let reject
    try {
      await a.open()
      const lower = document.querySelector('.expose')
      document.fullscreenElement = lower
      document.exitFullscreen = () => new Promise((_resolve, fail) => { reject = fail })
      const pending = b.open()
      let settled = false
      void pending.then(() => { settled = true })
      await b[mode]()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(settled, true, 'retired caller must not wait on a delayed native exit')
      reject(new Error('late exit failure'))
      await pending
      assert.equal(b.isOpen(), false)
      assert.equal(document.activeElement, lower)
      assert.deepEqual(document.querySelectorAll('.expose'), [lower])
      document.fullscreenElement = null
      await a.close()
      assert.equal(document.activeElement, button)
    } finally { document.fullscreenElement = null; b.destroy(); a.destroy() }
  }))
}

test('a reentrant fresh stacked open joins the exit without reviving the canceled request', async () => withDOM(async ({ document, button }) => {
  const a = new Expose(slides(3), { animation: 'none' })
  const b = new Expose(slides(3), { animation: 'none' })
  let exits = 0
  let replacement
  let finish
  const opened = []
  b.on('open', ({ index }) => opened.push(index))
  try {
    await a.open()
    document.fullscreenElement = document.querySelector('.expose')
    document.exitFullscreen = () => {
      exits++
      void b.close()
      replacement = b.open(1)
      return new Promise(resolve => { finish = resolve })
    }
    const retired = b.open(2)
    assert.equal(exits, 1)
    assert.equal(b.isOpen(), false)
    assert.equal(document.querySelectorAll('.expose').length, 1)
    document.fullscreenElement = null
    finish()
    await Promise.all([retired, replacement])
    assert.deepEqual(opened, [1])
    assert.equal(b.getIndex(), 1)
    assert.equal(document.querySelectorAll('.expose').length, 2)
    await b.close(); await a.close()
    assert.equal(document.activeElement, button)
    assert.equal(document.documentElement.classList.contains('expose-noscroll'), false)
  } finally { document.fullscreenElement = null; b.destroy(); a.destroy() }
}))

for (const trigger of ['selected-load', 'preloaded-load', 'retained-removal']) {
  test('opening media activation belongs to the current wrapper after ' + trigger, async () => withDOM(async ({ document }) => {
    const [image, neighbor] = slides(2)
    const source = { src: { type: 'video', url: '/local.webm', autoplay: true, muted: true } }
    const originalCreate = document.createElement
    const plays = []
    document.createElement = tag => {
      const element = originalCreate(tag)
      if (tag === 'video') {
        element.paused = true
        element.play = () => { plays.push(element); element.paused = false; return Promise.resolve() }
      }
      return element
    }
    const gallery = new Expose(trigger === 'retained-removal' ? [source, image, neighbor] : [image, neighbor],
      { animation: 'none', preload: 1, loop: false })
    const active = () => document.querySelectorAll('.expose__slide')
      .find(element => element.style.display !== 'none')?.querySelector('video')
    let replaced = false
    let selected
    let playsAtChange
    gallery.on('slide:load', ({ index }) => {
      if (replaced || index !== (trigger === 'preloaded-load' ? 1 : 0)) return
      replaced = true
      if (trigger === 'retained-removal') gallery.removeSlide(1)
      else gallery.setSlides([source, image])
    })
    gallery.on('slide:change', () => {
      if (selected || !active()) return
      selected = active()
      playsAtChange = plays.length
      selected.pause()
    })
    try {
      await gallery.open()
      assert.equal(playsAtChange, 1, 'current media must activate before the replacement publishes its selection')
      assert.equal(active(), selected)
      assert.equal(plays.length, 1, 'retired opening work must not resume a manually paused current video')
      assert.equal(selected.paused, true)
      await gallery.goTo(1)
      assert.equal(selected.paused, true)
      await gallery.goTo(0)
      assert.equal(active(), selected, 'preloaded wrapper should be retained on revisit')
      assert.equal(plays.length, 2, 'leaving the selection retires its activation lease')
      assert.equal(selected.paused, false)
      await gallery.close()
      assert.equal(selected.paused, true)
      await gallery.open(0)
      assert.notEqual(active(), selected)
      assert.equal(plays.length, 3, 'a new overlay activates its new video once')
      assert.equal(active().paused, false)
    } finally { gallery.destroy() }
  }))
}
