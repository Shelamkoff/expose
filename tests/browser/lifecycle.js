function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function installDocumentListenerTracker() {
  const add = EventTarget.prototype.addEventListener
  const remove = EventTarget.prototype.removeEventListener
  const records = []
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    add.call(this, type, listener, options)
    if (this === document && listener) records.push({ type, listener, active: true })
  }
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    remove.call(this, type, listener, options)
    if (this !== document || !listener) return
    const record = records.find(item => item.active && item.type === type && item.listener === listener)
    if (record) record.active = false
  }
  return () => records.filter(record => record.active).length
}

const activeDocumentListeners = installDocumentListenerTracker()
const { AnimationManager, Expose } = await import('../../src/index.js')
const { ZoomManager } = await import('../../src/ZoomManager.js')
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
const slides = [1, 2, 3].map(index => ({ src: pixel, alt: `Image ${index}` }))

async function exerciseBuiltInAnimations() {
  const animations = [
    'blinds', 'blur', 'cube', 'drop', 'fade', 'flip', 'fold', 'glitch', 'iris',
    'none', 'puzzle', 'rotate', 'scatter', 'slide', 'stack', 'swirl', 'wipe', 'zoom-in',
  ]
  const errors = []
  const logError = console.error
  console.error = (...args) => errors.push(args.map(String).join(' '))
  try {
    for (const animation of animations) {
      assert(AnimationManager.get(animation), `Built-in animation "${animation}" was not registered`)
      const gallery = new Expose(slides, { animation, animationDuration: 15, preload: 1 })
      try {
        await gallery.open(0)
        const overlay = document.querySelector('.expose')
        assert(overlay?.style.opacity === '1', `Animation "${animation}" left its overlay transparent`)
        await gallery.next()
        assert(gallery.getIndex() === 1, `Animation "${animation}" did not navigate`)
        const visible = [...overlay.querySelectorAll('.expose__slide')].filter(el => el.style.display !== 'none')
        assert(visible.length === 1 && visible[0].querySelector('img')?.alt === 'Image 2',
          `Animation "${animation}" revealed the wrong slide`)
        assert(visible[0].children.length === 1 && visible[0].querySelector('img').style.visibility === '',
          `Animation "${animation}" left transition content behind`)
        await gallery.close()
        assert(!gallery.isOpen() && !overlay.isConnected, `Animation "${animation}" did not close`)
      } finally { gallery.destroy() }
      assert(errors.length === 0, `Animation "${animation}" reported an error: ${errors.join('; ')}`)
    }
  } finally { console.error = logError }
  return animations.length
}

async function exerciseShadowFocusReturn() {
  const host = document.createElement('div')
  document.body.append(host)
  const gallery = new Expose(slides, { animation: 'none' })
  const nested = new Expose(slides, { animation: 'none' })
  function addTrigger(parent) {
    const inner = document.createElement('div')
    parent.attachShadow({ mode: 'open' }).append(inner)
    const button = document.createElement('button')
    inner.attachShadow({ mode: 'open' }).append(button)
    button.focus()
    return button
  }
  try {
    const trigger = addTrigger(host)
    await gallery.open()
    const control = document.createElement('div')
    document.querySelector('.expose').append(control)
    const nestedTrigger = addTrigger(control)
    await nested.open()
    await nested.close()
    assert(nestedTrigger.matches(':focus'), 'Closing the top gallery lost focus inside the lower shadow tree')
    await gallery.close()
    assert(trigger.matches(':focus'), 'Closing the gallery lost its original shadow trigger')

    host.tabIndex = 0
    await gallery.open()
    trigger.disabled = true
    await gallery.close()
    assert(document.activeElement === host, 'A disabled shadow trigger prevented focus returning to its host')

    const component = host.shadowRoot.appendChild(document.createElement('div'))
    const shadow = component.attachShadow({ mode: 'open', delegatesFocus: true })
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('tabindex', '0')
    shadow.append(svg)
    svg.focus()
    await gallery.open()
    await gallery.close()
    assert(shadow.activeElement === svg, 'Closing the gallery lost the SVG trigger')

    await gallery.open()
    const replacement = document.createElement('button')
    svg.replaceWith(replacement)
    await gallery.close()
    assert(replacement.matches(':focus'), 'The shadow host did not delegate focus to the replacement')

    await gallery.open()
    const frame = host.shadowRoot.appendChild(document.createElement('iframe'))
    frame.contentDocument.body.append(replacement)
    const local = shadow.appendChild(document.createElement('button'))
    await gallery.close()
    assert(local.matches(':focus'), 'Focus followed an adopted trigger into a different document')
  } finally {
    nested.destroy()
    gallery.destroy()
    host.remove()
  }
}

async function exerciseInterruptedInitialFocus(action) {
  const trigger = document.querySelector('#focus-origin')
  const scrolling = () => getComputedStyle(document.documentElement).overflow
  trigger.focus()
  const before = scrolling()
  const gallery = new Expose(slides, { animation: 'none' })
  let interrupted = false
  let closing
  function interrupt(event) {
    if (interrupted || !event.target.matches('[role="dialog"]')) return
    interrupted = true
    if (action === 'destroy') gallery.destroy()
    else closing = gallery.close()
  }
  document.addEventListener('focusin', interrupt)
  try {
    await gallery.open()
    await closing
    assert(interrupted && !gallery.isOpen(), action + ' on initial focus did not dismiss the gallery')
    assert(!document.querySelector('.expose'), action + ' on initial focus left an overlay')
    assert(document.activeElement === trigger, action + ' on initial focus did not restore focus')
    assert(scrolling() === before, action + ' on initial focus leaked the page scroll lock')
  } finally {
    document.removeEventListener('focusin', interrupt)
    if (action === 'destroy') gallery.destroy()
  }

  const next = action === 'destroy' ? new Expose(slides, { animation: 'none' }) : gallery
  try {
    await next.open()
    assert(next.isOpen() && scrolling() === 'hidden', 'A later open must lock scrolling')
    await next.close()
    assert(scrolling() === before, 'A later close must restore scrolling')
  } finally { next.destroy() }
}

async function exerciseFailedCloseReporting() {
  const animationError = new Error('Custom exit animation failed')
  const reportingError = new Error('Host console adapter failed')
  Expose.registerAnimation('broken-exit-reporting-test', {
    enter(overlay) { overlay.style.opacity = '1' },
    exit() { throw animationError },
    transition() {},
  })
  const trigger = document.querySelector('#focus-origin')
  const gallery = new Expose(slides, { animation: 'broken-exit-reporting-test' })
  const underlyingOverflow = getComputedStyle(document.documentElement).overflow
  let completions = 0
  gallery.on('close:complete', () => { completions++ })
  const consoleError = console.error
  try {
    for (const [index, throws] of [false, true, false].entries()) {
      trigger.focus()
      await gallery.open(index)
      assert(gallery.isOpen() && gallery.getIndex() === index,
        'Expose could not reopen after closing with a failed exit animation')
      assert(getComputedStyle(document.documentElement).overflow === 'hidden',
        'Expose did not acquire the initial scroll lock')
      const reported = []
      console.error = (_, error) => {
        reported.push(error)
        if (throws) throw reportingError
      }
      try {
        await gallery.close()
      } finally {
        console.error = consoleError
      }
      assert(reported.length === 1 && reported[0] === animationError,
        'Expose did not report the original animation error exactly once')
      assert(!gallery.isOpen() && !document.querySelector('.expose'),
        'A failed diagnostic reporter kept Expose mounted')
      assert(getComputedStyle(document.documentElement).overflow === underlyingOverflow,
        'A failed diagnostic reporter retained the scroll lock')
      assert(document.activeElement === trigger, 'Expose did not restore focus after the failed exit animation')
      assert(completions === index + 1, 'Expose did not publish close completion exactly once')
    }
  } finally {
    gallery.destroy()
  }
}

async function exerciseFailedMotionReporting(action) {
  const animationError = new Error('Custom animation failed')
  let pendingFailure = true
  const failOnce = stage => {
    if (action !== stage || !pendingFailure) return
    pendingFailure = false
    throw animationError
  }
  const animation = 'broken-' + action + '-reporting-test'
  Expose.registerAnimation(animation, {
    enter(overlay) {
      failOnce('enter')
      overlay.style.opacity = '1'
    },
    exit() {},
    transition() { failOnce('transition') },
  })
  const gallery = new Expose(slides, { animation })
  const complete = []
  const changes = []
  gallery.on('open:complete', ({ index }) => complete.push(index))
  gallery.on('slide:change', ({ index }) => changes.push(index))
  const visibleImages = () => [...document.querySelectorAll('.expose .expose__slide')]
    .filter(slide => slide.style.display !== 'none')
    .map(slide => slide.querySelector('img')?.alt)
  const expectedIndex = action === 'enter' ? 0 : 1
  const consoleError = console.error
  try {
    if (action === 'transition') await gallery.open(0)
    const reported = []
    console.error = (_, error) => {
      reported.push(error)
      throw new Error('Host console adapter failed during ' + action)
    }
    try {
      if (action === 'enter') await gallery.open(0)
      else await gallery.next()
    } finally {
      console.error = consoleError
    }
    assert(reported.length === 1 && reported[0] === animationError,
      'Expose did not report the first ' + action + ' error exactly once')
    const visible = visibleImages()
    assert(gallery.isOpen() && gallery.getIndex() === expectedIndex
      && visible.length === 1 && visible[0] === 'Image ' + (expectedIndex + 1),
    'Expose left the visible slide and index inconsistent after ' + action)
    assert(document.querySelector('.expose').style.opacity === '1', 'Expose left its overlay transparent')
    assert(complete.length === 1 && complete[0] === 0, 'Expose did not deliver open completion exactly once')
    assert(expectedIndex === 0 ? changes.length === 0 : changes.length === 1 && changes[0] === expectedIndex,
      'Expose did not deliver the expected change after ' + action)

    await gallery.next()
    const recovered = visibleImages()
    assert(gallery.getIndex() === expectedIndex + 1 && recovered.length === 1
      && recovered[0] === 'Image ' + (expectedIndex + 2) && changes[expectedIndex] === expectedIndex + 1
      && changes.length === expectedIndex + 1 && complete.length === 1,
    'Expose did not recover for the next navigation after ' + action)
    await gallery.close()
  } finally {
    gallery.destroy()
  }
}

async function exerciseToolbarRegistrations(slides) {
  let toolbar
  let other
  const actions = new Expose(slides, {
    animation: 'none',
    plugins: [
      { name: 'actions', install(context) { toolbar = context.toolbar } },
      { name: 'other', install(context) { other = context.toolbar } },
    ],
  })
  try {
    await actions.open()
    const button = name => document.querySelector('[data-name="' + name + '"]')
    let checks = 0
    toolbar.add({
      name: 'on-first', icon: '1', onClick() {},
      visible(slide) { checks++; return slide === slides[0] },
    })
    toolbar.add({ name: 'on-second', icon: '2', onClick() {}, visible: slide => slide === slides[1] })
    assert(getComputedStyle(button('on-second')).display === 'none', 'late registration exposed an inapplicable action')
    assert(getComputedStyle(button('on-first')).display !== 'none' && checks === 1,
      'registration skipped its visibility predicate or reran unrelated predicates')
    await actions.goTo(1)
    assert(getComputedStyle(button('on-first')).display === 'none' && getComputedStyle(button('on-second')).display !== 'none',
      'late actions did not follow navigation')
    await actions.close()
    await actions.open(0)
    assert(getComputedStyle(button('on-first')).display !== 'none' && getComputedStyle(button('on-second')).display === 'none',
      'reopened actions lost their visibility rules')
    const iconError = new Error('icon unavailable')
    let failure
    try {
      toolbar.add({ name: 'retry', icon() { throw iconError }, onClick() {} })
    } catch (error) { failure = error }
    assert(failure === iconError, 'toolbar did not propagate the original factory error')
    toolbar.add({ name: 'retry', icon: 'R', onClick() {} })
    await actions.close()
    await actions.open()
    assert(document.querySelector('[data-name="retry"]')?.textContent === 'R',
      'failed registration prevented retry across open cycles')
    const calls = []
    toolbar.add({
      name: 'toggle', icon: 'T', toggle: true,
      onStateChange() {
        toolbar.remove('toggle')
        toolbar.add({ name: 'toggle', icon: 'N', onClick() { calls.push('new') } })
      },
      onClick() { calls.push('old') },
    })
    document.querySelector('[data-name="toggle"]').click()
    document.querySelector('[data-name="toggle"]').click()
    assert(calls.join() === 'new', 'a button removed by onStateChange still handled the click')
    for (const stage of ['callback', 'factory']) {
      for (const latest of [false, true]) {
        const name = `reentrant-${stage}-${latest}`
        let nested = false
        const notifications = []
        const icon = label => doc => {
          const element = doc.createElement('span')
          element.textContent = label
          return element
        }
        toolbar.add({
          name, toggle: true, icon: icon('initial'), onClick() {},
          onStateChange(active) {
            notifications.push(active)
            if (nested) return icon('latest')
            nested = true
            if (stage === 'callback') {
              toolbar.setToggleState(name, latest)
              return icon('obsolete')
            }
            return doc => {
              toolbar.setToggleState(name, latest)
              return icon('obsolete')(doc)
            }
          },
        })
        toolbar.setToggleState(name, true)
        const current = button(name)
        assert(current.getAttribute('aria-pressed') === String(latest)
          && current.classList.contains('expose__toolbar-btn--active') === latest
          && current.textContent === 'latest' && notifications.join() === [true, latest].join(),
        `A stale ${stage} icon overwrote the latest toggle appearance (${latest})`)
        toolbar.setToggleState(name, latest)
        assert(notifications.join() === [true, latest, latest].join() && current.textContent === 'latest',
          'A repeated explicit toggle state stopped updating its icon')
        toolbar.remove(name)
      }
    }
    toolbar.add({
      name: 'replace-toggle', toggle: true, icon: 'initial', onClick() {},
      onStateChange() {
        return doc => {
          toolbar.remove('replace-toggle')
          toolbar.add({ name: 'replace-toggle', icon: 'replacement', onClick() {} })
          const stale = doc.createElement('span')
          stale.textContent = 'obsolete'
          return stale
        }
      },
    })
    const retiredToggle = button('replace-toggle')
    toolbar.setToggleState('replace-toggle', true)
    assert(!retiredToggle.isConnected && retiredToggle.textContent === 'initial'
      && button('replace-toggle').textContent === 'replacement',
    'A retired icon factory still changed its former button or its replacement')
    toolbar.add({
      name: 'cancel',
      icon(doc) {
        toolbar.remove('cancel')
        return doc.createElement('span')
      },
      onClick() {},
    })
    assert(!document.querySelector('[data-name="cancel"]'), 'an unregistered button was mounted by its icon factory')
    toolbar.add({ name: 'cancel', icon: 'C', onClick() {} })
    assert(document.querySelector('[data-name="cancel"]')?.textContent === 'C', 'cancelled button blocked reuse')
    let creates = 0
    toolbar.add({
      name: 'replace',
      icon(doc) {
        if (++creates === 2) {
          toolbar.remove('replace')
          toolbar.add({ name: 'replace', icon: '2', onClick() {} })
        }
        return doc.createElement('span')
      },
      onClick() {},
    })
    await actions.close()
    await actions.open()
    const replacements = document.querySelectorAll('[data-name="replace"]')
    assert(replacements.length === 1 && replacements[0].textContent === '2',
      'opening a gallery mounted a replacement twice')
    let duplicate
    try {
      toolbar.add({
        name: 'shared', icon: 'A', onClick() {},
        get title() {
          other.add({ name: 'shared', icon: 'B', onClick() {} })
          return 'A'
        },
      })
    } catch (error) { duplicate = error }
    assert(duplicate instanceof Error, 'a duplicate name was accepted after reading the button options')
    toolbar.remove('shared')
    assert(document.querySelector('[data-name="shared"]')?.textContent === 'B',
      'rollback removed the registration of another plugin')
  } finally {
    actions.destroy()
  }
}

async function exerciseRetiredPluginCallbacks() {
  let cases = 0
  for (const event of ['open', 'close', 'custom:work']) {
    for (const initiator of ['host', 'plugin']) {
      const opener = document.createElement('button')
      opener.textContent = 'Open gallery'
      document.body.append(opener)
      opener.focus()
      const calls = [], owned = []
      let captured, publish
      const gallery = new Expose([{ src: doc => doc.createElement('article') }], { animation: 'none', preload: 0 })
      const destroy = () => { calls.push('destroy request'); gallery.destroy() }
      const addResource = kind => {
        calls.push(kind)
        const element = document.createElement('span')
        document.body.append(element)
        owned.push(element)
      }
      try {
        if (initiator === 'host') gallery.on(event, destroy)
        gallery.use({
          name: 'retired-observer',
          install(context) {
            captured = context
            if (initiator === 'plugin') context.on(event, destroy)
            context.on(event, () => addResource('retired on'))
            context.once(event, () => addResource('retired once'))
            context.on('destroy', () => calls.push('destroy event'))
          },
          destroy() {
            calls.push('plugin destroy')
            for (const element of owned) element.remove()
            owned.length = 0
          },
        })
        gallery.use({ name: 'publisher', install(context) { publish = context.emit } })
        if (event === 'open') await gallery.open()
        else if (event === 'close') { await gallery.open(); await gallery.close() }
        else publish(event)
        assert(calls.join(',') === 'destroy request,destroy event,plugin destroy',
          `${event}/${initiator}: retired plugin callback ran: ${calls}`)
        assert(!owned.length && !gallery.isOpen() && !document.querySelector('.expose'), `${event}/${initiator}: retired plugin leaked resources`)
        assert(document.activeElement === opener && !document.documentElement.classList.contains('expose-noscroll'),
          `${event}/${initiator}: focus or scroll ownership was lost`)
        let revoked = false
        try { captured.on('later', () => {}) } catch { revoked = true }
        assert(revoked, `${event}/${initiator}: plugin context was not revoked`)
        cases++
      } finally {
        for (const element of owned) element.remove()
        gallery.destroy(); opener.remove()
      }
    }
  }
  return cases
}

async function run() {
  const baselineListeners = activeDocumentListeners()

  const frame = document.createElement('iframe')
  document.body.appendChild(frame)
  const adopted = document.createElement('article')
  adopted.textContent = 'Adopted slide'
  frame.contentDocument.adoptNode(adopted)
  let adoptedCleanups = 0
  const adoptedGallery = new Expose([{
    src: () => ({ element: adopted, destroy: () => { adoptedCleanups++ } }),
  }], { animation: 'none' })
  try {
    await adoptedGallery.open()
    const content = document.querySelector('.expose__slide-content--custom')
    assert(content?.firstElementChild === adopted && content.textContent === 'Adopted slide',
      'Expose did not mount the adopted slide element')
  } finally {
    adoptedGallery.destroy()
    frame.remove()
  }
  assert(adoptedCleanups === 1, 'Expose did not clean up the adopted slide once')

  const zoomContainer = document.createElement('div')
  zoomContainer.style.width = '100px'
  zoomContainer.style.height = '100px'
  const zoomImage = document.createElement('img')
  zoomImage.className = 'expose__image'
  zoomImage.style.width = '100px'
  zoomImage.style.height = '100px'
  zoomContainer.appendChild(zoomImage)
  document.body.appendChild(zoomContainer)
  const captures = new Set()
  zoomContainer.setPointerCapture = id => captures.add(id)
  zoomContainer.releasePointerCapture = id => captures.delete(id)
  zoomContainer.hasPointerCapture = id => captures.has(id)
  const zoom = new ZoomManager({ emit() {} }, { zoomMin: 1, zoomMax: 4, zoomStep: 0.5 })
  zoom.attach(zoomContainer)
  const pointer = (type, id, x, y) => zoomContainer.dispatchEvent(new PointerEvent(type, {
    pointerId: id, pointerType: 'touch', isPrimary: id === 1, button: 0, clientX: x, clientY: y,
  }))
  pointer('pointerdown', 1, 10, 10)
  assert(captures.has(1), 'zoom did not capture its pointer')
  zoom.reset()
  assert(captures.size === 0, 'zoom reset lost an active pointer capture')
  pointer('pointerdown', 1, 10, 10)
  pointer('pointerdown', 2, 10, 10)
  pointer('pointermove', 2, 20, 10)
  pointer('pointermove', 2, 30, 10)
  assert(zoom.getScale() > 1, 'zero-distance pinch could not recover')
  pointer('pointerup', 2, 30, 10)
  const beforePan = zoomImage.style.transform
  pointer('pointermove', 1, 15, 10)
  assert(zoomImage.style.transform !== beforePan, 'remaining pinch pointer did not resume pan')
  zoom.destroy()
  zoomContainer.remove()

  const highMinContainer = document.createElement('div')
  highMinContainer.style.width = '100px'
  highMinContainer.style.height = '100px'
  const highMinImage = document.createElement('img')
  highMinImage.className = 'expose__image'
  highMinImage.style.width = '100px'
  highMinImage.style.height = '100px'
  highMinContainer.appendChild(highMinImage)
  document.body.appendChild(highMinContainer)
  highMinContainer.setPointerCapture = () => {}
  highMinContainer.releasePointerCapture = () => {}
  highMinContainer.hasPointerCapture = () => false
  const highMinZoom = new ZoomManager({ emit() {} }, { zoomMin: 2, zoomMax: 4, zoomStep: 0.5 })
  highMinZoom.attach(highMinContainer)
  assert(highMinImage.style.transform.includes('scale(2)'), 'zoomMin was not applied on attach')
  const minPointer = (type, x) => highMinContainer.dispatchEvent(new PointerEvent(type, {
    pointerId: 4, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: 50,
  }))
  minPointer('pointerdown', 50)
  minPointer('pointermove', 75)
  assert(highMinImage.style.transform.includes('translate3d(25px'),
    'zoomMin > 1 should permit panning an image larger than its viewport')
  minPointer('pointerup', 75)
  const beforeIndependentClicks = highMinImage.style.transform
  highMinContainer.dispatchEvent(new MouseEvent('click', { clientX: 50, clientY: 50, bubbles: true }))
  highMinContainer.dispatchEvent(new MouseEvent('click', { clientX: 50, clientY: 50, bubbles: true }))
  assert(highMinZoom.getScale() === 2 && highMinImage.style.transform === beforeIndependentClicks,
    'independent clicks must not change the configured minimum or pan')
  highMinContainer.dispatchEvent(new MouseEvent('dblclick', { clientX: 50, clientY: 50, detail: 2, button: 0, bubbles: true }))
  assert(highMinZoom.getScale() === 2.5, 'double-click zoom ignored a configured minimum at 2x')
  highMinZoom.destroy()
  highMinContainer.remove()

  // Test actual viewport geometry under the transform plugin's 2D wrapper.
  const panContainer = document.createElement('div')
  panContainer.style.cssText = 'position:fixed;left:100px;top:100px;width:100px;height:100px;overflow:hidden'
  const transformWrapper = panContainer.appendChild(document.createElement('div'))
  transformWrapper.className = 'expose__slide-transform'
  transformWrapper.style.cssText = 'width:100px;height:100px;transition:none;transform:rotate(90deg)'
  const panImage = transformWrapper.appendChild(document.createElement('img'))
  panImage.className = 'expose__image'
  panImage.src = pixel
  panImage.style.cssText = 'width:100px;height:100px;max-width:none;max-height:none;transition:none'
  document.body.appendChild(panContainer)
  panContainer.setPointerCapture = () => {}
  panContainer.hasPointerCapture = () => false
  const panZoom = new ZoomManager({ emit() {} }, { zoomMin: 2, zoomMax: 4 })
  try {
    for (const transform of ['rotate(90deg)', 'scaleX(-1)', 'rotate(90deg) scaleX(-1)']) {
      transformWrapper.style.transform = transform
      panZoom.attach(panContainer)
      panZoom.reset()
      const before = panImage.getBoundingClientRect()
      const panPointer = (type, x) => panContainer.dispatchEvent(new PointerEvent(type, {
        pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: 150,
      }))
      panPointer('pointerdown', 150)
      panPointer('pointermove', 175)
      panPointer('pointerup', 175)
      const after = panImage.getBoundingClientRect()
      assert(Math.abs(after.left - before.left - 25) < 0.1 && Math.abs(after.top - before.top) < 0.1,
        'panning did not follow viewport x-axis under ' + transform)
    }
  } finally { panZoom.destroy(); panContainer.remove() }

  const persistentPlugin = {
    name: 'persistent-button',
    install(context) {
      context.toolbar.add({ name: 'persistent', icon: 'P', title: 'Persistent', onClick() {} })
    },
  }
  const gallery = new Expose(slides, {
    animation: 'none',
    toolbar: ['counter'],
    plugins: [persistentPlugin],
  })
  await gallery.open(2)
  let latePluginRejected = false
  try { gallery.use({ name: 'late', install() {} }) } catch { latePluginRejected = true }
  assert(latePluginRejected, 'plugin installation while open was partially accepted')
  assert(document.querySelector('[data-name="persistent"]'), 'plugin toolbar button is missing on first open')
  await gallery.next()
  const counter = document.querySelector('.expose__counter-num')
  assert(counter?.style.transform === 'translateY(-100%)', 'last-to-first counter did not roll upward')
  await gallery.close()
  await gallery.open(0)
  assert(document.querySelector('[data-name="persistent"]'), 'plugin toolbar button disappeared after reopen')
  await gallery.close()
  gallery.destroy()

  await exerciseToolbarRegistrations(slides)

  const { createThumbnails } = await import('../../src/plugins/index.js')
  const thumbGallery = new Expose(slides, { animation: 'none', plugins: [createThumbnails()] })
  try {
    await thumbGallery.open(1)
    const thumbs = () => document.querySelectorAll('.expose__thumb')
    thumbs()[1].focus()
    const appended = { src: pixel, alt: 'Appended image' }
    thumbGallery.addSlide(appended)
    assert(document.activeElement === thumbs()[1], 'append moved keyboard focus out of the thumbnail strip')
    thumbGallery.removeSlide(0)
    assert(document.activeElement === thumbs()[0], 'removing an earlier slide lost the focused thumbnail')
    thumbGallery.setSlides([appended, slides[2], slides[1]])
    assert(document.activeElement === thumbs()[2], 'reordering slides changed the focused thumbnail destination')
    thumbGallery.removeSlide(2)
    assert(document.activeElement === thumbs()[1], 'removing the focused slide did not focus the nearest thumbnail')
  } finally { thumbGallery.destroy() }

  const dynamic = new Expose([slides[0]], { animation: 'none', toolbar: ['counter'] })
  await dynamic.open()
  assert(!document.querySelector('.expose__nav'), 'single-slide gallery rendered navigation')
  dynamic.addSlide(slides[1])
  assert(document.querySelector('.expose__nav--next'), 'navigation was not added with the second slide')
  assert(document.querySelector('.expose__counter')?.textContent === '1 / 2', 'counter total did not update')
  dynamic.removeSlide(1)
  assert(!document.querySelector('.expose__nav'), 'navigation remained after returning to one slide')
  dynamic.setSlides([])
  await new Promise(resolve => setTimeout(resolve, 0))
  assert(!dynamic.isOpen(), 'empty slide replacement did not close the gallery')
  dynamic.destroy()

  for (const preload of [0, 1]) {
    let gallery, cleanups = 0
    const host = document.querySelector('#focus-origin')
    const appended = { src: pixel, alt: 'Replenished' }
    const retired = {
      src: doc => ({
        element: doc.createElement('button'),
        destroy() {
          cleanups++
          gallery.addSlide(appended)
        },
      }),
    }
    gallery = new Expose([retired, slides[1]], { animation: 'none', preload, loop: false })
    try {
      host.focus()
      await gallery.open()
      document.querySelector('.expose__slide button').focus()
      gallery.setSlides([])
      await new Promise(resolve => setTimeout(resolve, 0))
      assert(cleanups === 1, 'empty replacement did not release its retired renderer exactly once')
      assert(!gallery.isOpen() && !document.querySelector('.expose'), 'cleanup append bypassed empty replacement close')
      assert(document.activeElement === host, 'empty replacement lost host focus')
      assert(gallery.getSlides().length === 1 && gallery.getSlides()[0] === appended, 'empty replacement discarded appended slide')
      await gallery.open()
      assert(gallery.getSlide() === appended && document.querySelector('.expose__slide img[alt="Replenished"]'),
        'next open could not select the appended slide')
    } finally { gallery.destroy() }
  }

  for (const preload of [0, 1]) {
    for (const appendFrom of ['cleanup', 'event', 'none']) {
      let gallery, cleanups = 0, rendered = 0, released = 0
      const host = document.querySelector('#focus-origin')
      const appended = { caption: 'Replenished', src: doc => {
        rendered++
        const element = doc.createElement('button')
        element.textContent = 'New slide'
        return { element, destroy() { released++ } }
      } }
      const retired = { src: doc => ({ element: doc.createElement('button'), destroy() {
        cleanups++
        if (appendFrom === 'cleanup') gallery.addSlide(appended)
      } }) }
      gallery = new Expose([retired], { animation: 'none', preload, loop: false })
      const events = []
      gallery.on('slide:change', ({ slide }) => events.push(['slide', slide]))
      gallery.on('slides:change', ({ slides }) => {
        events.push(['slides', slides, gallery.getSlides()])
        if (appendFrom === 'event' && !slides.length) gallery.addSlide(appended)
      })
      gallery.on('close', () => events.push(['close']))
      gallery.on('close:complete', () => events.push(['complete']))
      try {
        host.focus()
        await gallery.open()
        document.querySelector('.expose__slide button').focus()
        assert(gallery.removeSlide(0) === undefined, 'last removal changed its return contract')
        await new Promise(resolve => setTimeout(resolve, 0))
        assert(cleanups === 1, 'last removal did not release the outgoing renderer exactly once')
        assert(!gallery.isOpen() && !document.querySelector('.expose'), `last removal was bypassed by ${appendFrom} append`)
        assert(document.activeElement === host, 'last removal did not restore host focus')
        assert(gallery.getIndex() === -1 && gallery.getSlide() === null, 'last removal retained old selection')
        assert(!events.some(([name]) => name === 'slide'), 'last removal published an unintended selected slide')
        assert(events.filter(([name]) => name === 'close').length === 1 && events.filter(([name]) => name === 'complete').length === 1,
          'last removal must close once')
        for (const [name, published, current] of events) if (name === 'slides') {
          assert(published.length === current.length && published.every((slide, i) => slide === current[i]), 'stale collection event')
        }
        if (appendFrom === 'none') assert(gallery.getSlides().length === 0, 'last removal retained its descriptor')
        else {
          assert(gallery.getSlides().length === 1 && gallery.getSlides()[0] === appended, 'last removal discarded new content')
          assert(rendered === released, 'last removal retained an appended render before next open')
          await gallery.open()
          assert(gallery.getSlide() === appended && document.querySelector('.expose__slide button')?.textContent === 'New slide',
            'next open failed to select the appended slide')
        }
      } finally { gallery.destroy() }
    }
  }

  for (const supersede of ['replace', 'close']) {
    let gallery, closing, cleanups = 0, renders = 0, releases = 0
    const host = document.querySelector('#focus-origin')
    const appended = { src: doc => {
      renders++
      const button = doc.createElement('button')
      button.textContent = 'Appended'
      return { element: button, destroy() { releases++ } }
    } }
    const latest = { src: pixel, alt: 'Latest replacement' }
    const retired = { src: doc => ({ element: doc.createElement('button'), destroy() {
      cleanups++
      gallery.addSlide(appended)
      if (supersede === 'replace') gallery.setSlides([latest])
      else closing = gallery.close()
    } }) }
    gallery = new Expose([retired], { animation: 'none', preload: 1, loop: false })
    const changes = []
    gallery.on('slide:change', ({ slide }) => changes.push(slide))
    try {
      host.focus()
      await gallery.open()
      gallery.removeSlide(0)
      if (closing) await closing
      await new Promise(resolve => setTimeout(resolve, 0))
      assert(cleanups === 1 && renders === releases, 'nested last removal leaked a renderer')
      if (supersede === 'replace') {
        assert(gallery.isOpen() && gallery.getSlide() === latest && changes.length === 1 && changes[0] === latest,
          'last removal overrode newer replacement')
      } else {
        assert(!gallery.isOpen() && gallery.getSlide() === null && gallery.getSlides().length === 1 && gallery.getSlides()[0] === appended,
          'nested close retained the removed descriptor')
        assert(document.activeElement === host && changes.length === 0, 'nested close lost focus or published a retired slide')
        await gallery.open()
        assert(gallery.getSlide() === appended, 'nested close could not reopen appended content')
      }
    } finally { gallery.destroy() }
  }

  for (const supersede of ['replace', 'close']) {
    let gallery, closing, cleanups = 0
    const host = document.querySelector('#focus-origin')
    const latest = { src: pixel, alt: 'Latest' }
    const retired = {
      src: doc => ({
        element: doc.createElement('button'),
        destroy() {
          cleanups++
          gallery.addSlide(slides[1])
          if (supersede === 'replace') gallery.setSlides([latest])
          else closing = gallery.close()
        },
      }),
    }
    gallery = new Expose([retired], { animation: 'none', preload: 1, loop: false })
    try {
      host.focus()
      await gallery.open()
      gallery.setSlides([])
      if (closing) await closing
      await new Promise(resolve => setTimeout(resolve, 0))
      assert(cleanups === 1, 'nested operation duplicated renderer cleanup')
      if (supersede === 'replace') {
        assert(gallery.isOpen() && gallery.getSlide() === latest, 'empty replacement closed its newer replacement')
        const visible = [...document.querySelectorAll('.expose__slide')].filter(el => el.getClientRects().length > 0)
        assert(visible.length === 1 && visible[0].querySelector('img')?.alt === 'Latest', 'nested replacement published wrong content')
      } else {
        assert(!gallery.isOpen() && !document.querySelector('.expose'), 'nested close retained an overlay')
        assert(document.activeElement === host, 'nested close lost host focus')
      }
    } finally { gallery.destroy() }
  }

  const noArrowNavigation = new Expose(slides, { animation: 'none', navigation: false })
  await noArrowNavigation.open()
  assert(!document.querySelector('.expose__nav'), 'navigation:false rendered arrow controls')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert(noArrowNavigation.getIndex() === 1, 'navigation:false disabled keyboard navigation')
  await noArrowNavigation.close()
  noArrowNavigation.destroy()

  Expose.registerAnimation('hanging-test', {
    enter(_overlay, _duration, signal) {
      return new Promise(resolve => signal?.addEventListener('abort', resolve, { once: true }))
    },
    exit() {},
    transition() {},
  })
  const interruptible = new Expose([slides[0]], { animation: 'hanging-test' })
  const opening = interruptible.open()
  await new Promise(resolve => setTimeout(resolve, 10))
  await interruptible.close()
  assert(!interruptible.isOpen(), 'close was ignored during the enter animation')
  assert(await Promise.race([
    opening.then(() => 'closed'),
    new Promise(resolve => setTimeout(() => resolve('timeout'), 500)),
  ]) === 'closed', 'cancelled open promise remained pending')
  interruptible.destroy()

  const doubleClose = new Expose([slides[0]], { animation: 'fade', animationDuration: 100 })
  let closeEvents = 0
  let reentrantClose = null
  let reentrantMutationRejected = false
  doubleClose.on('close', () => {
    closeEvents++
    reentrantClose = doubleClose.close()
    try { doubleClose.addSlide(slides[1]) } catch { reentrantMutationRejected = true }
  })
  await doubleClose.open()
  const firstClose = doubleClose.close()
  const secondClose = doubleClose.close()
  assert(firstClose === secondClose, 'repeated close did not share one lifecycle operation')
  let closingMutationRejected = false
  try { doubleClose.setSlides([slides[1]]) } catch { closingMutationRejected = true }
  assert(closingMutationRejected, 'slide mutation was accepted during close')
  await Promise.all([firstClose, secondClose])
  assert(reentrantClose === firstClose, 'close listener did not receive the shared lifecycle operation')
  assert(reentrantMutationRejected, 'close listener mutated slides during teardown')
  assert(closeEvents === 1 && !doubleClose.isOpen(), 'repeated close notified plugins more than once')
  doubleClose.destroy()

  const first = new Expose([slides[0]], { animation: 'none' })
  const second = new Expose([slides[1]], { animation: 'none' })
  await first.open()
  await second.open()
  await first.close()
  assert(document.documentElement.classList.contains('expose-noscroll'), 'closing one gallery released another gallery scroll lock')
  await second.close()
  assert(!document.documentElement.classList.contains('expose-noscroll'), 'final gallery close kept the scroll lock')
  first.destroy()
  second.destroy()

  Expose.registerAnimation('broken-test', {
    enter() { throw new Error('enter') },
    exit() { throw new Error('exit') },
    transition() { throw new Error('transition') },
  })
  const resilient = new Expose(slides.slice(0, 2), { animation: 'broken-test' })
  await resilient.open()
  await resilient.next()
  assert(resilient.getIndex() === 1, 'failed custom transition locked navigation')
  await resilient.close()
  assert(!resilient.isOpen(), 'failed custom exit locked close')
  resilient.destroy()

  const noPreload = new Expose(slides, { animation: 'none', preload: 0 })
  await noPreload.open()
  assert(document.querySelectorAll('.expose__slide').length === 1, 'preload: 0 rendered neighboring slides')
  noPreload.removeSlide(0)
  assert(noPreload.getSlide() === slides[1], 'removing active slide selected incorrect data')
  assert(document.querySelectorAll('.expose__slide').length === 1, 'removing active slide left empty DOM')
  assert(document.querySelector('.expose__image')?.src.includes('image/png'), 'replacement image was not rendered')
  noPreload.destroy()

  let reentrant
  let retired = 0
  let released = 0
  const replacement = {
    src: () => ({
      element: Object.assign(document.createElement('span'), { textContent: 'Replacement slide' }),
      destroy() { released++ },
    }),
  }
  customElements.define('expose-replacing-slide', class extends HTMLElement {
    connectedCallback() { reentrant.setSlides([replacement]) }
  })
  reentrant = new Expose([{
    src: () => ({
      element: document.createElement('expose-replacing-slide'),
      destroy() { retired++ },
    }),
  }], { animation: 'none', preload: 0 })
  await reentrant.open()
  assert(reentrant.getSlide() === replacement, 'connectedCallback did not replace the slide')
  const wrappers = [...document.querySelectorAll('.expose__slide')]
  assert(wrappers.length === 1 && wrappers[0].textContent === 'Replacement slide',
    'connecting stale content left an extra slide in the overlay')
  assert(retired === 1, 'replaced content was not released exactly once')
  reentrant.destroy()
  assert(released === 1, 'the active replacement was no longer owned at teardown')

  const manySlides = Array.from({ length: 75 }, (_, i) => ({ src: pixel, alt: String(i) }))
  const bounded = new Expose(manySlides, { animation: 'none', preload: 1, loop: false })
  await bounded.open()
  for (let index = 1; index < manySlides.length; index++) {
    await bounded.goTo(index)
    assert(document.querySelectorAll('.expose__slide').length <= 3, 'visited slides were never evicted')
  }
  bounded.destroy()

  const deferred = new Expose([
    { src: { type: 'iframe', url: '/styles/expose.css', title: 'Style preview' } },
    slides[0],
  ], { animation: 'none', preload: 1 })
  await deferred.open(1)
  const iframe = document.querySelector('.expose__iframe')
  assert(iframe?.src === 'about:blank', 'preloaded iframe was navigated before activation')
  assert(iframe.title === 'Style preview', 'preloaded iframe lost its accessible title')
  await deferred.goTo(0)
  assert(iframe.src.includes('/styles/expose.css'), 'selected iframe was not activated')
  await deferred.goTo(1)
  assert(iframe.src === 'about:blank', 'outgoing iframe reloaded instead of stopping')
  deferred.destroy()

  const blinds = new Expose(slides.slice(0, 2), { animation: 'blinds', animationDuration: 200, preload: 0 })
  await blinds.open()
  const activeBefore = document.querySelector('.expose__slide')
  const moving = blinds.next()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert(activeBefore.style.opacity !== '0', 'blinds hid its own tile layer')
  await moving
  blinds.destroy()

  const originalMatchMedia = window.matchMedia
  window.matchMedia = () => ({ matches: true })
  try {
    const { createThumbnails } = await import('../../src/plugins/thumbnails.js')
    const strip = new Expose(Array.from({ length: 40 }, () => ({ src: pixel })), {
      animation: 'none', plugins: [createThumbnails()],
    })
    try {
      await strip.open(39)
      const bounds = document.querySelector('.expose__thumbnails').getBoundingClientRect()
      const active = document.querySelector('.expose__thumb--active').getBoundingClientRect()
      const center = active.left + active.width / 2
      assert(center >= bounds.left && center <= bounds.right, 'initial active thumbnail is outside the visible strip')
    } finally { strip.destroy() }

    const reducedMotion = new Expose(slides.slice(0, 2), { animation: 'blinds', animationDuration: 2_000 })
    await reducedMotion.open()
    const started = performance.now()
    await reducedMotion.next()
    assert(performance.now() - started < 500, 'reduced motion did not bypass animations')
    reducedMotion.destroy()
  } finally {
    window.matchMedia = originalMatchMedia
  }

  const sandboxed = new Expose([{
    src: { type: 'iframe', url: '/styles/expose.css', sandbox: '' },
  }], { animation: 'none', preload: 0 })
  await sandboxed.open()
  const restrictedFrame = document.querySelector('.expose__iframe')
  assert(restrictedFrame?.hasAttribute('sandbox') && restrictedFrame.getAttribute('sandbox') === '',
    'explicitly empty sandbox was ignored')
  sandboxed.destroy()

  const unsafe = new Expose([{ src: { type: 'iframe', url: 'javascript:alert(1)' } }], { animation: 'none' })
  await unsafe.open()
  assert(!document.querySelector('.expose iframe'), 'active iframe URL reached the DOM')
  unsafe.destroy()

  // Keyboard navigation must not intercept arrow keys or text typed in
  // application-owned interactive content, including contenteditable.
  const editorSlide = {
    src: () => {
      const host = document.createElement('div')
      const input = document.createElement('input')
      input.type = 'text'
      input.id = 'expose-test-input'
      const area = document.createElement('textarea')
      area.id = 'expose-test-textarea'
      const editable = document.createElement('div')
      editable.id = 'expose-test-contenteditable'
      editable.contentEditable = 'true'
      host.append(input, area, editable)
      return host
    },
  }
  const editorGallery = new Expose([editorSlide, slides[0]], { animation: 'none' })
  let fullscreenToggles = 0
  editorGallery.on('fullscreen:toggle', () => { fullscreenToggles++ })
  await editorGallery.open()
  for (const selector of ['#expose-test-input', '#expose-test-textarea', '#expose-test-contenteditable']) {
    const editor = document.querySelector(selector)
    editor.focus()
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }))
    assert(editorGallery.getIndex() === 0, `gallery navigated while editing ${selector}`)
    assert(fullscreenToggles === 0, `gallery intercepted text input in ${selector}`)
  }
  const widget = document.createElement('div')
  widget.tabIndex = 0
  const thumb = document.createElement('span')
  widget.append(thumb)
  document.querySelector('#expose-test-input').parentElement.append(widget)
  widget.focus()
  for (const role of ['slider', 'spinbutton', 'combobox', 'listbox', 'radio', 'radiogroup', 'tab', 'tablist', 'searchbox textbox']) {
    widget.setAttribute('role', role)
    const key = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
    thumb.dispatchEvent(key)
    assert(!key.defaultPrevented && editorGallery.getIndex() === 0, `gallery intercepted arrow in ${role}`)
  }

  widget.removeAttribute('role')
  widget.style.cssText = 'width: 80px; overflow-x: auto'
  thumb.style.cssText = 'display: block; width: 240px; height: 20px'
  thumb.tabIndex = 0
  thumb.focus()
  assert(widget.scrollWidth > widget.clientWidth, 'expected a horizontally scrollable slide region')
  for (const key of ['ArrowRight', 'ArrowLeft']) {
    const arrow = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    thumb.dispatchEvent(arrow)
    assert(!arrow.defaultPrevented && editorGallery.getIndex() === 0, 'gallery stole horizontal scroll from slide content')
  }
  // Swiping a nested slider or a gesture already claimed by the slide
  // must not advance the surrounding gallery.
  const swipe = (target, cancelAt, endId = 1) => {
    const fire = (type, x, id = 1) => {
      const touch = { identifier: id, clientX: x, clientY: 10 }
      const event = new Event(type, { bubbles: true, cancelable: true, composed: true })
      Object.assign(event, { touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] })
      if (type === cancelAt) event.preventDefault()
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    fire('touchstart', 100)
    const blocked = fire('touchmove', 10)
    fire('touchend', 10, endId)
    return blocked
  }
  assert(!swipe(thumb), 'gallery prevented a horizontal drag in a scroll region')
  await Promise.resolve()
  assert(editorGallery.getIndex() === 0, 'swiping scrollable content advanced the gallery')
  widget.style.cssText = ''
  thumb.style.cssText = ''
  for (const role of ['slider', 'searchbox textbox']) {
    widget.setAttribute('role', role)
    assert(!swipe(thumb), 'gallery intercepted swipe in ' + role)
    await Promise.resolve()
    assert(editorGallery.getIndex() === 0, 'swiping ' + role + ' navigated the gallery')
  }
  assert(!swipe(document.querySelector('#expose-test-input')), 'gallery prevented a touch drag in an input')
  await Promise.resolve()
  assert(editorGallery.getIndex() === 0, 'swiping an input navigated the gallery')
  for (const phase of ['touchstart', 'touchmove', 'touchend']) {
    swipe(widget.parentElement, phase)
    await Promise.resolve()
    assert(editorGallery.getIndex() === 0, 'gallery ignored a consumed ' + phase)
  }
  swipe(widget.parentElement, null, 2)
  await Promise.resolve()
  assert(editorGallery.getIndex() === 0, 'an unrelated contact completed the swipe')

  editorGallery.isOpen() && document.querySelector('.expose').focus()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true }))
  assert(editorGallery.getIndex() === 0, 'modified arrow shortcut unexpectedly navigated')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await Promise.resolve()
  assert(editorGallery.getIndex() === 1, 'ordinary arrow shortcut no longer navigates')
  editorGallery.destroy()

  const fixedFocus = new Expose([{
    src: () => {
      const root = document.createElement('div')
      const editor = document.createElement('div')
      editor.contentEditable = 'true'
      editor.id = 'focus-editor'
      editor.textContent = 'Edit'
      const fixed = document.createElement('button')
      fixed.id = 'focus-fixed'
      fixed.style.position = 'fixed'
      fixed.style.left = '20px'
      fixed.style.top = '20px'
      fixed.textContent = 'Fixed action'
      const skipped = document.createElement('button')
      skipped.tabIndex = -2
      skipped.textContent = 'Programmatic action'
      root.append(skipped, fixed, editor)
      return root
    },
  }], { animation: 'none', navigation: false })
  await fixedFocus.open()
  const fixedButton = document.querySelector('#focus-fixed')
  assert(fixedButton.offsetParent === null, 'fixed-position focus test did not cover a null offsetParent')
  assert(fixedButton.getClientRects().length > 0, 'fixed-position focus test button was not visible')
  fixedButton.focus()
  const fromFixed = new KeyboardEvent('keydown', {
    key: 'Tab', shiftKey: true, bubbles: true, cancelable: true,
  })
  fixedButton.dispatchEvent(fromFixed)
  assert(fromFixed.defaultPrevented, 'focus trap failed to wrap a visible fixed-position button')
  assert(document.activeElement === document.querySelector('.expose__toolbar-btn[aria-label="Close"]'),
    'focus trap moved outside the dialog instead of wrapping to Close')
  fixedFocus.destroy()

  await exerciseShadowFocusReturn()
  await exerciseInterruptedInitialFocus('close')
  await exerciseInterruptedInitialFocus('destroy')
  await exerciseFailedCloseReporting()
  await exerciseFailedMotionReporting('enter')
  await exerciseFailedMotionReporting('transition')
  const retiredPluginCases = await exerciseRetiredPluginCallbacks()
  const animations = await exerciseBuiltInAnimations()
  assert(activeDocumentListeners() === baselineListeners, 'Expose leaked document listeners')
  assert(!document.querySelector('.expose'), 'Expose leaked an overlay')
  assert(!document.documentElement.classList.contains('expose-noscroll'), 'Expose leaked the body scroll lock')
  return { flows: 19, emptyReplacementCases: 4, lastRemovalCases: 8, retiredPluginCases, animations, listeners: activeDocumentListeners() }
}

try {
  const summary = await run()
  document.body.dataset.status = 'pass'
  document.querySelector('#result').textContent = JSON.stringify(summary)
} catch (error) {
  document.body.dataset.status = 'fail'
  document.querySelector('#result').textContent = error.stack || error.message
  throw error
}
