import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from 'playwright'

const host = '127.0.0.1'
const port = Number(process.env.PORT ?? 4173)
const entry = '/tests/browser/lifecycle.html'
const url = `http://${host}:${port}${entry}`
const engines = { chromium, firefox, webkit }
const engineName = process.env.EXPOSE_BROWSER || 'chromium'
const engine = Object.hasOwn(engines, engineName) ? engines[engineName] : null
if (!engine) throw new RangeError(`Unsupported Expose test browser: ${engineName}`)
const executablePath = process.env.EXPOSE_BROWSER_EXECUTABLE_PATH
  || (engine === chromium ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH : undefined)

// Resolve the installed dependency even when it is hoisted outside the demo root.
// Only Playwright fixtures receive these modules. The demo server stays rooted.
const eventBus = import.meta.resolve('@shelamkoff/event-bus')
async function newFixturePage(browser, options) {
  const page = await browser.newPage(options)
  for (const file of ['index.js', 'src/EventBus.js']) {
    const target = new URL('/node_modules/@shelamkoff/event-bus/dist/' + file, url)
    const source = fileURLToPath(new URL(file, eventBus))
    await page.route(target.href, route => route.fulfill({ path: source, contentType: 'text/javascript' }))
  }
  return page
}

const server = spawn(process.execPath, ['scripts/dev-server.mjs'], {
  env: { ...process.env, HOST: host, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverOutput = ''
for (const stream of [server.stdout, server.stderr]) {
  stream.setEncoding('utf8')
  stream.on('data', chunk => { serverOutput += chunk })
}

let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error(`Demo server exited: ${serverOutput}`)
    try {
      const response = await fetch(url)
      if (response.ok) { ready = true; break }
    } catch { /* server is starting */ }
    await delay(100)
  }
  if (!ready) throw new Error(`Demo server failed to start: ${serverOutput}`)

  // A directory without index.html must return 404, not return 200 then
  // crash the server from an unhandled createReadStream error.
  const directoryResponse = await fetch(`http://${host}:${port}/src/`)
  if (directoryResponse.status !== 404) {
    throw new Error(`Directory without index.html returned ${directoryResponse.status} instead of 404`)
  }
  for (const hidden of ['/.nojekyll', '/.git/config', '/.gitignore']) {
    const response = await fetch(`http://${host}:${port}${hidden}`)
    if (response.status !== 404) {
      throw new Error(`Demo server exposed hidden file ${hidden}: HTTP ${response.status}`)
    }
  }
  const aliveResponse = await fetch(url)
  if (!aliveResponse.ok) throw new Error('Demo server crashed after directory request')

  browser = await engine.launch({
    headless: true,
    executablePath: executablePath || undefined,
  })
  console.log(`Browser: ${engineName} ${browser.version()}`)
  const page = await newFixturePage(browser)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => document.body.dataset.status !== 'running', null, { timeout: 25_000 })
  const result = await page.locator('#result').textContent()
  const status = await page.locator('body').getAttribute('data-status')
  if (status !== 'pass' || errors.length) {
    throw new Error(`Browser lifecycle failed: ${result}\n${errors.join('\n')}`)
  }
  console.log('Browser lifecycle passed:', result)

  // The checked member, not the first DOM node, is the native Tab stop
  // of a named radio group after the gallery's positive-tabindex segment.
  for (const checked of ['second', 'first', 'none']) {
    await page.evaluate(async checked => {
      const { Expose } = await import('/src/index.js')
      const src = document => {
        const form = document.createElement('form')
        form.innerHTML = '<button type="button" tabindex="1">Before choices</button>' +
          '<input type="radio" name="choice" value="first"><input type="radio" name="choice" value="second">'
        for (const input of form.querySelectorAll('input')) input.checked = input.value === checked
        return form
      }
      window.radioTabGallery = new Expose([{ src }], { animation: 'none', navigation: false })
      await window.radioTabGallery.open()
    }, checked)
    try {
      const before = page.getByRole('button', { name: 'Before choices' })
      const expected = page.locator('.expose input[value="' + (checked === 'second' ? 'second' : 'first') + '"]')
      const close = page.getByRole('button', { name: 'Close', exact: true })
      await before.focus()
      for (const [key, target] of [['Tab', expected], ['Shift+Tab', before], ['Tab', expected], ['Tab', close]]) {
        await page.keyboard.press(key)
        if (!await target.evaluate(el => el.ownerDocument.activeElement === el)) {
          throw new Error('Named radio group with ' + checked + ' selected: ' + key + ' missed ' + target)
        }
      }
    } finally { await page.evaluate(() => window.radioTabGallery.destroy()) }
  }
  console.log('Native named radio groups preserve selected, unselected, and reverse Tab navigation')

  // Failed custom enter animations must not leave the open dialog off-screen
  // or clipped, even when their logical lifecycle and slide index advance.
  await page.evaluate(async () => {
    const { Expose } = await import('/src/index.js')
    const originalError = console.error
    const reports = []
    const failure = new Error('native custom enter failed after setup')
    console.error = (_, error) => reports.push(error)
    try {
      for (const inFrame of [false, true]) {
        let frame, doc = document
        if (inFrame) {
          frame = document.createElement('iframe')
          frame.style.cssText = 'width:640px;height:420px;border:0'
          frame.srcdoc = '<!doctype html><link rel="stylesheet" href="/styles/expose.css">'
          const ready = new Promise(resolve => { frame.onload = resolve })
          document.body.append(frame)
          await ready
          doc = frame.contentDocument
        }
        const opener = doc.body.appendChild(doc.createElement('button'))
        opener.textContent = 'Enter recovery opener'
        try {
          for (const asyncFailure of [false, true]) {
            let failed = false, opens = 0, expectedStyles
            const name = `enter-recovery-native-${inFrame}-${asyncFailure}`
            Expose.registerAnimation(name, {
              enter(overlay) {
                if (failed) { overlay.style.opacity = '1'; overlay.style.transform = 'translateX(2px)'; return }
                failed = true
                overlay.style.opacity = '0'
                overlay.style.transform = 'translate3d(100vw,0,0)'
                overlay.style.clipPath = 'inset(100%)'
                overlay.style.filter = 'blur(20px)'
                overlay.style.perspective = '300px'
                overlay.style.transition = 'transform 5000ms ease'
                overlay.style.setProperty('--enter-host-marker', 'kept')
                if (asyncFailure) return Promise.reject(failure)
                throw failure
              },
              exit(overlay) { overlay.style.opacity = '0' },
              transition(current, next) { current.style.display = 'none'; next.style.display = '' },
            })
            const slide = id => ({ src: owner => {
              const button = owner.createElement('button')
              button.textContent = id
              button.dataset.enterRecovery = id
              button.style.cssText = 'width:100px;height:40px'
              return button
            } })
            const gallery = new Expose([slide('first'), slide('second')], { ownerDocument: doc, animation: name, preload: 0, loop: false })
            gallery.on('open', () => {
              const overlay = doc.querySelector('.expose')
              overlay.style.setProperty('transform-origin', '25% 75%', 'important')
              overlay.style.setProperty('perspective', '1200px', 'important')
              overlay.style.setProperty('transition', 'opacity 0ms linear', 'important')
              if (asyncFailure) {
                // Mixed-priority longhands may have no serializable shorthand.
                overlay.style.setProperty('transition-duration', '0s')
                overlay.style.setProperty('filter', 'brightness(1)', 'important')
                overlay.style.setProperty('clip-path', 'inset(0px)', 'important')
              }
              expectedStyles = ['transform', 'transform-origin', 'filter', 'clip-path', 'perspective', 'z-index',
                'transition', 'transition-property', 'transition-duration', 'transition-timing-function',
                'transition-delay', 'transition-behavior'].map(property => [property,
                overlay.style.getPropertyValue(property), overlay.style.getPropertyPriority(property)])
            })
            gallery.on('open:complete', () => opens++)
            const hit = id => {
              const button = doc.querySelector(`[data-enter-recovery="${id}"]`)
              const box = button.getBoundingClientRect()
              return box.x >= 0 && box.y >= 0 && box.right <= doc.defaultView.innerWidth
                && box.bottom <= doc.defaultView.innerHeight
                && doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button
            }
            try {
              opener.focus()
              await gallery.open()
              const overlay = doc.querySelector('.expose')
              if (!gallery.isOpen() || opens !== 1 || !hit('first') || overlay.style.opacity !== '1'
                || expectedStyles.some(([property, value, priority]) =>
                  overlay.style.getPropertyValue(property) !== value || overlay.style.getPropertyPriority(property) !== priority)
                || overlay.style.getPropertyValue('--enter-host-marker') !== 'kept') {
                throw new Error(`Failed enter did not restore actual visible content and owned styles (${inFrame}, ${asyncFailure})`)
              }
              await gallery.next()
              if (gallery.getIndex() !== 1 || !hit('second')) throw new Error('Navigation after failed enter is not visible')
              await gallery.close()
              if (doc.activeElement !== opener || doc.querySelector('.expose')) throw new Error('Failed enter did not close and restore focus')
              await gallery.open(0)
              if (opens !== 2 || !hit('first') || doc.querySelector('.expose').style.transform !== 'translateX(2px)') {
                throw new Error('Successful reopen lost its own custom animation styles')
              }
              await gallery.close()
            } finally { gallery.destroy() }
          }
          // A retired enter rejection must not restore its former overlay's
          // styles onto a new successful opening.
          let rejectOld, enterCount = 0
          const name = `enter-late-failure-${inFrame}`
          Expose.registerAnimation(name, {
            enter(overlay) {
              if (++enterCount === 1) {
                overlay.style.transform = 'translateX(100vw)'
                return new Promise((_, reject) => { rejectOld = reject })
              }
              overlay.style.transform = 'translateX(3px)'
              overlay.style.opacity = '1'
            },
            exit(overlay) { overlay.style.opacity = '0' },
            transition(current, next) { current.style.display = 'none'; next.style.display = '' },
          })
          const gallery = new Expose([{ src: owner => owner.createElement('button') }], { ownerDocument: doc, animation: name })
          try {
            opener.focus()
            const first = gallery.open()
            for (let attempt = 0; attempt < 20 && !rejectOld; attempt++) await Promise.resolve()
            if (!rejectOld) throw new Error('Pending custom enter did not start')
            await gallery.close()
            await first
            await gallery.open()
            const current = doc.querySelector('.expose')
            rejectOld(failure)
            await new Promise(resolve => doc.defaultView.setTimeout(resolve, 0))
            if (!gallery.isOpen() || doc.querySelector('.expose') !== current
              || current.style.transform !== 'translateX(3px)' || current.style.opacity !== '1') {
              throw new Error('Retired enter failure changed a new open overlay')
            }
            await gallery.close()
            if (doc.activeElement !== opener) throw new Error('Retired enter failure lost opener focus')
          } finally { gallery.destroy() }
        } finally { opener.remove(); frame?.remove() }
      }
      if (reports.length !== 4 || reports.some(error => error !== failure)) throw new Error('Enter error identity/count changed')
    } finally { console.error = originalError }
  })
  console.log('Native failed custom enter restores visibility/hit target and original owned styles, including successful reopen')

  // Only the browser's actual double-click gesture may toggle zoom. A pair
  // of distinct clicks or a click after a captured pan is not a double-click.
  const zoomClickPage = await newFixturePage(browser, { viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' })
  const zoomClickUrl = `http://${host}:${port}/__expose_zoom_doubleclick__`
  await zoomClickPage.route(zoomClickUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>` }))
  const zoomClickErrors = []
  zoomClickPage.on('pageerror', error => zoomClickErrors.push(error.message))
  let doubleClickCases = 0, nativeTouchDouble = false
  try {
    await zoomClickPage.goto(zoomClickUrl)
    await zoomClickPage.evaluate(async () => {
      const { Expose, createZoom } = await import('/src/index.js')
      const canvas = document.createElement('canvas')
      canvas.width = 800; canvas.height = 600
      const context = canvas.getContext('2d'); context.fillStyle = '#d52b39'; context.fillRect(0, 0, 800, 600)
      const source = canvas.toDataURL()
      function point() {
        const image = [...document.querySelectorAll('.expose__slide')].find(slide => slide.style.display !== 'none').querySelector('.expose__image')
        const r = image.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      }
      window.zoomClicks = { point, async setup(options = {}) {
        this.gallery?.destroy()
        const zoom = createZoom(options), gallery = new Expose([{ src: source }, { src: source }], {
          animation: 'none', closeOnBackdrop: false, plugins: [zoom],
        })
        this.gallery = gallery; this.zoom = zoom; this.trace = []; this.scales = []
        gallery.on('zoom:change', event => this.scales.push(event.scale))
        await gallery.open(); await document.querySelector('.expose__image').decode()
        const root = document.querySelector('.expose')
        for (const type of ['click', 'dblclick']) root.addEventListener(type, event => this.trace.push({
          type, detail: event.detail, trusted: event.isTrusted, x: event.clientX, y: event.clientY,
        }), true)
        for (const image of root.querySelectorAll('.expose__image')) image.style.transition = 'none'
        return point()
      }, read() {
        const slide = [...document.querySelectorAll('.expose__slide')].find(item => item.style.display !== 'none')
        return { scale: this.zoom.getScale(), trace: [...this.trace], scales: [...this.scales],
          transform: slide.querySelector('.expose__image').style.transform }
      } }
    })
    const setup = (options = {}) => zoomClickPage.evaluate(options => window.zoomClicks.setup(options), options)
    const read = () => zoomClickPage.evaluate(() => window.zoomClicks.read())
    const assertDistinct = (label, state, scale) => {
      const clicks = state.trace.filter(event => event.type === 'click')
      if (clicks.length !== 2 || clicks.some(event => !event.trusted || event.detail !== 1)
        || state.trace.some(event => event.type === 'dblclick') || state.scale !== scale) {
        throw new Error(`Independent ${label} were treated as a double-click: ${JSON.stringify(state)}`)
      }
      doubleClickCases++
    }
    const assertDouble = (state, scale, events) => {
      if (!state.trace.some(event => event.type === 'dblclick' && event.trusted) || state.scale !== scale
        || JSON.stringify(state.scales) !== JSON.stringify(events)) throw new Error('Native double-click lost zoom toggle: ' + JSON.stringify(state))
      doubleClickCases++
    }
    let point = await setup()
    await zoomClickPage.mouse.click(point.x - 170, point.y)
    await zoomClickPage.mouse.click(point.x + 170, point.y)
    assertDistinct('mouse clicks', await read(), 1)
    for (const sameRelease of [false, true]) {
      point = await setup()
      await zoomClickPage.evaluate(() => { window.zoomClicks.zoom.zoomIn(); window.zoomClicks.zoom.zoomIn() })
      const before = await read()
      await zoomClickPage.mouse.move(point.x, point.y); await zoomClickPage.mouse.down()
      await zoomClickPage.mouse.move(point.x + 125, point.y, { steps: 4 }); await zoomClickPage.mouse.up()
      const panned = await read()
      if (panned.transform === before.transform || panned.scale !== 2) throw new Error('Native pan fixture did not establish its translation')
      await zoomClickPage.mouse.click(point.x + (sameRelease ? 125 : -125), point.y)
      const after = await read()
      assertDistinct('pan and subsequent mouse click', after, 2)
      if (after.transform !== panned.transform) throw new Error('Independent click changed a completed pan')
    }
    point = await setup()
    await zoomClickPage.mouse.dblclick(point.x, point.y, { delay: 30 })
    assertDouble(await read(), 2, [2])
    await zoomClickPage.waitForTimeout(600)
    await zoomClickPage.mouse.dblclick(point.x, point.y, { delay: 30 })
    assertDouble(await read(), 1, [2, 1])
    point = await setup({ min: 1.5, max: 1.8, step: .5 })
    await zoomClickPage.evaluate(() => document.querySelector('.expose__slide').addEventListener('dblclick', event => event.preventDefault(), { once: true, capture: true }))
    await zoomClickPage.mouse.dblclick(point.x, point.y)
    assertDouble(await read(), 1.5, [])
    await zoomClickPage.waitForTimeout(600)
    await zoomClickPage.mouse.dblclick(point.x, point.y)
    assertDouble(await read(), 1.8, [1.8])
    // Navigation detaches the old image listener; reopen has a newly owned
    // listener and the configured minimum, not a leftover click sequence.
    await zoomClickPage.evaluate(async () => {
      const { gallery, zoom } = window.zoomClicks
      const retired = document.querySelector('.expose__slide')
      await gallery.goTo(1)
      retired.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2, button: 0 }))
      if (zoom.getScale() !== 1.5) throw new Error('Retired slide toggled the new image')
      await gallery.close(); await gallery.open(0)
      if (zoom.getScale() !== 1.5) throw new Error('Reopened zoom did not reset to minimum')
      await document.querySelector('.expose__image').decode()
    })
    point = await zoomClickPage.evaluate(() => window.zoomClicks.point())
    await zoomClickPage.mouse.dblclick(point.x, point.y)
    if ((await read()).scale !== 1.8) throw new Error('Reopened image lost native double-click zoom')
    doubleClickCases++
    point = await setup({ min: 2, max: 2 })
    await zoomClickPage.mouse.dblclick(point.x, point.y)
    assertDouble(await read(), 2, [])
    if (engineName === 'chromium') {
      const session = await zoomClickPage.context().newCDPSession(zoomClickPage)
      try {
        await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
        const tap = async (x, y) => {
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] })
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        }
        point = await setup()
        await tap(point.x - 170, point.y); await tap(point.x + 170, point.y)
        await zoomClickPage.waitForFunction(() => window.zoomClicks.read().trace.filter(event => event.type === 'click').length === 2)
        assertDistinct('browser-emulated touch taps', await read(), 1)
        point = await setup()
        await tap(point.x, point.y); await tap(point.x, point.y)
        await zoomClickPage.waitForFunction(() => window.zoomClicks.read().trace.filter(event => event.type === 'click').length === 2)
        // Engines own recognition of touch double-clicks. Do not invent a
        // separate tap heuristic for a browser that emits only clicks.
        const state = await read()
        nativeTouchDouble = state.trace.some(event => event.type === 'dblclick' && event.trusted)
        if (nativeTouchDouble) assertDouble(state, 2, [2])
        else if (state.scale !== 1) throw new Error('Touch clicks toggled zoom without a native double-click')
      } finally { await session.detach() }
    }
    if (zoomClickErrors.length) throw new Error(zoomClickErrors.join('\n'))
    console.log(`Native double-click zoom gesture passed (${doubleClickCases} cases, browserEmulatedTouchDouble=${nativeTouchDouble})`)
  } finally {
    try { await zoomClickPage.evaluate(() => window.zoomClicks?.gallery?.destroy()) }
    finally { await zoomClickPage.close() }
  }

  // Earlier application handlers own consumed pointer input. The real
  // captured mouse sequence must still release on a consumed pointerup.
  const panPage = await newFixturePage(browser, { viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' })
  const panUrl = `http://${host}:${port}/__expose_zoom_pan_consumed__`
  await panPage.route(panUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>` }))
  const panErrors = []
  panPage.on('pageerror', error => panErrors.push(error.message))
  let panCases = 0
  try {
    await panPage.goto(panUrl)
    await panPage.evaluate(async () => {
      const { Expose, createZoom, createTransform } = await import('/src/index.js')
      const canvas = document.createElement('canvas')
      canvas.width = 800; canvas.height = 600
      const context = canvas.getContext('2d'); context.fillStyle = '#d52b39'; context.fillRect(0, 0, 800, 600)
      const source = canvas.toDataURL()
      const active = () => [...document.querySelectorAll('.expose__slide')].find(slide => slide.style.display !== 'none')
      window.panFixture = { trace: [], consume: null, pointer: null, async setup(rotate) {
        this.gallery?.destroy()
        const zoom = createZoom({ min: 2, max: 4 }), transform = createTransform()
        this.gallery = new Expose([{ src: source }, { src: source }], {
          animation: 'none', closeOnBackdrop: false, plugins: [zoom, transform],
        })
        await this.gallery.open()
        const slide = active(), image = slide.querySelector('.expose__image')
        await image.decode()
        image.style.transition = 'none'
        slide.querySelector('.expose__slide-transform').style.transition = 'none'
        if (rotate) transform.rotateCW()
        this.consume = null; this.trace = []; this.pointer = null
        return this.read()
      }, read() {
        const slide = active(), image = slide.querySelector('.expose__image'), rect = image.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, transform: image.style.transform,
          captured: this.pointer !== null && slide.hasPointerCapture(this.pointer), trace: [...this.trace] }
      } }
      for (const type of ['pointerdown', 'pointermove', 'pointerup']) document.addEventListener(type, event => {
        if (!event.composedPath().some(node => node.classList?.contains('expose__slide'))) return
        const fixture = window.panFixture
        if (type === 'pointerdown') fixture.pointer = event.pointerId
        if (type === fixture.consume) event.preventDefault()
        fixture.trace.push({ type, trusted: event.isTrusted, prevented: event.defaultPrevented })
      }, true)
    })
    const read = () => panPage.evaluate(() => window.panFixture.read())
    const consume = type => panPage.evaluate(type => { window.panFixture.consume = type }, type)
    const near = (a, v) => Math.abs(a - v) < 1
    for (const rotate of [false, true]) for (const mode of ['down', 'move', 'normal']) {
      const initial = await panPage.evaluate(rotate => window.panFixture.setup(rotate), rotate)
      await panPage.mouse.move(initial.x, initial.y)
      if (mode === 'down') await consume('pointerdown')
      await panPage.mouse.down()
      const pressed = await read()
      if (pressed.captured !== (mode !== 'down')) throw new Error('Host-consumed press capture mismatch: ' + JSON.stringify({ rotate, mode, pressed }))
      await consume(mode === 'move' ? 'pointermove' : null)
      await panPage.mouse.move(initial.x + 30, initial.y)
      const mid = await read()
      const expectedMid = mode === 'normal' ? 30 : 0
      if (!near(mid.x - initial.x, expectedMid) || !near(mid.y, initial.y)) throw new Error('Consumed pointer changed image position: ' + JSON.stringify({ rotate, mode, initial, mid }))
      if (mode !== 'normal' && !mid.trace.some(event => event.type === (mode === 'down' ? 'pointerdown' : 'pointermove') && event.trusted && event.prevented)) {
        throw new Error('Fixture did not deliver an actual host-consumed pointer event')
      }
      await consume(null)
      await panPage.mouse.move(initial.x + 50, initial.y)
      const accepted = await read()
      if (!near(accepted.x - initial.x, mode === 'down' ? 0 : 50) || !near(accepted.y, initial.y)) {
        throw new Error('Accepted pan lost absolute gesture geometry: ' + JSON.stringify({ rotate, mode, initial, accepted }))
      }
      await consume('pointerup')
      await panPage.mouse.up()
      const released = await read()
      if (released.captured || !released.trace.some(event => event.type === 'pointerup' && event.trusted && event.prevented)) {
        throw new Error('Consumed release did not retire the pointer: ' + JSON.stringify(released))
      }
      await consume(null)
      await panPage.mouse.move(initial.x + 60, initial.y)
      const after = await read()
      if (after.transform !== accepted.transform) throw new Error('Released gesture still moves the image')
      panCases++
    }
    if (panErrors.length) throw new Error(panErrors.join('\n'))
    console.log(`Host-consumed native pan input passed (${panCases} rotated/unrotated cases)`)
  } finally {
    try { await panPage.evaluate(() => window.panFixture?.gallery?.destroy()) }
    finally { await panPage.close() }
  }

  // A sibling overlay cannot cover a lower gallery in the browser's
  // fullscreen top layer. The next open must await actual native exit
  // before it owns document focus, keyboard input or visible controls.
  if (engineName === 'chromium') {
    for (const kind of ['document', 'iframe']) {
      const fullscreenPage = await newFixturePage(browser, { viewport: { width: 800, height: 500 }, reducedMotion: 'reduce' })
      const fullscreenUrl = `http://${host}:${port}/__expose_fullscreen_stack__`
      await fullscreenPage.route(fullscreenUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
        <link rel="stylesheet" href="/styles/expose.css">
        <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
        <button id="stack-opener">Open gallery</button>` }))
      const fullscreenErrors = []
      fullscreenPage.on('pageerror', error => fullscreenErrors.push(error.message))
      try {
        await fullscreenPage.goto(fullscreenUrl)
        await fullscreenPage.evaluate(async kind => {
          const { Expose, createFullscreen } = await import('/src/index.js')
          let doc = document
          if (kind === 'iframe') {
            const frame = document.createElement('iframe')
            frame.id = 'fullscreen-scope'
            frame.allowFullscreen = true
            frame.style.cssText = 'width:720px;height:420px;display:block'
            const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
            frame.srcdoc = '<!doctype html><link rel="stylesheet" href="/styles/expose.css"><button id="stack-opener">Open gallery</button>'
            document.body.appendChild(frame)
            await loaded
            doc = frame.contentDocument
          }
          const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
          const slides = Array.from({ length: 3 }, (_, index) => ({ src: source, alt: `Synthetic image ${index + 1}` }))
          const a = new Expose(slides, { ownerDocument: doc, animation: 'none', plugins: [createFullscreen()] })
          const b = new Expose(slides, { ownerDocument: doc, animation: 'none' })
          const events = []
          a.on('fullscreen:change', event => events.push(event.active))
          const opener = doc.querySelector('#stack-opener')
          opener.focus()
          await a.open()
          const aRoot = doc.querySelector('.expose')
          aRoot.dataset.owner = 'a'
          window.fullscreenStack = { a, b, doc, aRoot, opener, events, async openB() {
            await b.open()
            const bRoot = [...doc.querySelectorAll('.expose')].find(root => root !== aRoot)
            bRoot.dataset.owner = 'b'
            const close = bRoot.querySelector('[aria-label="Close"]') ?? bRoot.querySelector('.expose__close')
            const rect = close.getBoundingClientRect()
            const hit = doc.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            if (doc.fullscreenElement || !b.isOpen() || !a.isOpen() || !bRoot.contains(doc.activeElement)
              || !bRoot.contains(hit) || b.getIndex() !== 0 || a.getIndex() !== 0) {
              throw new Error(`Stack admission did not expose and focus the actual upper gallery (${kind}): ${JSON.stringify({
                fullscreen: doc.fullscreenElement?.dataset.owner, focus: doc.activeElement?.closest('.expose')?.dataset.owner,
                hit: hit?.closest('.expose')?.dataset.owner, a: a.isOpen(), b: b.isOpen(), index: b.getIndex(), events,
              })}`)
            }
          } }
        }, kind)
        const controls = kind === 'iframe' ? fullscreenPage.frameLocator('#fullscreen-scope') : fullscreenPage
        // The actual browser Fullscreen API needs a trusted activation.
        await controls.getByRole('button', { name: 'Fullscreen', exact: true }).click()
        await fullscreenPage.waitForFunction(() => window.fullscreenStack.doc.fullscreenElement === window.fullscreenStack.aRoot
          && window.fullscreenStack.events.includes(true))
        await fullscreenPage.evaluate(() => window.fullscreenStack.openB())
        await fullscreenPage.waitForFunction(() => window.fullscreenStack.events.includes(false))
        await fullscreenPage.keyboard.press('ArrowRight')
        await fullscreenPage.waitForFunction(() => window.fullscreenStack.b.getIndex() === 1)
        if (await fullscreenPage.evaluate(() => window.fullscreenStack.a.getIndex() !== 0)) throw new Error('Lower gallery consumed upper navigation')
        await controls.locator('.expose[data-owner="b"]').getByRole('button', { name: 'Close', exact: true }).click()
        await fullscreenPage.waitForFunction(() => !window.fullscreenStack.b.isOpen()
          && window.fullscreenStack.aRoot.contains(window.fullscreenStack.doc.activeElement))
        await fullscreenPage.evaluate(() => window.fullscreenStack.a.close())
        await fullscreenPage.waitForFunction(() => window.fullscreenStack.doc.activeElement === window.fullscreenStack.opener
          && !window.fullscreenStack.doc.querySelector('.expose') && !window.fullscreenStack.doc.fullscreenElement)
        if (fullscreenErrors.length) throw new Error(fullscreenErrors.join('\n'))
      } finally {
        try { await fullscreenPage.evaluate(() => { window.fullscreenStack?.b.destroy(); window.fullscreenStack?.a.destroy() }) }
        finally { await fullscreenPage.close() }
      }
    }
    console.log('Native fullscreen exit before stacked open passed (2 owner documents)')
  }

  // Caption and configurable thumbnails must reserve the real footer space
  // rather than cover the media or one another on narrow layouts.
  const footerPage = await newFixturePage(browser, { viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' })
  const footerUrl = `http://${host}:${port}/__expose_footer_layout__`
  await footerPage.route(footerUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>` }))
  const footerErrors = []
  footerPage.on('pageerror', error => footerErrors.push(error.message))
  try {
    await footerPage.goto(footerUrl)
    await footerPage.evaluate(async () => {
      const { Expose, createThumbnails, createCaptions } = await import('/src/index.js')
      const canvas = document.createElement('canvas')
      canvas.width = 300; canvas.height = 1000
      const context = canvas.getContext('2d')
      context.fillStyle = '#d00'; context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = '#06e'; context.fillRect(0, 800, canvas.width, 200)
      const source = canvas.toDataURL()
      const longCaption = 'A longer synthetic caption illustrating responsive wrapping without external media. The caption should remain above the thumbnail strip and should not cover the image or its navigation controls.'
      const records = new Map()
      let delivered = 0
      const NativeObserver = window.ResizeObserver
      window.ResizeObserver = class extends NativeObserver {
        constructor(callback) { super((...args) => { delivered++; callback(...args) }) }
        observe(target, ...args) { records.set(this, target); return super.observe(target, ...args) }
        disconnect() { records.delete(this); super.disconnect() }
      }
      const sample = () => {
        const overlay = document.querySelector('.expose'), strip = overlay.querySelector('.expose__thumbnails')
        const img = overlay.querySelector('.expose__slide:not([style*="display: none"]) .expose__image')
        const caption = overlay.querySelector('.expose__caption'), r = overlay.getBoundingClientRect()
        const i = img.getBoundingClientRect(), t = strip.getBoundingClientRect()
        const c = caption?.getClientRects().length ? caption.getBoundingClientRect() : null
        const thumb = strip.querySelector('.expose__thumb--active').getBoundingClientRect()
        const hit = document.elementFromPoint(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2)
        return {
          imageBottom: i.bottom, imageTop: i.top, imageHeight: i.height,
          stripTop: t.top, stripHeight: t.height, captionTop: c?.top ?? null,
          captionBottom: c?.bottom ?? null, captionHeight: c?.height ?? 0,
          visible: i.top >= r.top - 1 && i.bottom <= r.bottom + 1 && i.height > 0,
          thumbHit: hit?.classList.contains('expose__thumb') ?? false,
          noOverlap: i.bottom <= Math.min(t.top, c?.top ?? t.top) + .5 && (!c || c.bottom <= t.top + .5),
        }
      }
      const slides = (kind = 'mixed') => Array.from({ length: 10 }, (_, index) => ({
        src: source, alt: `Synthetic image ${index + 1}`,
        caption: kind === 'long' ? longCaption : kind === 'short' ? 'Synthetic caption'
          : kind === 'mixed' ? (index === 0 ? 'Synthetic caption' : index === 1 ? longCaption : '') : '',
      }))
      window.footerFixture = { sample, slides, records, deliveries: () => delivered, create(height, kind) {
        return new Expose(slides(kind), { animation: 'none', preload: 0,
          plugins: [createThumbnails({ width: 60, height }), ...(kind === 'none' ? [] : [createCaptions()])] })
      } }
    })
    const failures = []
    let footerCases = 0
    for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 768, height: 500 }, { width: 1280, height: 720 }]) {
      await footerPage.setViewportSize(viewport)
      for (const height of [45, 90, 120]) for (const kind of ['none', 'short', 'long']) {
        const result = await footerPage.evaluate(async ({ height, kind }) => {
          const { create, sample, records } = window.footerFixture
          const gallery = create(height, kind)
          try {
            await gallery.open(4)
            await document.querySelector('.expose__image').decode()
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            return sample()
          } finally { gallery.destroy() }
        }, { height, kind })
        if (!result.noOverlap || !result.visible || !result.thumbHit) failures.push({ viewport, height, kind, result })
        footerCases++
      }
    }
    if (failures.length) throw new Error(`Footer overlaps in ${failures.length}/${footerCases} cases: ${JSON.stringify(failures[0])}`)
    // The same gallery must follow current text, layout changes, and later
    // CSS changes, without keeping measurements or observers from its old overlay.
    await footerPage.evaluate(async () => {
      const f = window.footerFixture; f.gallery = f.create(120, 'mixed'); await f.gallery.open()
      f.oldOverlay = document.querySelector('.expose')
      await document.querySelector('.expose__image').decode()
    })
    await footerPage.waitForFunction(() => window.footerFixture.sample().noOverlap)
    await footerPage.evaluate(() => window.footerFixture.gallery.goTo(1))
    await footerPage.setViewportSize({ width: 320, height: 568 })
    await footerPage.waitForFunction(() => window.footerFixture.sample().noOverlap)
    const beforeResize = await footerPage.evaluate(() => window.footerFixture.sample())
    await footerPage.evaluate(() => { document.querySelector('.expose__caption').style.fontSize = '18px' })
    await footerPage.waitForFunction(oldHeight => {
      const result = window.footerFixture.sample(); return result.captionHeight > oldHeight && result.noOverlap
    }, beforeResize.captionHeight)
    const beforeThumbHeight = await footerPage.evaluate(() => window.footerFixture.sample())
    // Height-only changes reuse the existing strip observer even when the
    // horizontal viewport is unchanged.
    await footerPage.evaluate(() => {
      for (const thumb of document.querySelectorAll('.expose__thumb')) thumb.style.height = '150px'
    })
    await footerPage.waitForFunction(oldHeight => {
      const result = window.footerFixture.sample(); return result.stripHeight > oldHeight && result.noOverlap
    }, beforeThumbHeight.stripHeight)
    const idleDeliveries = await footerPage.evaluate(async () => {
      const f = window.footerFixture, frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      await frame(); await frame(); await frame()
      const before = f.deliveries()
      for (let n = 0; n < 6; n++) await frame()
      return f.deliveries() - before
    })
    if (idleDeliveries) throw new Error(`Footer layout did not settle: ${idleDeliveries} idle resize deliveries`)
    const long = await footerPage.evaluate(() => window.footerFixture.sample())
    await footerPage.evaluate(() => window.footerFixture.gallery.goTo(2))
    await footerPage.waitForFunction(oldHeight => {
      const result = window.footerFixture.sample(); return result.captionHeight === 0 && result.imageHeight > oldHeight && result.noOverlap
    }, long.imageHeight)
    const retired = await footerPage.evaluate(async () => {
      const f = window.footerFixture; await f.gallery.close()
      const closed = { observers: f.records.size, styles: f.oldOverlay.style.cssText }
      await f.gallery.open(1); await document.querySelector('.expose__image').decode(); return closed
    })
    if (retired.observers || /--expose-(caption|thumbnail)-space/.test(retired.styles)) throw new Error(`Footer measurements survived close: ${JSON.stringify(retired)}`)
    await footerPage.waitForFunction(() => window.footerFixture.sample().noOverlap)
    const remaining = await footerPage.evaluate(() => { const f = window.footerFixture; f.gallery.destroy(); return f.records.size })
    if (remaining || footerErrors.length) throw new Error(`Footer ownership failed: observers=${remaining} ${footerErrors.join('; ')}`)
    console.log(`Responsive footer passed: ${footerCases} native geometry cases plus resize, current caption and cleanup`)
  } finally { await footerPage.close() }

  // Transform state belongs to the committed collection, not the listener's
  // position in the public event sequence. Commands from those callbacks
  // must operate on the new collection and survive subsequent publication.
  const transformPage = await newFixturePage(browser, { viewport: { width: 800, height: 600 }, reducedMotion: 'reduce' })
  const transformUrl = `http://${host}:${port}/__expose_transform_collection__`
  await transformPage.route(transformUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>` }))
  const transformErrors = []
  transformPage.on('pageerror', error => transformErrors.push(error.message))
  try {
    await transformPage.goto(transformUrl)
    const result = await transformPage.evaluate(async () => {
      const { Expose, createTransform } = await import('/src/index.js')
      const make = color => {
        const canvas = document.createElement('canvas')
        canvas.width = 90; canvas.height = 60
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = color; ctx.fillRect(0, 0, 90, 60)
        ctx.fillStyle = '#ffcc00'; ctx.fillRect(0, 0, 20, 20)
        return { src: canvas.toDataURL() }
      }
      const identity = [1, 0, 0, 1], quarterTurn = [0, 1, -1, 0]
      const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
      const failures = []
      let cases = 0
      for (const placement of ['before', 'after']) {
        for (const [mutation, event] of [
          ['replace', 'slide:change'], ['same-descriptors', 'slide:change'],
          ['remove', 'slide:change'], ['append', 'slides:change'],
          ['replace', 'slides:change'], ['remove', 'slides:change'],
        ]) {
          const label = `${placement}/${mutation}/${event}`
          const transform = createTransform()
          const initial = [make('#a00'), make('#06a'), make('#080')]
          const replacement = [make('#321'), make('#456'), make('#789')]
          const gallery = new Expose(initial, { animation: 'none', preload: 1 })
          let context, armed = false
          const observations = [], rotations = []
          const matrix = () => {
            const element = context.getSlideElement()?.transformEl
            const value = getComputedStyle(element).transform
            const m = new DOMMatrix(value === 'none' ? undefined : value)
            return [m.a, m.b, m.c, m.d].map(Math.round)
          }
          const callback = () => {
            if (!armed) return
            observations.push(matrix())
            transform.rotateCW()
            observations.push(matrix())
          }
          if (placement === 'before') gallery.on(event, callback)
          gallery.use(transform)
          if (placement === 'after') gallery.on(event, callback)
          gallery.use({ name: 'observe-matrix', install(ctx) { context = ctx } })
          gallery.on('rotate', ({ rotation }) => rotations.push(rotation))
          try {
            await gallery.open(1)
            transform.rotateCW(); transform.flipH()
            if (!equal(matrix(), [0, -1, -1, 0])) failures.push([label, 'old transform', matrix()])
            rotations.length = 0
            armed = true
            if (mutation === 'replace') gallery.setSlides(replacement)
            if (mutation === 'same-descriptors') gallery.setSlides(gallery.getSlides())
            if (mutation === 'remove') gallery.removeSlide(0)
            if (mutation === 'append') gallery.addSlide(replacement[0])
            armed = false
            const final = matrix(), selected = gallery.getIndex()
            await gallery.goTo(selected === 0 ? 1 : 0)
            const other = matrix()
            await gallery.goTo(selected)
            const revisited = matrix()
            if (!equal(observations, [identity, quarterTurn]) || !equal(rotations, [90])
              || !equal(final, quarterTurn) || !equal(other, identity) || !equal(revisited, quarterTurn)) {
              failures.push([label, { observations, rotations, final, other, revisited }])
            }
            await gallery.close()
            await gallery.open(selected)
            if (!equal(matrix(), identity)) failures.push([label, 'close/reopen', matrix()])
            cases++
          } finally { gallery.destroy() }
        }
      }
      return { cases, failures, remaining: document.querySelectorAll('.expose').length }
    })
    if (result.cases !== 12 || result.failures.length || result.remaining || transformErrors.length) {
      throw new Error(`Transform collection ownership failed: ${JSON.stringify(result)}; ${transformErrors.join('; ')}`)
    }
    console.log('Transform collection commands retained current native geometry in 12 cases')
  } finally { await transformPage.close() }

  // Responsive changes must not leave a previously panned image wholly
  // outside its slide, even when the viewport becomes much smaller.
  const resizePage = await newFixturePage(browser, { viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' })
  const resizeUrl = `http://${host}:${port}/__expose_zoom_resize__`
  await resizePage.route(resizeUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
    <button id="origin">Open</button>` }))
  const resizeErrors = []
  resizePage.on('pageerror', error => resizeErrors.push(error.message))
  try {
    await resizePage.goto(resizeUrl)
    await resizePage.evaluate(() => {
      const Observer = window.ResizeObserver
      window.resizeObserverRecords = []
      window.ResizeObserver = class extends Observer {
        constructor(callback) { super(callback); this.record = { observed: [], disconnected: false }; window.resizeObserverRecords.push(this.record) }
        observe(target, options) { this.record.observed.push(target.className); super.observe(target, options) }
        disconnect() { this.record.disconnected = true; super.disconnect() }
      }
    })
    const directions = [
      { name: 'right', start: [100, 500], end: [1480, 500], axis: 0, sign: 1 },
      { name: 'left', start: [1480, 500], end: [100, 500], axis: 0, sign: -1 },
      { name: 'bottom', start: [800, 100], end: [800, 900], axis: 1, sign: 1 },
      { name: 'top', start: [800, 900], end: [800, 100], axis: 1, sign: -1 },
      { name: 'rotated and flipped', start: [100, 500], end: [1480, 500], rotated: true },
      { name: 'centered' },
    ]
    const readZoom = () => resizePage.evaluate(() => {
      const image = document.querySelector('.expose__image')
      const slide = document.querySelector('.expose__slide')
      const a = image.getBoundingClientRect(), r = slide.getBoundingClientRect()
      const transform = new DOMMatrix(getComputedStyle(image).transform)
      return { scale: window.resizeZoom.getScale(), index: window.resizeGallery.getIndex(),
        translation: [transform.e, transform.f], base: [image.offsetWidth, image.offsetHeight],
        viewport: [r.width, r.height], events: window.resizeEvents,
        overlap: [Math.max(0, Math.min(a.right, r.right) - Math.max(a.left, r.left)),
          Math.max(0, Math.min(a.bottom, r.bottom) - Math.max(a.top, r.top))],
        centerImage: document.elementFromPoint(innerWidth / 2, innerHeight / 2) === image }
    })
    for (const scenario of directions) {
      await resizePage.setViewportSize({ width: 1600, height: 1000 })
      await resizePage.evaluate(async scenario => {
        const { Expose, createZoom, createTransform } = await import('/src/index.js')
        const canvas = document.createElement('canvas')
        canvas.width = 1600; canvas.height = 1000
        const context = canvas.getContext('2d'); context.fillStyle = '#d52b39'
        context.fillRect(0, 0, canvas.width, canvas.height)
        const zoom = createZoom({ min: 1, max: 4, step: 1 })
        const transform = createTransform()
        const gallery = new Expose([{ src: canvas.toDataURL() }], {
          animation: 'none', plugins: [zoom, transform],
        })
        window.resizeZoom = zoom; window.resizeGallery = gallery; window.resizeEvents = 0
        gallery.on('zoom:change', () => window.resizeEvents++)
        document.querySelector('#origin').focus()
        await gallery.open(); await document.querySelector('.expose__image').decode()
        zoom.zoomIn(); zoom.zoomIn(); zoom.zoomIn()
        if (scenario.rotated) { transform.rotateCW(); transform.flipH() }
      }, scenario)
      if (scenario.start) {
        for (let drag = 0; drag < 3; drag++) {
          await resizePage.mouse.move(...scenario.start); await resizePage.mouse.down()
          await resizePage.mouse.move(...scenario.end, { steps: 4 }); await resizePage.mouse.up()
          // Consecutive pans must remain pans without an artificial click timeout.
        }
      }
      const before = await readZoom()
      if (!before.centerImage || before.scale !== 4 || (scenario.start && Math.max(...before.translation.map(Math.abs)) < 500)) {
        throw new Error(`Zoom resize fixture did not establish the old pan: ${JSON.stringify({ scenario, before })}`)
      }
      await resizePage.setViewportSize({ width: 320, height: 240 })
      await resizePage.waitForFunction(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.classList.contains('expose__image'), null, { timeout: 3000 })
      const shrunk = await readZoom()
      if (shrunk.scale !== before.scale || shrunk.index !== before.index || shrunk.events !== before.events ||
          !shrunk.centerImage || shrunk.overlap.some(value => value <= 0)) {
        throw new Error(`Responsive zoom lost its selected image: ${JSON.stringify({ scenario, before, shrunk })}`)
      }
      if (scenario.axis !== undefined) {
        const bound = Math.max(0, (shrunk.base[scenario.axis] * shrunk.scale - shrunk.viewport[scenario.axis]) / 2)
        if (Math.abs(shrunk.translation[scenario.axis] - scenario.sign * bound) > 1 ||
            Math.abs(shrunk.translation[1 - scenario.axis]) > 1) {
          throw new Error(`Responsive zoom did not clamp the existing pan: ${JSON.stringify({ scenario, shrunk, bound })}`)
        }
      } else if (!scenario.start && shrunk.translation.some(value => value !== 0)) {
        throw new Error(`Centered zoom moved during resize: ${JSON.stringify(shrunk)}`)
      }
      await resizePage.setViewportSize({ width: 1600, height: 1000 })
      // A grow that keeps the previous pan within the new bounds must not reset it.
      await resizePage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const grown = await readZoom()
      if (grown.scale !== shrunk.scale || grown.events !== shrunk.events || !grown.centerImage ||
          grown.translation.some((value, i) => Math.abs(value - shrunk.translation[i]) > 1)) {
        throw new Error(`In-bounds zoom pan moved on growth: ${JSON.stringify({ scenario, shrunk, grown })}`)
      }
      if (scenario.name === 'right') {
        // A responsive image-only geometry change must also update the pan,
        // even though the outer slide viewport has not changed.
        await resizePage.locator('.expose__image').evaluate(image => { image.style.maxWidth = '500px' })
        await resizePage.waitForFunction(() => {
          const image = document.querySelector('.expose__image')
          const matrix = new DOMMatrix(getComputedStyle(image).transform)
          return image.offsetWidth === 500 && Math.abs(matrix.e - 200) < 1
        })
        const targetOnly = await readZoom()
        if (targetOnly.viewport[0] !== grown.viewport[0] || targetOnly.scale !== grown.scale ||
            targetOnly.events !== grown.events || !targetOnly.centerImage) throw new Error(`Image-only resize lost pan: ${JSON.stringify(targetOnly)}`)
      }
      await resizePage.evaluate(async () => { await window.resizeGallery.close(); window.resizeGallery.destroy() })
      const records = await resizePage.evaluate(() => window.resizeObserverRecords)
      if (records.length !== directions.indexOf(scenario) + 1 || records.some(record => !record.disconnected ||
          !record.observed.includes('expose__slide') || !record.observed.includes('expose__image'))) {
        throw new Error(`Responsive zoom observer leaked or missed its owned geometry: ${JSON.stringify(records)}`)
      }
    }
    if (resizeErrors.length) throw new Error(resizeErrors.join('\n'))
    console.log('Responsive zoom pan stayed visible after shrinking and growing in six native cases')
  } finally { await resizePage.close() }

  // Rotating a panned, magnified rectangle changes the valid local pan
  // bounds even though neither its layout size nor the viewport resizes.
  const rotationPage = await newFixturePage(browser, { viewport: { width: 800, height: 500 } })
  const rotationUrl = `http://${host}:${port}/__expose_zoom_rotation__`
  await rotationPage.route(rotationUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>` }))
  const rotationErrors = []
  rotationPage.on('pageerror', error => rotationErrors.push(error.message))
  let rotationCases = 0
  try {
    await rotationPage.goto(rotationUrl)
    const settle = () => rotationPage.evaluate(async () => {
      const image = document.querySelector('.expose__image')
      const wrapper = image.closest('.expose__slide-transform')
      void getComputedStyle(wrapper).transform
      await Promise.all(wrapper.getAnimations().map(animation => animation.finished.catch(() => {})))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      await Promise.all(image.getAnimations().map(animation => animation.finished.catch(() => {})))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    const read = () => rotationPage.evaluate(() => {
      const image = document.querySelector('.expose__image')
      const slide = image.closest('.expose__slide'), b = image.getBoundingClientRect(), r = slide.getBoundingClientRect()
      const matrix = new DOMMatrix(getComputedStyle(image).transform)
      return { x: matrix.e, y: matrix.f, scale: rotationFixture.zoom.getScale(), index: rotationFixture.gallery.getIndex(),
        events: rotationFixture.events,
        gaps: [Math.max(0, b.left - r.left), Math.max(0, r.right - b.right),
          Math.max(0, b.top - r.top), Math.max(0, r.bottom - b.bottom)],
        width: image.offsetWidth, height: image.offsetHeight }
    })
    const cases = [
      { action: 'rotate-cw', pan: 180, expected: 80 },
      { action: 'rotate-ccw', pan: 180, expected: 80 },
      { action: 'rotate-cw', pan: 40, expected: 40 },
      { action: 'rotate-cw', pan: 0, expected: 0 },
      { action: 'flip-h', pan: 180, expected: 180 },
      { action: 'flip-v', pan: 180, expected: 180 },
      { action: 'rotate-cw', pan: 180, expected: 80, held: true },
    ]
    for (const entry of ['/src/index.js', '/dist/src/index.js']) {
      for (const motion of ['reduce', 'no-preference']) {
        await rotationPage.emulateMedia({ reducedMotion: motion })
        for (const transformFirst of [true, false]) for (const scenario of cases) {
          await rotationPage.evaluate(async ({ entry, transformFirst }) => {
            const { Expose, createZoom, createTransform } = await import(entry)
            const canvas = document.createElement('canvas')
            canvas.width = 1000; canvas.height = 500
            const context = canvas.getContext('2d')
            context.fillStyle = '#d52b39'; context.fillRect(0, 0, 1000, 500)
            const zoom = createZoom({ min: 1, max: 4, step: 1 }), transform = createTransform()
            const gallery = new Expose([{ src: canvas.toDataURL(), alt: 'Synthetic rectangle' }], {
              animation: 'none', plugins: transformFirst ? [transform, zoom] : [zoom, transform],
            })
            window.rotationFixture = { gallery, zoom, transform, events: 0 }
            gallery.on('zoom:change', () => rotationFixture.events++)
            await gallery.open(); await document.querySelector('.expose__image').decode()
            zoom.zoomIn(); zoom.zoomIn()
          }, { entry, transformFirst })
          await settle()
          try {
            if (scenario.pan) {
              await rotationPage.mouse.move(400, 200); await rotationPage.mouse.down()
              await rotationPage.mouse.move(400, 200 + scenario.pan, { steps: 4 })
              if (!scenario.held) await rotationPage.mouse.up()
              await settle()
            }
            const before = await read()
            if (before.width !== 640 || before.height !== 320 || Math.abs(before.x) > 1 ||
                Math.abs(before.y - scenario.pan) > 1 || before.gaps.some(gap => gap > 1) ||
                before.scale !== 3 || before.events !== 2) {
              throw new Error(`Rotation pan fixture incorrect: ${JSON.stringify({ scenario, before })}`)
            }
            if (scenario.held) await rotationPage.evaluate(() => rotationFixture.transform.rotateCW())
            else await rotationPage.locator(`[data-name="${scenario.action}"]`).click()
            await settle()
            const after = await read()
            if (after.scale !== before.scale || after.events !== before.events || after.index !== before.index ||
                Math.abs(after.x) > 1 || Math.abs(after.y - scenario.expected) > 1 || after.gaps.some(gap => gap > 1)) {
              throw new Error(`Rotation left invalid pan: ${JSON.stringify({ entry, motion, transformFirst, scenario, before, after })}`)
            }
            if (scenario.held) {
              await rotationPage.mouse.move(420, 380)
              await settle()
              const moved = await read()
              if (Math.abs(moved.x) > 1 || Math.abs(moved.y - 60) > 1 || moved.events !== before.events) {
                throw new Error(`Held pan was not rebased after rotation: ${JSON.stringify({ entry, motion, transformFirst, moved })}`)
              }
              await rotationPage.mouse.up()
            }
            const reopened = await rotationPage.evaluate(async () => {
              const { gallery, zoom } = rotationFixture
              const retired = document.querySelector('.expose__slide')
              await gallery.close(); await gallery.open()
              await document.querySelector('.expose__image').decode()
              const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.expose__image')).transform)
              return { retired: !retired.isConnected, scale: zoom.getScale(), identity: matrix.isIdentity }
            })
            if (!reopened.retired || reopened.scale !== 1 || !reopened.identity) {
              throw new Error(`Rotation zoom lifecycle failed: ${JSON.stringify(reopened)}`)
            }
            rotationCases++
          } finally {
            if (scenario.held) await rotationPage.mouse.up()
            await rotationPage.evaluate(() => rotationFixture.gallery.destroy())
          }
        }
      }
    }
    if (rotationErrors.length || rotationCases !== 56) throw new Error(`Rotation cases failed: ${rotationCases}; ${rotationErrors.join('; ')}`)
    console.log('Rotated zoom clamps only invalid pan and rebases native held gestures in 56 source/dist cases')
  } finally { await rotationPage.close() }

  // The actual selected media is activated once, even when a synchronous
  // slide:load handler replaces the collection during the original open().
  // The committed replacement's slide:change handler may pause its video.
  // Synthetic 6s silent VP8 fixture, generated with:
  // ffmpeg -f lavfi -i color=c=navy:s=160x90:r=10:d=6 -an -c:v libvpx -threads 1 silent-clip.webm
  const mediaActivationPage = await newFixturePage(browser, { viewport: { width: 1000, height: 750 } })
  const mediaActivationUrl = `http://${host}:${port}/__expose_media_activation__`
  const mediaFrameUrl = `http://${host}:${port}/__expose_media_frame__`
  const mediaActivationDocument = `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="/styles/expose.css">
    <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
    <button id="outside">Open</button>`
  await mediaActivationPage.route(mediaActivationUrl, route => route.fulfill({ contentType: 'text/html', body: mediaActivationDocument }))
  await mediaActivationPage.route(mediaFrameUrl, route => route.fulfill({ contentType: 'text/html', body: '<button>Local frame content</button>' }))
  const mediaActivationErrors = []
  mediaActivationPage.on('pageerror', error => mediaActivationErrors.push(error.message))
  try {
    let mediaActivationCases = 0
    for (const realm of ['document', 'iframe']) {
      await mediaActivationPage.goto(mediaActivationUrl)
      let frame = mediaActivationPage.mainFrame()
      if (realm === 'iframe') {
        await mediaActivationPage.evaluate(src => {
          const iframe = document.createElement('iframe')
          iframe.id = 'media-activation-scope'
          iframe.src = src
          iframe.style.cssText = 'width:850px;height:650px'
          document.body.append(iframe)
        }, mediaActivationUrl)
        const owner = await mediaActivationPage.locator('#media-activation-scope').elementHandle()
        frame = await owner.contentFrame()
        await frame.waitForURL(mediaActivationUrl)
        await frame.waitForLoadState()
      }
      const result = await frame.evaluate(async frameUrl => {
        const { Expose } = await import('/src/index.js')
        const response = await fetch('/tests/browser/silent-clip.webm')
        if (!response.ok) throw new Error('Missing local silent media fixture')
        const url = URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: 'video/webm' }))
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 40
        const context = canvas.getContext('2d')
        context.fillStyle = '#d52b39'
        context.fillRect(0, 0, 40, 40)
        const img = { src: canvas.toDataURL(), caption: 'Image' }
        const media = { src: { type: 'video', url, autoplay: true, muted: true, loop: true }, caption: 'Video' }
        const embed = { src: { type: 'iframe', url: frameUrl, title: 'Local frame' } }
        const originalPlay = HTMLMediaElement.prototype.play
        const receipts = []
        HTMLMediaElement.prototype.play = function (...args) {
          receipts.push(this)
          return Reflect.apply(originalPlay, this, args)
        }
        const inspectVideo = () => [...document.querySelectorAll('.expose__slide')]
          .find(slide => slide.style.display !== 'none')?.querySelector('video')
        const wait = async (predicate, label) => {
          const deadline = performance.now() + 4000
          do {
            if (predicate()) return
            await new Promise(resolve => setTimeout(resolve, 20))
          } while (performance.now() < deadline)
          throw new Error('Local media not ready: ' + label)
        }
        const cases = []
        try {
          for (const trigger of ['selected-load', 'preloaded-load', 'retained-removal', 'after-open', 'normal']) {
            receipts.length = 0
            const initial = trigger === 'retained-removal' ? [media, img, embed]
              : trigger === 'normal' ? [media, embed] : [img, img]
            const gallery = new Expose(initial, { animation: 'none', preload: 1, loop: false })
            let replaced = false
            let pausedVideo
            let atChange
            gallery.on('slide:load', ({ index }) => {
              if (replaced || !['selected-load', 'preloaded-load', 'retained-removal'].includes(trigger)
                || index !== (trigger === 'preloaded-load' ? 1 : 0)) return
              replaced = true
              if (trigger === 'retained-removal') gallery.removeSlide(1)
              else gallery.setSlides([media, embed])
            })
            gallery.on('slide:change', () => {
              const video = inspectVideo()
              if (trigger === 'normal' || pausedVideo || !video) return
              pausedVideo = video
              atChange = receipts.length
              video.pause()
            })
            try {
              await gallery.open()
              if (trigger === 'after-open') gallery.setSlides([media, embed])
              const video = inspectVideo()
              if (!video) throw new Error('Replacement did not publish an active video')
              await wait(() => video.readyState >= 2 && video.duration > 0, trigger)
              if (trigger !== 'normal') {
                if (atChange !== 1 || pausedVideo !== video || receipts.length !== 1 || !video.paused) {
                  throw new Error('Retired opening work resumed a manually paused video: ' +
                    JSON.stringify({ trigger, atChange, calls: receipts.length, paused: video.paused }))
                }
              } else {
                await wait(() => !video.paused && video.currentTime > 0, 'normal autoplay')
                if (receipts.length !== 1) throw new Error('Initial autoplay did not activate exactly once')
              }
              const iframe = document.querySelector('.expose iframe')
              if (!iframe || iframe.src !== 'about:blank') throw new Error('Preloaded iframe loaded before selection')
              await gallery.goTo(1)
              if (!video.paused || iframe.getAttribute('src') !== frameUrl || iframe.dataset.exposeActive !== 'true') {
                throw new Error('Leaving video did not pause it or activate the iframe')
              }
              await gallery.goTo(0)
              await wait(() => !video.paused && video.currentTime > 0, 'revisit autoplay')
              if (inspectVideo() !== video || receipts.length !== 2 || iframe.src !== 'about:blank'
                || iframe.dataset.exposeActive !== 'false') throw new Error('Retained media did not reactivate exactly once on revisit')
              await gallery.close()
              if (video.isConnected || !video.paused || video.hasAttribute('src') || iframe.isConnected
                || document.querySelector('.expose')) throw new Error('Close did not retire media resources')
              await gallery.open(0)
              const reopened = inspectVideo()
              await wait(() => reopened && !reopened.paused && reopened.currentTime > 0, 'reopen autoplay')
              if (reopened === video || receipts.length !== 3) throw new Error('Reopened media was not a new activation')
              gallery.destroy()
              if (reopened.isConnected || !reopened.paused || reopened.hasAttribute('src') || document.querySelector('.expose')) {
                throw new Error('Destroy did not retire reopened media')
              }
              cases.push(trigger)
            } finally { gallery.destroy() }
          }
        } finally {
          HTMLMediaElement.prototype.play = originalPlay
          URL.revokeObjectURL(url)
        }
        return cases
      }, mediaFrameUrl)
      if (result.length !== 5) throw new Error('Missing native media activation scenarios')
      mediaActivationCases += result.length
    }
    if (mediaActivationErrors.length) throw new Error(mediaActivationErrors.join('\n'))
    console.log(`Current media activation preserved manual pause, revisit and owned teardown in ${mediaActivationCases} native cases`)
  } finally { await mediaActivationPage.close() }

  const backdropFrameUrl = `http://${host}:${port}/__expose_backdrop_frame__`
  await page.route(backdropFrameUrl, route => route.fulfill({ contentType: 'text/html',
    body: '<button>Frame action</button>' }))
  // Use native pointer input, including actual pointer capture retargeting
  // from the zoom plugin, rather than dispatching clicks at idealized nodes.
  const backdropSource = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600; canvas.height = 1000
    const paint = canvas.getContext('2d')
    paint.fillStyle = '#d52b39'; paint.fillRect(0, 0, canvas.width, canvas.height)
    const large = canvas.toDataURL()
    canvas.width = 100; canvas.height = 80
    paint.fillStyle = '#d52b39'; paint.fillRect(0, 0, 100, 80)
    const small = canvas.toDataURL()
    // Video-only synthetic fixture; no external resource or audio track.
    let blob = new Blob([], { type: 'video/webm' })
    if (canvas.captureStream && typeof MediaRecorder === 'function') {
      const stream = canvas.captureStream(15)
      try {
        const type = ['video/webm', 'video/mp4'].find(value => MediaRecorder.isTypeSupported(value))
        if (type) {
          const chunks = [], recorder = new MediaRecorder(stream, { mimeType: type })
          recorder.ondataavailable = event => chunks.push(event.data)
          const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = reject })
          recorder.start()
          await new Promise(resolve => setTimeout(resolve, 150))
          paint.fillStyle = '#2845ba'; paint.fillRect(0, 0, 100, 80)
          await new Promise(resolve => setTimeout(resolve, 100))
          recorder.stop()
          await stopped
          blob = new Blob(chunks, { type })
        }
      } finally { stream.getTracks().forEach(track => track.stop()) }
    }
    return { small, large, video: URL.createObjectURL(blob) }
  })
  // Direct plugin commands must agree with the rendered download action.
  // Use only local synthetic media, and intercept the action before any
  // download or new-tab navigation can occur.
  const downloadCases = await page.evaluate(async ({ source, frameUrl }) => {
    const { Expose, createDownload } = await import('/src/index.js')
    const frame = { type: 'iframe', url: frameUrl, title: 'Local fixture' }
    const custom = document => document.createElement('article')
    const cases = [
      { name: 'iframe', slide: { src: frame }, target: null },
      { name: 'iframe false', slide: { src: frame, download: false }, target: null },
      { name: 'image', slide: { src: source.small }, target: source.small },
      { name: 'image false', slide: { src: source.small, download: false }, target: source.small },
      { name: 'video', slide: { src: { type: 'video', url: source.video } }, target: source.video },
      { name: 'custom without URL', slide: { src: custom }, target: null },
      { name: 'iframe explicit true', slide: { src: frame, download: true }, target: frameUrl },
      { name: 'iframe explicit URL', slide: { src: frame, download: source.small }, target: source.small },
      { name: 'custom explicit URL', slide: { src: custom, download: source.small }, target: source.small },
    ]
    const previousFetch = window.fetch, previousClick = HTMLAnchorElement.prototype.click, previousOpen = window.open
    const fetched = [], clicked = [], opened = [], rows = []
    window.fetch = async url => {
      fetched.push(url)
      return new Response(new Blob(['local fixture'], { type: 'image/png' }))
    }
    HTMLAnchorElement.prototype.click = function () { clicked.push(this.download) }
    window.open = url => { opened.push(url); return null }
    try {
      for (const item of cases) {
        const plugin = createDownload()
        const gallery = new Expose([item.slide], { animation: 'none', plugins: [plugin] })
        try {
          await gallery.open()
          const button = document.querySelector('.expose [data-name="download"]')
          const visible = Boolean(button && getComputedStyle(button).display !== 'none')
          fetched.length = clicked.length = opened.length = 0
          await plugin.download()
          rows.push({ name: item.name, visible, expected: item.target !== null,
            correctTarget: item.target === null ? fetched.length === 0 : fetched.length === 1 && fetched[0] === item.target,
            requests: fetched.length, clicks: clicked.length, opened: opened.length })
        } finally { gallery.destroy() }
      }
      return rows
    } finally { window.fetch = previousFetch; HTMLAnchorElement.prototype.click = previousClick; window.open = previousOpen }
  }, { source: backdropSource, frameUrl: backdropFrameUrl })
  for (const row of downloadCases) {
    if (row.visible !== row.expected || !row.correctTarget || row.clicks !== Number(row.expected) || row.opened !== 0) {
      throw new Error(`Download command does not match media availability: ${JSON.stringify(row)}`)
    }
  }
  console.log(`Download media availability passed: ${downloadCases.length} cases`)

  let backdropCases = 0
  try {
    const scenarios = [
      ...['image', 'video', 'iframe', 'custom'].flatMap(kind => [
        { kind, action: 'padding', closes: true }, { kind, action: 'letterbox', closes: true },
        { kind, action: 'content', closes: false },
      ]),
      { kind: 'image', action: 'letterbox', disabled: true, closes: false },
      { kind: 'image', action: 'direct', closes: true },
      { kind: 'image', action: 'direct', disabled: true, closes: false },
      { kind: 'image', action: 'drag-from-content', closes: false },
      { kind: 'image', action: 'drag-backdrop', closes: false },
      { kind: 'image', action: 'consumed-click', closes: false },
      { kind: 'image', action: 'consumed-press', closes: false },
      { kind: 'zoom', action: 'letterbox', closes: true },
      { kind: 'zoom', action: 'content', closes: false },
      { kind: 'zoom', action: 'doubleclick', closes: false },
      { kind: 'zoom', action: 'pan', closes: false },
    ]
    for (const scenario of scenarios) {
      await page.evaluate(async ({ scenario, source, frameUrl }) => {
        const { Expose, createZoom } = await import('/src/index.js')
        document.querySelector('#focus-origin').focus()
        const zoom = scenario.kind === 'zoom' ? createZoom({ step: 1 }) : null
        const src = scenario.kind === 'video' ? { type: 'video', url: source.video, poster: source.small, muted: true }
          : scenario.kind === 'iframe' ? { type: 'iframe', url: frameUrl }
          : scenario.kind === 'custom' ? doc => {
            const button = doc.createElement('button')
            // A custom descendant with a wrapper-like class is still content.
            button.className = 'expose__slide-content'
            button.style.cssText = 'width:180px;height:120px'
            button.textContent = 'Custom action'
            button.addEventListener('click', () => { button.textContent = 'Custom activated' })
            return button
          } : scenario.action === 'pan' ? source.large : source.small
        const gallery = new Expose([{ src, alt: 'Backdrop fixture' }], { animation: 'none',
          closeOnBackdrop: !scenario.disabled, plugins: zoom ? [zoom] : [] })
        window.backdropGallery = gallery
        window.backdropZoom = zoom
        await gallery.open()
        const root = document.querySelector('.expose')
        const image = root.querySelector('img')
        if (image) await image.decode()
        const video = root.querySelector('video')
        if (video) video.style.cssText = 'width:100px;height:80px'
        if (scenario.action === 'pan') {
          zoom.zoomIn()
          if (image) image.style.transition = 'none'
          window.backdropPanBefore = image.style.transform
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        }
        if (scenario.action === 'consumed-click') {
          root.querySelector('.expose__slide-content').addEventListener('click', event => event.preventDefault(), { once: true })
        }
        if (scenario.action === 'consumed-press') {
          root.querySelector('.expose__slide-content').addEventListener('pointerdown', event => event.preventDefault(), { once: true })
        }
      }, { scenario, source: backdropSource, frameUrl: backdropFrameUrl })
      try {
        const points = await page.evaluate(() => {
          const root = document.querySelector('.expose')
          const slide = root.querySelector('.expose__slide')
          const transform = slide.querySelector('.expose__slide-transform')
          const content = transform.firstElementChild
          const media = content.firstElementChild
          const r = media.getBoundingClientRect()
          const middle = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
          const padding = { x: 5, y: Math.round(innerHeight / 4) }
          let letterbox
          for (let y = 80; y < innerHeight - 80 && !letterbox; y += 14) for (let x = 120; x < innerWidth - 120; x += 14) {
            const target = document.elementFromPoint(x, y)
            if ((target === content || target === transform) && !(x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) {
              letterbox = { x, y }; break
            }
          }
          return { middle, padding, letterbox, paddingHit: document.elementFromPoint(padding.x, padding.y) === slide }
        })
        const isBlank = ['letterbox', 'drag-backdrop', 'consumed-click', 'consumed-press'].includes(scenario.action)
        if (scenario.action === 'direct') await page.evaluate(() => document.querySelector('.expose').click())
        else if (scenario.action === 'content' && scenario.kind === 'iframe') {
          await page.frameLocator('.expose iframe').getByRole('button', { name: 'Frame action' }).click()
        } else {
          const point = scenario.action === 'padding' ? points.padding : isBlank ? points.letterbox : points.middle
          if (!point || (scenario.action === 'padding' && !points.paddingHit)) throw new Error('Fixture did not hit intended backdrop')
          if (['pan', 'drag-from-content', 'drag-backdrop'].includes(scenario.action)) {
            await page.mouse.move(point.x, point.y)
            await page.mouse.down()
            await page.mouse.move(point.x + 110, point.y + 10, { steps: 5 })
            await page.mouse.up()
          } else if (scenario.action === 'doubleclick') await page.mouse.dblclick(point.x, point.y)
          else await page.mouse.click(point.x, point.y)
        }
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)))
        const receipt = await page.evaluate(() => ({ open: window.backdropGallery.isOpen(),
          hostFocus: document.activeElement === document.querySelector('#focus-origin'),
          customClicked: document.querySelector('.expose__slide button')?.textContent === 'Custom activated',
          scale: window.backdropZoom?.getScale(), panChanged: window.backdropPanBefore !== document.querySelector('.expose__image')?.style.transform }))
        if (receipt.open === scenario.closes || (scenario.closes && !receipt.hostFocus)) {
          throw new Error(`Backdrop ${JSON.stringify(scenario)}: ${JSON.stringify(receipt)}`)
        }
        if (scenario.kind === 'custom' && scenario.action === 'content' && !receipt.customClicked) throw new Error('Custom backdrop action was swallowed')
        if (scenario.action === 'doubleclick' && receipt.scale !== 2) throw new Error('Backdrop intercepted image double-click zoom')
        if (scenario.action === 'pan' && !receipt.panChanged) throw new Error('Backdrop suppressed image pan')
        backdropCases++
      } finally { await page.evaluate(() => window.backdropGallery?.destroy()) }
    }
  } finally { await page.evaluate(url => URL.revokeObjectURL(url), backdropSource.video) }
  console.log(`Backdrop dismissal and pointer ownership passed (${backdropCases} native cases)`)
  if (engineName === 'chromium') {
    // Chromium's native touch input path (not a physical touch device) also
    // exercises the core swipe and two-pointer zoom ownership boundaries.
    const touchPage = await newFixturePage(browser, { hasTouch: true })
    const touchErrors = []
    touchPage.on('pageerror', error => touchErrors.push(error.message))
    await touchPage.route(url, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <link rel="stylesheet" href="/styles/expose.css">
      <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
      <button id="focus-origin">Open gallery</button>` }))
    await touchPage.goto(url)
    const session = await touchPage.context().newCDPSession(touchPage)
    const touch = (type, points) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })),
    })
    const { width, height } = touchPage.viewportSize()
    const cx = width / 2, cy = height / 2
    try {
      await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      await touchPage.evaluate(async source => {
        const { Expose } = await import('/src/index.js')
        document.querySelector('#focus-origin').focus()
        window.touchBackdropGallery = new Expose([{ src: source }, { src: source }], { animation: 'none', loop: false })
        await window.touchBackdropGallery.open()
      }, backdropSource.small)
      await touch('touchStart', [[cx + 60, 120, 1]])
      await touch('touchMove', [[cx + 10, 120, 1]])
      await touch('touchMove', [[cx - 140, 120, 1]])
      await touch('touchEnd', [])
      await touchPage.waitForFunction(() => window.touchBackdropGallery.isOpen() && window.touchBackdropGallery.getIndex() === 1)
      await touch('touchStart', [[cx - 140, 120, 1]])
      await touch('touchEnd', [])
      await touchPage.waitForFunction(() => !window.touchBackdropGallery.isOpen() && document.activeElement === document.querySelector('#focus-origin'))
      await touchPage.evaluate(async source => {
        const { Expose, createZoom } = await import('/src/index.js')
        window.touchBackdropGallery.destroy()
        const opener = document.querySelector('#focus-origin')
        opener.focus()
        if (document.activeElement !== opener) throw new Error('Second touch gallery opener was not focused')
        window.touchBackdropZoom = createZoom()
        window.touchBackdropGallery = new Expose([{ src: source }], { animation: 'none', plugins: [window.touchBackdropZoom] })
        await window.touchBackdropGallery.open()
        const root = document.querySelector('.expose')
        const trace = { active: new Set(), captured: new Set(), touchEnded: false, events: [] }
        window.touchBackdropTrace = trace
        for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'touchstart', 'touchend', 'touchcancel', 'click']) {
          root.addEventListener(type, event => {
            if (type === 'pointerdown') trace.active.add(event.pointerId)
            if (type === 'pointerup' || type === 'pointercancel') trace.active.delete(event.pointerId)
            if (type === 'gotpointercapture') trace.captured.add(event.pointerId)
            if (type === 'lostpointercapture') trace.captured.delete(event.pointerId)
            if (type === 'touchstart' || type === 'touchend' || type === 'touchcancel') trace.touchEnded = event.touches.length === 0
            trace.events.push({ type, id: event.pointerId, primary: event.isPrimary,
              target: event.target.className, tag: event.target.tagName, detail: event.detail,
              trusted: event.isTrusted, touches: event.touches?.length, time: event.timeStamp })
          }, { capture: true })
        }
      }, backdropSource.small)
      await touch('touchStart', [[cx - 20, cy, 1], [cx + 20, cy, 2]])
      await touch('touchMove', [[cx - 40, cy, 1], [cx + 40, cy, 2]])
      await touch('touchMove', [[cx - 50, cy, 1], [cx + 50, cy, 2]])
      await touch('touchEnd', [])
      // The scale can change before either captured contact is released.
      // Establish that the pinch actually ended before a distinct tap.
      const touchDiagnostic = () => touchPage.evaluate(() => {
        const trace = window.touchBackdropTrace
        return { closed: !window.touchBackdropGallery.isOpen(), scale: window.touchBackdropZoom.getScale(),
          openerFocused: document.activeElement === document.querySelector('#focus-origin'),
          activeElement: { id: document.activeElement?.id, className: document.activeElement?.className, tag: document.activeElement?.tagName },
          touchEnded: trace.touchEnded, activePointers: [...trace.active], capturedPointers: [...trace.captured], events: trace.events }
      })
      try {
        await touchPage.waitForFunction(() => window.touchBackdropGallery.isOpen() && window.touchBackdropZoom.getScale() > 1
          && window.touchBackdropTrace.touchEnded && window.touchBackdropTrace.active.size === 0
          && window.touchBackdropTrace.captured.size === 0)
        await touchPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      } catch (error) {
        throw new Error(`Pinch did not settle: ${JSON.stringify(await touchDiagnostic())}`, { cause: error })
      }
      // Chromium can suppress the click following an immediate post-pinch
      // touch even after all contacts end. Exercise a separate deliberate
      // tap rather than demanding dismissal without a native click.
      await touchPage.waitForTimeout(600)
      const clicksBeforeTap = await touchPage.evaluate(() => {
        if (!window.touchBackdropGallery.isOpen() || window.touchBackdropZoom.getScale() <= 1) {
          throw new Error('The completed pinch unexpectedly dismissed or reset the gallery')
        }
        return window.touchBackdropTrace.events.filter(event => event.type === 'click' && event.trusted).length
      })
      await touch('touchStart', [[cx - 140, 120, 3]])
      await touch('touchEnd', [])
      try {
        await touchPage.waitForFunction(previousClicks =>
          window.touchBackdropTrace.events.filter(event => event.type === 'click' && event.trusted).length > previousClicks
          && !window.touchBackdropGallery.isOpen() && document.activeElement === document.querySelector('#focus-origin'), clicksBeforeTap)
      } catch (error) {
        throw new Error(`Distinct post-pinch backdrop tap did not emit a native click, close and restore focus: ${JSON.stringify(await touchDiagnostic())}`, { cause: error })
      }
      console.log('Separate post-pinch backdrop tap emitted a trusted click and restored focus')
      if (touchErrors.length) throw new Error(touchErrors.join('\n'))
      console.log('Native touch swipe, pinch and separate backdrop taps passed (4 cases)')
    } finally {
      try { await touchPage.evaluate(() => window.touchBackdropGallery?.destroy()) }
      finally { await session.detach(); await touchPage.close() }
    }
  }

  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await page.evaluate(async () => {
      const { Expose, createAutoplay } = await import('/src/index.js')
      const autoplay = createAutoplay({ interval: 60000 })
      const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
      const gallery = new Expose([{ src: pixel }, { src: pixel }],
        { animation: 'none', toolbar: ['counter'], plugins: [autoplay] })
      try {
        await gallery.open()
        autoplay.start()
        await gallery.goTo(1)
        const num = document.querySelector('.expose__counter-num')
        const bar = document.querySelector('.expose__autoplay-bar')
        if (num.textContent !== '2' || getComputedStyle(num).transitionDuration !== '0s'
          || getComputedStyle(num).transform !== 'none') throw new Error('Reduced-motion counter still rolls')
        if (getComputedStyle(bar).animationName !== 'none' || bar.getBoundingClientRect().width <= 0) {
          throw new Error('Reduced-motion autoplay indicator is not static and visible')
        }
        autoplay.stop()
        if (getComputedStyle(bar).display !== 'none') throw new Error('Stopped autoplay leaves its indicator visible')
      } finally { gallery.destroy() }
    })
    console.log('Reduced-motion counter and static autoplay indicator passed')
  } finally { await page.emulateMedia({ reducedMotion: 'no-preference' }) }

  // Preference restoration must resume the current visual countdown, not
  // start it again while the authoritative autoplay timer keeps running.
  for (const kind of ['document', 'iframe']) for (const initiallyReduced of [false, true]) {
    const motionPage = await newFixturePage(browser, { viewport: { width: 800, height: 500 }, reducedMotion: initiallyReduced ? 'reduce' : 'no-preference' })
    const motionUrl = `http://${host}:${port}/__expose_autoplay_motion__`
    await motionPage.route(motionUrl, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <link rel="stylesheet" href="/styles/expose.css">
      <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>` }))
    const motionErrors = []
    motionPage.on('pageerror', error => motionErrors.push(error.message))
    const interval = 2400
    try {
      await motionPage.goto(motionUrl)
      await motionPage.evaluate(async ({ kind, initiallyReduced, interval }) => {
        const { Expose, createAutoplay } = await import('/src/index.js')
        let doc = document
        if (kind === 'iframe') {
          const frame = document.createElement('iframe')
          frame.style.cssText = 'width:720px;height:420px;display:block'
          const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
          frame.srcdoc = '<!doctype html><link rel="stylesheet" href="/styles/expose.css">'
          document.body.appendChild(frame)
          await loaded
          doc = frame.contentDocument
        }
        const view = doc.defaultView
        // Keep a real owner-realm timer check, independent of how long the
        // driver takes to read the result. A busy scheduler may finish late.
        const nativeAutoplay = createAutoplay({ interval: 80 })
        const localSlide = { src: d => d.createElement('span') }
        const nativeGallery = new Expose([localSlide, localSlide],
          { ownerDocument: doc, animation: 'none', loop: false, plugins: [nativeAutoplay] })
        let watchdog
        try {
          await nativeGallery.open()
          const stopped = new Promise((resolve, reject) => {
            nativeGallery.once('autoplay:stop', resolve)
            watchdog = view.setTimeout(() => reject(new Error('Native autoplay did not finish')), 15000)
          })
          const started = view.performance.now()
          nativeAutoplay.start()
          await stopped
          if (nativeGallery.getIndex() !== 1 || nativeAutoplay.isActive() || view.performance.now() - started < 78) {
            throw new Error('Native autoplay stopped early or on the wrong slide')
          }
        } finally { view.clearTimeout(watchdog); nativeGallery.destroy() }
        const nativeMatchMedia = view.matchMedia
        // Drive only the autoplay clock. Native media-query events and CSS
        // rendering remain real; a delayed test driver cannot skip a phase.
        const nativeTimeout = view.setTimeout, nativeClear = view.clearTimeout
        const originalNow = Object.getOwnPropertyDescriptor(view.performance, 'now')
        let now = 0, nextId = -1
        const scheduled = [], pending = new Map()
        Object.defineProperty(view.performance, 'now', { configurable: true, value: () => now })
        const listeners = new Set(), captured = []
        view.setTimeout = function(callback, delay, ...args) {
          if (delay !== interval) return nativeTimeout.call(this, callback, delay, ...args)
          const id = nextId--
          scheduled.push(now)
          pending.set(id, { due: now + delay, fire: () => callback(...args) })
          return id
        }
        view.clearTimeout = function(id) {
          if (!pending.delete(id)) nativeClear.call(this, id)
        }
        async function advance(elapsed) {
          now += elapsed
          for (const [id, timer] of [...pending]) if (timer.due <= now && pending.delete(id)) await timer.fire()
        }
        view.matchMedia = function(query) {
          const media = nativeMatchMedia.call(this, query)
          if (query === '(prefers-reduced-motion: reduce)') {
            const add = media.addEventListener.bind(media), remove = media.removeEventListener.bind(media)
            media.addEventListener = (name, callback, ...args) => {
              if (name === 'change') { listeners.add(callback); captured.push(callback) }
              return add(name, callback, ...args)
            }
            media.removeEventListener = (name, callback, ...args) => {
              if (name === 'change') listeners.delete(callback)
              return remove(name, callback, ...args)
            }
          }
          return media
        }
        const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
        const autoplay = createAutoplay({ interval })
        const gallery = new Expose([{ src: pixel }, { src: pixel }], { ownerDocument: doc, animation: 'none', loop: false })
        // One arm starts before the later-installed plugin creates its bar.
        if (initiallyReduced) gallery.on('open', () => autoplay.start())
        gallery.use(autoplay)
        const read = () => {
          const bar = doc.querySelector('.expose__autoplay-bar'), overlay = doc.querySelector('.expose')
          const elapsed = view.performance.now() - scheduled.at(-1)
          return { elapsed, count: scheduled.length, active: autoplay.isActive(), index: gallery.getIndex(),
            width: bar ? bar.getBoundingClientRect().width / overlay.getBoundingClientRect().width : 0,
            animation: bar ? view.getComputedStyle(bar).animationName : null,
            display: bar ? view.getComputedStyle(bar).display : null, delay: bar?.style.animationDelay, listeners: listeners.size }
        }
        // Sample real keyframes at a known local animation time, without
        // overriding the delay that the plugin sets on motion restoration.
        function sampleAt(localTime) {
          const bar = doc.querySelector('.expose__autoplay-bar')
          const animation = bar?.getAnimations().find(item => item.animationName === 'expose-autoplay-progress')
          if (animation) { animation.pause(); animation.currentTime = localTime }
          return read()
        }
        window.autoplayMotion = { read, advance, sampleAt, captured, gallery, autoplay, async open() {
          await gallery.open(0)
          if (!initiallyReduced) autoplay.start()
        }, cleanup() {
          gallery.destroy()
          view.matchMedia = nativeMatchMedia
          view.setTimeout = nativeTimeout
          view.clearTimeout = nativeClear
          if (originalNow) Object.defineProperty(view.performance, 'now', originalNow)
          else delete view.performance.now
        } }
        await window.autoplayMotion.open()
      }, { kind, initiallyReduced, interval })
      const sample = () => motionPage.evaluate(() => window.autoplayMotion.read())
      const advance = ms => motionPage.evaluate(ms => window.autoplayMotion.advance(ms), ms)
      const sampleAt = time => motionPage.evaluate(time => window.autoplayMotion.sampleAt(time), time)
      await advance(interval / 4)
      const before = await sampleAt(interval / 4)
      if (!before.active || before.index !== 0 || before.count !== 1) throw new Error('Autoplay initial countdown changed: ' + JSON.stringify(before))
      if (initiallyReduced) {
        if (before.animation !== 'none' || before.width < .98) throw new Error('Initial static autoplay indicator is not full: ' + JSON.stringify(before))
      } else {
        if (Math.abs(before.width - before.elapsed / interval) > .15) throw new Error('Normal progress does not follow elapsed interval: ' + JSON.stringify(before))
        await motionPage.emulateMedia({ reducedMotion: 'reduce' })
        await motionPage.waitForFunction(() => window.autoplayMotion.read().animation === 'none' && window.autoplayMotion.read().width > .98)
      }
      await advance(interval / 4)
      await motionPage.emulateMedia({ reducedMotion: 'no-preference' })
      await motionPage.waitForFunction(() => window.autoplayMotion.read().animation === 'expose-autoplay-progress')
      await motionPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const restored = await sampleAt(0)
      const details = JSON.stringify({ kind, initiallyReduced, restored })
      if (!restored.active || restored.index !== 0 || restored.count !== 1 || Math.abs(restored.width - restored.elapsed / interval) > .12) {
        throw new Error('Motion restoration must reveal the elapsed countdown: ' + details)
      }
      if (restored.listeners !== 1) throw new Error('Autoplay progress motion listener must belong to its open bar: ' + details)
      // A second motion change still belongs to the same timer.
      await advance(interval / 4)
      await motionPage.emulateMedia({ reducedMotion: 'reduce' })
      await motionPage.waitForFunction(() => window.autoplayMotion.read().animation === 'none' && window.autoplayMotion.read().width > .98)
      await motionPage.emulateMedia({ reducedMotion: 'no-preference' })
      await motionPage.waitForFunction(() => window.autoplayMotion.read().animation === 'expose-autoplay-progress')
      await motionPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const repeated = await sampleAt(0)
      if (!repeated.active || repeated.index !== 0 || repeated.count !== 1 || Math.abs(repeated.width - repeated.elapsed / interval) > .12) {
        throw new Error('Repeated motion restoration reset the countdown: ' + JSON.stringify(repeated))
      }
      await advance(interval / 4 - 1)
      if ((await sample()).index !== 0) throw new Error('Finite autoplay advanced before its deadline')
      await advance(1)
      const ended = await sample()
      if (ended.index !== 1 || ended.active || ended.count !== 1 || ended.elapsed !== interval || ended.display !== 'none') {
        throw new Error('Finite autoplay did not finish on the original timer: ' + JSON.stringify(ended))
      }
      await motionPage.evaluate(() => window.autoplayMotion.gallery.close())
      if ((await sample()).listeners !== 0) throw new Error('Closing retained the bar motion listener')
      await motionPage.evaluate(() => window.autoplayMotion.open())
      await advance(120)
      const retained = await motionPage.evaluate(() => {
        const { read, captured } = window.autoplayMotion
        const before = read()
        captured[0]?.()
        return { before, after: read() }
      })
      if (retained.before.count !== 2 || retained.before.listeners !== 1 || retained.before.delay !== retained.after.delay) {
        throw new Error('Retired motion callback changed a reopened countdown: ' + JSON.stringify(retained))
      }
      await motionPage.evaluate(() => window.autoplayMotion.autoplay.stop())
      await motionPage.emulateMedia({ reducedMotion: 'reduce' })
      await motionPage.emulateMedia({ reducedMotion: 'no-preference' })
      const stopped = await sample()
      if (stopped.active || stopped.display !== 'none' || stopped.count !== 2) throw new Error('Motion change restarted a stopped autoplay: ' + JSON.stringify(stopped))
      await motionPage.evaluate(() => window.autoplayMotion.gallery.destroy())
      if ((await sample()).listeners !== 0) throw new Error('Destroy retained the bar motion listener')
      if (motionErrors.length) throw new Error(motionErrors.join('\n'))
    } finally {
      try { await motionPage.evaluate(() => window.autoplayMotion?.cleanup()) }
      finally { await motionPage.close() }
    }
  }
  console.log('Autoplay elapsed progress survives native motion changes (4 document/start modes)')

  const frameUrl = `http://${host}:${port}/__expose_focus__`
  await page.route(frameUrl, route => route.fulfill({
    contentType: 'text/html', body: '<input aria-label="Slide input">',
  }))
  for (const kind of ['shadow', 'iframe', 'mixed']) {
    await page.evaluate(async ({ kind, frameUrl }) => {
      const { Expose } = await import('/src/index.js')
      document.querySelector('#focus-origin').focus()
      const src = kind === 'iframe' ? { type: 'iframe', url: frameUrl } : doc => {
        const host = doc.createElement('article')
        const input = doc.createElement('input')
        input.setAttribute('aria-label', 'Slide input')
        host.attachShadow({ mode: 'open' }).appendChild(input)
        if (kind === 'mixed') {
          const wrapper = doc.createElement('section')
          const extra = doc.createElement('button')
          extra.textContent = 'Slide action'
          wrapper.append(host, extra)
          return wrapper
        }
        return host
      }
      window.focusGallery = new Expose([{ src }], { animation: 'none' })
      await window.focusGallery.open()
    }, { kind, frameUrl })
    try {
      const container = kind === 'iframe' ? page.frameLocator('.expose iframe') : page
      const input = container.getByRole('textbox', { name: 'Slide input' })
      await input.waitFor()
      const controls = [input]
      if (kind === 'mixed') controls.push(page.getByRole('button', { name: 'Slide action' }))
      controls.push(page.getByRole('button', { name: 'Close', exact: true }))
      for (const [key, order] of [['Tab', [...controls, input]], ['Shift+Tab', controls.toReversed()]]) {
        for (const target of order) {
          await page.keyboard.press(key)
          if (!await target.evaluate(el => el.matches(':focus'))) throw new Error(`${kind}: ${key} skipped ${target}`)
        }
      }
    } finally { await page.evaluate(() => window.focusGallery.destroy()) }
    if (!await page.locator('#focus-origin').evaluate(el => el.matches(':focus'))) {
      throw new Error(`${kind}: opening control did not regain focus`)
    }
  }
  console.log('Keyboard focus wraps through Shadow DOM and iframe slides')

  // Positive tabindex is a separate native navigation order, not DOM order.
  // Exercise actual browser Tab defaults, including mixed custom content and
  // a focusable host outside the modal that must never enter its cycle.
  for (const { order, nested } of [
    { order: [0, 0, 0], nested: '' },
    { order: [2, 0, 1], nested: '' },
    { order: [0, 2, 1], nested: '' },
    { order: [2, 2, 0], nested: '' },
    { order: [1, 2, 0], nested: 'shadow' },
    { order: [2, 0, 1], nested: 'iframe' },
  ]) {
    await page.evaluate(async ({ order, nested, frameUrl }) => {
      const { Expose } = await import('/src/index.js')
      const hostControl = document.createElement('button')
      hostControl.id = 'positive-tab-host'
      hostControl.tabIndex = 1
      hostControl.textContent = 'Outside the gallery'
      document.body.append(hostControl)
      document.querySelector('#focus-origin').focus()
      const src = doc => {
        const wrapper = doc.createElement('section')
        if (nested === 'shadow') {
          const host = doc.createElement('article')
          const input = doc.createElement('input')
          input.setAttribute('aria-label', 'Nested input')
          host.attachShadow({ mode: 'open' }).appendChild(input)
          wrapper.appendChild(host)
        } else if (nested === 'iframe') {
          const frame = doc.createElement('iframe')
          frame.src = frameUrl
          frame.title = 'Nested frame'
          wrapper.appendChild(frame)
        }
        order.forEach((tabIndex, index) => {
          const button = doc.createElement('button')
          button.tabIndex = tabIndex
          button.textContent = `Custom ${index}`
          wrapper.appendChild(button)
        })
        return wrapper
      }
      window.positiveTabGallery = new Expose([{ src }], { animation: 'none', navigation: false })
      await window.positiveTabGallery.open()
    }, { order, nested, frameUrl })
    try {
      const indexes = order.map((_, index) => index)
      const positive = indexes.filter(index => order[index] > 0).sort((a, b) => order[a] - order[b])
      const zero = indexes.filter(index => order[index] === 0)
      const controls = positive.map(index => page.getByRole('button', { name: `Custom ${index}`, exact: true }))
      if (nested === 'shadow') controls.push(page.getByRole('textbox', { name: 'Nested input' }))
      if (nested === 'iframe') {
        const input = page.frameLocator('.expose iframe').getByRole('textbox', { name: 'Slide input' })
        await input.waitFor()
        controls.push(input)
      }
      controls.push(...zero.map(index => page.getByRole('button', { name: `Custom ${index}`, exact: true })))
      controls.push(page.getByRole('button', { name: 'Close', exact: true }))
      for (const [key, sequence] of [['Tab', [...controls, ...controls, controls[0]]], ['Shift+Tab', controls.toReversed()]]) {
        for (const target of sequence) {
          await page.keyboard.press(key)
          if (!await target.evaluate(el => el.matches(':focus'))) {
            throw new Error(`tabindex ${order.join(',')} nested=${nested}: ${key} skipped ${target}; active=${await page.evaluate(() => document.activeElement?.textContent)}`)
          }
        }
      }
    } finally {
      await page.evaluate(() => { window.positiveTabGallery.destroy(); document.querySelector('#positive-tab-host')?.remove() })
    }
    if (!await page.locator('#focus-origin').evaluate(el => el.matches(':focus'))) {
      throw new Error('Custom tabindex gallery did not restore host focus')
    }
  }
  console.log('Custom positive tabindex order stays inside the gallery')

  // The browser orders assigned light-DOM controls in their slot's local
  // focus navigation scope, not the document-wide positive tabindex segment.
  // Compare the gallery's cycle with an actual unenhanced native component.
  for (const kind of ['ordinary', 'positive', 'nested', 'wrapper-and-outer']) {
    const baseline = await page.evaluate(async kind => {
      const { Expose } = await import('/src/index.js')
      const button = (id, index) => {
        const element = document.createElement('button')
        element.id = 'slot-tab-' + id
        element.textContent = id
        if (index !== undefined) element.tabIndex = index
        return element
      }
      const make = () => {
        const section = document.createElement('section')
        const host = document.createElement('div')
        const shadow = host.attachShadow({ mode: 'open' })
        const slot = document.createElement('slot')
        slot.name = 'items'
        shadow.append(button('s1'), slot, button('s2'))
        const light = button('l0')
        light.slot = 'items'
        const positive = button('l2', kind === 'ordinary' ? 0 : 2)
        positive.slot = 'items'
        host.append(light, positive)
        if (kind === 'nested') {
          const nested = document.createElement('div')
          const nestedShadow = nested.attachShadow({ mode: 'open' })
          const nestedSlot = document.createElement('slot')
          nestedSlot.name = 'more'
          nestedShadow.append(button('n1'), nestedSlot, button('n2'))
          const nestedPositive = button('n3', 1)
          nestedPositive.slot = 'more'
          nested.append(nestedPositive)
          nested.slot = 'items'
          host.append(nested)
        }
        if (kind === 'wrapper-and-outer') {
          const wrapper = document.createElement('div')
          wrapper.slot = 'items'
          wrapper.append(button('wrapped', 1))
          host.append(wrapper)
          section.append(button('out2', 2))
        }
        section.append(button('before'), host, button('after'))
        if (kind === 'wrapper-and-outer') section.append(button('out1', 1))
        return section
      }
      const origin = button('origin'), end = button('end'), content = make()
      document.body.append(origin, content, end)
      window.slotTabCase = { origin, content, end, make, Expose }
      origin.focus()
      return true
    }, kind)
    if (!baseline) throw new Error('Native slot fixture unavailable')
    const focused = () => page.evaluate(() => {
      let active = document.activeElement
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
      return active?.id?.replace(/^slot-tab-/, '') || active?.getAttribute('aria-label')
    })
    const ordinary = []
    try {
      for (let i = 0; i < 16; i++) {
        await page.keyboard.press('Tab')
        const target = await focused()
        if (target === 'end') break
        ordinary.push(target)
      }
      if (ordinary[0] !== 'before' || ordinary.at(-1) !== 'after') {
        throw new Error('Native slot control did not expose deterministic local order: ' + JSON.stringify({ kind, ordinary }))
      }
      for (const target of ordinary.slice().reverse()) {
        await page.keyboard.press('Shift+Tab')
        if (await focused() !== target) throw new Error('Native slot reverse sequence changed: ' + kind)
      }
      await page.evaluate(async () => {
        const s = window.slotTabCase
        s.content.remove()
        s.origin.focus()
        s.gallery = new s.Expose([{ src: () => s.make() }], { animation: 'none', navigation: false })
        await s.gallery.open()
      })
      const expected = [...(kind === 'wrapper-and-outer' ? ['out1', 'out2'] : []), ...ordinary, 'Close']
      for (const target of [...expected, ...expected]) {
        await page.keyboard.press('Tab')
        if (await focused() !== target) {
          throw new Error('Slotted tabindex ' + kind + ' forward skipped ' + target + '; got ' + await focused() + '; native=' + ordinary.join(','))
        }
      }
      // The forward loop ends at Close; walk the same cycle backwards.
      for (const target of [...expected.slice(0, -1).reverse(), 'Close', ...expected.slice(0, -1).reverse(), 'Close']) {
        await page.keyboard.press('Shift+Tab')
        if (await focused() !== target) throw new Error('Slotted tabindex ' + kind + ' reverse skipped ' + target + '; got ' + await focused())
      }
    } finally {
      const returned = await page.evaluate(() => {
        const s = window.slotTabCase
        s.gallery?.destroy()
        const restored = !s.gallery || document.activeElement === s.origin
        s.origin.remove(); s.content.remove(); s.end.remove()
        return restored
      })
      if (!returned) throw new Error('Slotted tabindex gallery did not restore opener focus')
    }
  }
  console.log('Native slotted shadow focus scopes preserve local positive and outer positive Tab order')

  // Native details have a principal summary tab stop, and closed details
  // can retain measurable boxes for descendants that cannot receive focus.
  // Check real keyboard navigation, not synthetic keydown or DOM geometry.
  for (const { kind, order } of [
    { kind: 'open', order: ['summary', 'body', 'ordinary'] },
    { kind: 'closed', order: ['summary', 'ordinary'] },
    { kind: 'positive', order: ['positive', 'summary', 'body', 'ordinary'] },
    { kind: 'scope-positive', order: ['positive', 'summary', 'body', 'ordinary'] },
    { kind: 'closed-positive', order: ['positive', 'summary', 'ordinary'] },
    { kind: 'nested', order: ['summary', 'inner-summary', 'ordinary'] },
    { kind: 'negative', order: ['body', 'ordinary'] },
    { kind: 'explicit', order: ['summary', 'body', 'secondary', 'ordinary'] },
    { kind: 'implicit', order: ['details', 'ordinary'] },
  ]) {
    await page.evaluate(async kind => {
      const { Expose } = await import('/src/index.js')
      const origin = document.querySelector('#focus-origin')
      origin.focus()
      const hostControl = document.createElement('button')
      hostControl.id = 'details-tab-host'
      hostControl.tabIndex = 1
      hostControl.textContent = 'Outside the details gallery'
      document.body.append(hostControl)
      const src = doc => {
        const container = doc.createElement('article')
        const make = (tag, id, label, tabIndex) => {
          const node = doc.createElement(tag)
          node.id = 'details-tab-' + id
          if (label) node.textContent = label
          if (tabIndex !== undefined) node.tabIndex = tabIndex
          return node
        }
        const details = make('details', 'details')
        details.open = !['closed', 'closed-positive', 'implicit'].includes(kind)
        const summary = make('summary', 'summary', 'Summary', kind === 'negative' ? -1 : kind === 'scope-positive' ? 3 : undefined)
        const body = make('button', 'body', 'Details action',
          ['closed-positive', 'scope-positive'].includes(kind) ? 1 : undefined)
        if (kind !== 'implicit') details.append(summary)
        if (kind === 'nested') {
          const inner = make('details', 'inner')
          inner.append(make('summary', 'inner-summary', 'Nested summary'),
            make('button', 'hidden', 'Hidden positive action', 1))
          details.append(inner)
        } else details.append(body)
        if (kind === 'negative' || kind === 'explicit') {
          details.append(make('summary', 'secondary', 'Secondary summary', kind === 'explicit' ? 0 : undefined))
        }
        if (['positive', 'closed-positive', 'scope-positive'].includes(kind)) {
          container.append(make('button', 'positive', 'Visible positive action', 2))
        }
        container.append(details, make('button', 'ordinary', 'Ordinary action'))
        return container
      }
      window.detailsTabGallery = new Expose([{ src }], { animation: 'none', navigation: false })
      await window.detailsTabGallery.open()
    }, kind)
    try {
      const expectCycle = async expected => {
        await page.locator('.expose').focus()
        const controls = [...expected.map(id => page.locator('#details-tab-' + id)),
          page.getByRole('button', { name: 'Close', exact: true })]
        for (const [key, sequence] of [
          ['Tab', [...controls, ...controls, controls[0]]],
          ['Shift+Tab', controls.toReversed()],
        ]) {
          for (const target of sequence) {
            await page.keyboard.press(key)
            if (!await target.evaluate(el => el.ownerDocument.activeElement === el)) {
              throw new Error(`details ${kind}: ${key} skipped ${target}; active=${await page.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute('aria-label'))}`)
            }
          }
        }
      }
      await expectCycle(order)
      if (kind === 'closed-positive') {
        // Expanding and collapsing the disclosure changes the native tab
        // sequence without rebuilding or reopening the containing slide.
        await page.locator('#details-tab-summary').focus()
        await page.keyboard.press('Space')
        if (!await page.locator('#details-tab-details').evaluate(el => el.open)) throw new Error('Summary did not open details')
        await expectCycle(['positive', 'summary', 'body', 'ordinary'])
        await page.locator('#details-tab-summary').focus()
        await page.keyboard.press('Space')
        if (await page.locator('#details-tab-details').evaluate(el => el.open)) throw new Error('Summary did not close details')
        await expectCycle(order)
      }
    } finally {
      await page.evaluate(() => { window.detailsTabGallery.destroy(); document.querySelector('#details-tab-host')?.remove() })
    }
    if (!await page.locator('#focus-origin').evaluate(el => el.matches(':focus'))) {
      throw new Error('Details gallery did not restore host focus')
    }
  }
  console.log('Native details tab order preserves visible disclosure and excludes collapsed descendants')

  const beforeThumbnailViewport = page.viewportSize()
  await page.setViewportSize({ width: 400, height: 500 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    for (const dir of ['ltr', 'rtl']) {
      const states = await page.evaluate(async dir => {
        const { Expose, createThumbnails } = await import('/src/index.js')
        const previousDir = document.documentElement.getAttribute('dir')
        document.documentElement.dir = dir
        const slides = Array.from({ length: 24 }, (_, index) => ({ src: doc => {
          const element = doc.createElement('span')
          element.textContent = `Slide ${index + 1}`
          return element
        } }))
        const gallery = new Expose(slides, {
          animation: 'none', loop: false, startIndex: 22, plugins: [createThumbnails()],
        })
        const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const read = () => {
          const strip = document.querySelector('.expose__thumbnails')
          const active = strip.querySelector('[aria-current="true"]')
          const outer = strip.getBoundingClientRect(), inner = active.getBoundingClientRect()
          return { index: gallery.getIndex(), label: active.getAttribute('aria-label'),
            overflow: strip.scrollWidth > strip.clientWidth, scroll: strip.scrollLeft,
            visible: inner.left >= outer.left - 1 && inner.right <= outer.right + 1 }
        }
        try {
          await gallery.open()
          await settle()
          const initial = read()
          await gallery.goTo(21)
          await settle()
          const moved = read()
          await gallery.close()
          await gallery.open(19)
          await settle()
          return [initial, moved, read()]
        } finally {
          gallery.destroy()
          if (previousDir === null) document.documentElement.removeAttribute('dir')
          else document.documentElement.setAttribute('dir', previousDir)
        }
      }, dir)
      for (const [position, index] of [22, 21, 19].entries()) {
        const state = states[position]
        if (state.index !== index || state.label !== `Go to slide ${index + 1}`
          || !state.overflow || !state.visible || (dir === 'ltr' ? state.scroll <= 0 : state.scroll >= 0)) {
          throw new Error(`${dir}: selected thumbnail did not scroll into view: ${JSON.stringify(state)}`)
        }
      }
    }
  } finally {
    if (beforeThumbnailViewport) await page.setViewportSize(beforeThumbnailViewport)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  console.log('Initial and reopened selected thumbnails scroll into view in both directions')

  const responsiveThumbViewport = page.viewportSize()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    for (const dir of ['ltr', 'rtl']) {
      await page.setViewportSize({ width: 1000, height: 600 })
      await page.evaluate(async dir => {
        const { Expose, createThumbnails } = await import('/src/index.js')
        const previousDir = document.documentElement.getAttribute('dir')
        document.documentElement.dir = dir
        const slides = Array.from({ length: 30 }, (_, index) => ({ src: doc => {
          const element = doc.createElement('span')
          element.textContent = `Slide ${index + 1}`
          return element
        } }))
        const ResizeObserver = window.ResizeObserver
        let watched = 0, disconnected = 0
        const deliveredWidths = []
        window.ResizeObserver = class extends ResizeObserver {
          constructor(callback) {
            super((entries, observer) => {
              callback(entries, observer)
              for (const { target } of entries) {
                if (target.matches('.expose__thumbnails')) deliveredWidths.push(target.getBoundingClientRect().width)
              }
            })
          }
          observe(element, options) {
            if (element.matches('.expose__thumbnails') && !this.thumbnailStrip) { this.thumbnailStrip = true; watched++ }
            return super.observe(element, options)
          }
          disconnect() {
            if (this.thumbnailStrip) { this.thumbnailStrip = false; disconnected++ }
            return super.disconnect()
          }
        }
        const gallery = new Expose(slides, { animation: 'none', loop: false, plugins: [createThumbnails()] })
        window.responsiveThumb = { gallery, previousDir, ResizeObserver, deliveredWidths,
          counts: () => ({ watched, disconnected }) }
        await gallery.open(8)
      }, dir)
      const read = () => page.evaluate(() => {
        const strip = document.querySelector('.expose__thumbnails')
        const outer = strip.getBoundingClientRect()
        const active = strip.querySelector('[aria-current=true]')
        const focus = document.activeElement
        const visible = element => {
          const box = element.getBoundingClientRect()
          return box.left >= outer.left - 1 && box.right <= outer.right + 1
        }
        return { width: outer.width, scroll: strip.scrollLeft, activeVisible: visible(active),
          focused: focus.matches('.expose__thumb') ? focus.getAttribute('aria-label') : null,
          focusVisible: focus.matches('.expose__thumb') && visible(focus) }
      })
      const waitForStripWidth = width => page.waitForFunction(width => {
        const widths = responsiveThumb.deliveredWidths
        return widths[widths.length - 1] === width
      }, width)
      try {
        // Observe the actual intermediate sizes, not a guessed number of frames.
        await waitForStripWidth(1000)
        await page.waitForFunction(() => {
          const s = document.querySelector('.expose__thumbnails'), a = s.querySelector('[aria-current=true]')
          const r = s.getBoundingClientRect(), b = a.getBoundingClientRect()
          return b.left >= r.left && b.right <= r.right
        })
        await page.setViewportSize({ width: 340, height: 600 })
        await waitForStripWidth(340)
        const narrowed = await read()
        if (!narrowed.activeVisible || narrowed.width !== 340) {
          throw new Error(`${dir}: responsive strip clipped its previously visible active thumb: ${JSON.stringify(narrowed)}`)
        }
        // A deliberately scrolled-away active item must not pull the strip back
        // merely because the viewport changes. Actual navigation still reveals it.
        await page.setViewportSize({ width: 1000, height: 600 })
        await waitForStripWidth(1000)
        await page.evaluate(async () => {
          await responsiveThumb.gallery.goTo(22)
          document.querySelector('.expose__thumbnails').scrollLeft = 0
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        })
        const manuallyScrolled = await read()
        if (manuallyScrolled.activeVisible || manuallyScrolled.scroll !== 0) {
          throw new Error(`${dir}: manual scroll fixture did not move away from the active item`)
        }
        await page.setViewportSize({ width: 340, height: 600 })
        await waitForStripWidth(340)
        const manualResize = await read()
        if (manualResize.scroll !== 0 || manualResize.activeVisible) {
          throw new Error(`${dir}: resize overrode deliberate manual scrolling: ${JSON.stringify(manualResize)}`)
        }
        await page.evaluate(() => responsiveThumb.gallery.goTo(23))
        if (!(await read()).activeVisible) throw new Error(`${dir}: navigation did not restore active visibility`)
        // Focus a different thumbnail by actual keyboard navigation in a real
        // intermediate wider layout, without assuming the observer has already
        // delivered that size. The next shrink may coalesce back to 340px.
        await page.setViewportSize({ width: 1000, height: 600 })
        await page.evaluate(() => document.querySelectorAll('.expose__thumb')[19].focus())
        await page.keyboard.press('Tab')
        const focused = await read()
        if (focused.width !== 1000 || focused.focused !== 'Go to slide 21' || !focused.focusVisible) {
          throw new Error(`${dir}: keyboard focus fixture failed: ${JSON.stringify(focused)}`)
        }
        // Changing the thumb strip itself also exercises real ResizeObserver,
        // independently of the global window resize event.
        const previousDeliveryCount = await page.evaluate(() => responsiveThumb.deliveredWidths.length)
        await page.evaluate(() => {
          const strip = document.querySelector('.expose__thumbnails')
          strip.style.width = '340px'
          strip.style.boxSizing = 'border-box'
          strip.style.right = 'auto'
        })
        await page.waitForFunction(count => {
          const widths = responsiveThumb.deliveredWidths
          return widths.length > count && widths[widths.length - 1] === 340
        }, previousDeliveryCount)
        const resizedFocus = await read()
        if (resizedFocus.focused !== focused.focused || !resizedFocus.focusVisible) {
          throw new Error(`${dir}: strip resize clipped or stole keyboard focus: ${JSON.stringify(resizedFocus)}`)
        }
        const counts = await page.evaluate(async () => {
          await responsiveThumb.gallery.close()
          await responsiveThumb.gallery.open(8)
          responsiveThumb.gallery.destroy()
          return responsiveThumb.counts()
        })
        if (counts.watched !== 2 || counts.disconnected !== 2) {
          throw new Error(`${dir}: thumbnail resize observer lifecycle: ${JSON.stringify(counts)}`)
        }
      } finally {
        await page.evaluate(() => {
          const { gallery, previousDir, ResizeObserver } = responsiveThumb
          gallery.destroy()
          window.ResizeObserver = ResizeObserver
          if (previousDir === null) document.documentElement.removeAttribute('dir')
          else document.documentElement.setAttribute('dir', previousDir)
          delete window.responsiveThumb
        })
      }
    }
  } finally {
    if (responsiveThumbViewport) await page.setViewportSize(responsiveThumbViewport)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  console.log('Responsive thumbnail resize preserves active/focused visibility and deliberate manual scrolling')

  const rebuildingThumbViewport = page.viewportSize()
  await page.setViewportSize({ width: 340, height: 600 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    for (const dir of ['ltr', 'rtl']) {
      await page.evaluate(async dir => {
        const { Expose, createThumbnails } = await import('/src/index.js')
        const previousDir = document.documentElement.getAttribute('dir')
        document.documentElement.dir = dir
        const slide = index => ({ src: doc => {
          const element = doc.createElement('span')
          element.textContent = `Slide ${index + 1}`
          return element
        } })
        const slides = Array.from({ length: 30 }, (_, index) => slide(index))
        const gallery = new Expose(slides, { animation: 'none', loop: false, plugins: [createThumbnails()] })
        window.rebuildingThumb = { gallery, slides, slide, previousDir }
        await gallery.open(0)
        document.querySelectorAll('.expose__thumb')[19].focus()
      }, dir)
      const read = () => page.evaluate(() => {
        const strip = document.querySelector('.expose__thumbnails'), outer = strip.getBoundingClientRect()
        const active = strip.querySelector('[aria-current=true]'), focus = document.activeElement
        const visible = element => {
          const box = element.getBoundingClientRect()
          return box.left >= outer.left - 1 && box.right <= outer.right + 1
        }
        return { focused: focus.getAttribute('aria-label'), focusedThumb: focus.matches('.expose__thumb'),
          focusVisible: visible(focus), activeVisible: visible(active), index: rebuildingThumb.gallery.getIndex() }
      })
      try {
        await page.keyboard.press('Tab')
        const initial = await read()
        if (initial.focused !== 'Go to slide 21' || !initial.focusVisible || initial.activeVisible) {
          throw new Error(`${dir}: distant native thumbnail focus fixture failed: ${JSON.stringify(initial)}`)
        }
        // The active item and the focused item cannot both fit. Collection
        // changes must preserve the visible keyboard focus, not just its ID.
        await page.evaluate(() => rebuildingThumb.gallery.addSlide(rebuildingThumb.slide(30)))
        const appended = await read()
        if (appended.focused !== 'Go to slide 21' || !appended.focusVisible || appended.index !== 0) {
          throw new Error(`${dir}: append clipped the retained thumbnail focus: ${JSON.stringify(appended)}`)
        }
        await page.evaluate(() => rebuildingThumb.gallery.removeSlide(0))
        const removedEarlier = await read()
        if (removedEarlier.focused !== 'Go to slide 20' || !removedEarlier.focusVisible) {
          throw new Error(`${dir}: earlier removal clipped the retained thumbnail focus: ${JSON.stringify(removedEarlier)}`)
        }
        await page.evaluate(() => {
          const { gallery, slides } = rebuildingThumb
          const current = gallery.getSlides().filter(slide => slide !== slides[20])
          current.push(slides[20])
          gallery.setSlides(current)
        })
        const reordered = await read()
        if (reordered.focused !== 'Go to slide 30' || !reordered.focusVisible) {
          throw new Error(`${dir}: reorder clipped the retained thumbnail focus: ${JSON.stringify(reordered)}`)
        }
        await page.evaluate(() => rebuildingThumb.gallery.removeSlide(29))
        const deleted = await read()
        if (deleted.focused !== 'Go to slide 29' || !deleted.focusVisible) {
          throw new Error(`${dir}: deleting the focused slide clipped its replacement focus: ${JSON.stringify(deleted)}`)
        }
        // A caller-selected non-thumbnail control is not replaced or scrolled
        // into the strip. Navigation still reveals the actual selected item.
        await page.evaluate(async () => {
          document.querySelector('.expose__toolbar-btn[aria-label="Close"]').focus()
          await rebuildingThumb.gallery.goTo(16)
          rebuildingThumb.gallery.addSlide(rebuildingThumb.slide(31))
        })
        const control = await read()
        if (control.focused !== 'Close' || control.focusedThumb || !control.activeVisible || control.index !== 16) {
          throw new Error(`${dir}: rebuild changed external focus or active navigation: ${JSON.stringify(control)}`)
        }
        // Normal motion may have an active-slide smooth scroll in flight.
        // Rebuilding must reveal actual focus immediately rather than letting
        // that prior animation hide the keyboard control afterward.
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await page.evaluate(async () => {
          const { gallery, slide } = rebuildingThumb
          await gallery.goTo(0)
          document.querySelectorAll('.expose__thumb')[19].focus()
          gallery.addSlide(slide(32))
        })
        const normalMotion = await read()
        if (normalMotion.focused !== 'Go to slide 20' || !normalMotion.focusVisible) {
          throw new Error(`${dir}: normal-motion rebuild clipped focus: ${JSON.stringify(normalMotion)}`)
        }
        await page.waitForTimeout(300)
        const settledMotion = await read()
        if (settledMotion.focused !== normalMotion.focused || !settledMotion.focusVisible) {
          throw new Error(`${dir}: retired smooth scroll hid rebuilt focus: ${JSON.stringify(settledMotion)}`)
        }
        await page.emulateMedia({ reducedMotion: 'reduce' })
      } finally {
        await page.evaluate(() => {
          const { gallery, previousDir } = rebuildingThumb
          gallery.destroy()
          if (previousDir === null) document.documentElement.removeAttribute('dir')
          else document.documentElement.setAttribute('dir', previousDir)
          delete window.rebuildingThumb
        })
      }
    }
  } finally {
    if (rebuildingThumbViewport) await page.setViewportSize(rebuildingThumbViewport)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
  }
  console.log('Focused thumbnail remains visible across append, removal and reorder in both directions')

  await page.evaluate(async () => {
    const { Expose } = await import('/src/index.js')
    const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
    const trigger = document.createElement('button')
    trigger.id = 'nav-focus-origin'
    document.body.append(trigger)
    trigger.focus()
    window.navFocusGallery = new Expose([{ src: pixel }, { src: pixel }], { loop: false, animation: 'none' })
    await window.navFocusGallery.open()
  })
  try {
    await page.getByRole('button', { name: 'Next slide', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.navFocusGallery.getIndex() === 1
      && document.activeElement?.getAttribute('aria-label') === 'Previous slide')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.navFocusGallery.getIndex() === 0
      && document.activeElement?.getAttribute('aria-label') === 'Next slide')
    await page.evaluate(() => window.navFocusGallery.removeSlide(1))
    if (!await page.locator('.expose').evaluate(el => el.matches(':focus'))) {
      throw new Error('Removing the focused navigation arrow did not return focus to the dialog')
    }
    await page.keyboard.press('Tab')
    if (!await page.getByRole('button', { name: 'Close', exact: true }).evaluate(el => el.matches(':focus'))) {
      throw new Error('Removing the arrows broke the Tab sequence')
    }
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.navFocusGallery.isOpen())
    if (!await page.locator('#nav-focus-origin').evaluate(el => el.matches(':focus'))) {
      throw new Error('Closing the single-slide gallery did not restore host focus')
    }
  } finally { await page.evaluate(() => window.navFocusGallery.destroy()) }
  console.log('Finite navigation retains keyboard focus at both edges and after removing arrows')

  await page.evaluate(async () => {
    const { Expose } = await import('/src/index.js')
    const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNk+M/wHwAF/gL+Av7lWQAAAABJRU5ErkJggg=='
    const items = [{ src: pixel }, { src: pixel }]
    const trigger = document.createElement('button')
    trigger.id = 'action-focus-origin'
    document.body.append(trigger)
    trigger.focus()
    window.actionFocusGallery = new Expose(items, {
      animation: 'none', navigation: false,
      toolbar: [{ name: 'contextual', title: 'Contextual action', icon: 'X', onClick() {}, visible: slide => slide === items[0] }],
      plugins: [{ name: 'actions', install(context) { window.actionFocusToolbar = context.toolbar } }],
    })
    await window.actionFocusGallery.open()
  })
  try {
    await page.getByRole('button', { name: 'Contextual action', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => window.actionFocusGallery.getIndex() === 1
      && document.querySelector('.expose') === document.activeElement)
    await page.evaluate(() => window.actionFocusToolbar.add({
      name: 'temporary', title: 'Temporary action', icon: 'X', onClick() {},
    }))
    await page.getByRole('button', { name: 'Temporary action', exact: true }).focus()
    await page.evaluate(() => window.actionFocusToolbar.remove('temporary'))
    if (!await page.locator('.expose').evaluate(el => el.matches(':focus'))) {
      throw new Error('Removing the focused toolbar action lost modal focus')
    }
    await page.keyboard.press('Tab')
    if (!await page.getByRole('button', { name: 'Close', exact: true }).evaluate(el => el.matches(':focus'))) {
      throw new Error('Removing a toolbar action broke the Tab sequence')
    }
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !window.actionFocusGallery.isOpen())
    if (!await page.locator('#action-focus-origin').evaluate(el => el.matches(':focus'))) {
      throw new Error('Closing the gallery did not restore host focus after toolbar updates')
    }
  } finally { await page.evaluate(() => window.actionFocusGallery.destroy()) }
  console.log('Contextual toolbar visibility and removal retain keyboard focus')




  for (const { action, preload, animation } of [
    { action: 'navigate', preload: 0, animation: 'none' },
    { action: 'navigate', preload: 1, animation: 'fade' },
    { action: 'remove', preload: 0, animation: 'none' },
    { action: 'replace', preload: 0, animation: 'none' },
  ]) {
    await page.evaluate(async ({ preload, animation }) => {
      const { Expose } = await import('/src/index.js')
      document.querySelector('#focus-origin').focus()
      const custom = label => ({ src: doc => {
        const button = doc.createElement('button')
        button.textContent = label
        return button
      } })
      window.slideFocusGallery = new Expose([custom('Outgoing action'), custom('Incoming action')], {
        animation, animationDuration: 30, preload, navigation: false, loop: false,
      })
      await window.slideFocusGallery.open()
      window.customFocusSlide = custom
    }, { preload, animation })
    try {
      await page.getByRole('button', { name: 'Outgoing action', exact: true }).focus()
      await page.evaluate(async action => {
        const gallery = window.slideFocusGallery
        if (action === 'navigate') await gallery.goTo(1)
        else if (action === 'remove') gallery.removeSlide(0)
        else gallery.setSlides([window.customFocusSlide('Incoming action')])
      }, action)
      if (!await page.locator('.expose').evaluate(el => el.matches(':focus'))) {
        throw new Error(`${action} of focused custom content lost modal focus`)
      }
      await page.keyboard.press('Tab')
      if (!await page.getByRole('button', { name: 'Incoming action', exact: true }).evaluate(el => el.matches(':focus'))) {
        throw new Error(`${action} broke the actual Tab sequence on the incoming slide`)
      }
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !window.slideFocusGallery.isOpen())
      if (!await page.locator('#focus-origin').evaluate(el => el.matches(':focus'))) {
        throw new Error(`${action} did not restore opening control after close`)
      }
    } finally { await page.evaluate(() => window.slideFocusGallery.destroy()) }
  }
  await page.evaluate(async () => {
    const { Expose } = await import('/src/index.js')
    const host = document.querySelector('#focus-origin')
    for (const disabled of [false, true]) {
      host.focus()
      const cached = document.createElement('button')
      cached.textContent = 'Reusable action'
      const gallery = new Expose([{ src: () => cached }], { animation: 'none', preload: 0 })
      try {
        await gallery.open()
        cached.focus()
        gallery.setSlides([{ src: () => { cached.disabled = disabled; return cached } }])
        const overlay = document.querySelector('.expose')
        if (!cached.isConnected || document.activeElement !== (disabled ? overlay : cached)) {
          throw new Error('Reusing the released custom control lost modal focus')
        }
        await gallery.close()
        if (document.activeElement !== host) throw new Error('Reused custom content did not restore host focus')
      } finally { gallery.destroy() }
    }
  })
  await page.evaluate(async () => {
    const { Expose } = await import('/src/index.js')
    const deepestFocus = doc => {
      let active = doc.activeElement
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
      return active
    }
    for (const inFrame of [false, true]) {
      let frame, doc = document
      if (inFrame) {
        frame = document.createElement('iframe')
        frame.style.cssText = 'width:640px;height:420px;border:0'
        frame.srcdoc = '<!doctype html><link rel="stylesheet" href="/styles/expose.css">'
        const ready = new Promise(resolve => { frame.onload = resolve })
        document.body.append(frame)
        await ready
        doc = frame.contentDocument
      }
      const opener = doc.body.appendChild(doc.createElement('button'))
      opener.textContent = 'Shadow gallery opener'
      try {
        for (const depth of [1, 2]) for (const action of ['retained', 'disabled', 'host', 'newer-modal']) {
          const cached = doc.createElement('section')
          cached.style.cssText = 'padding:20px;display:block'
          let container = cached
          for (let i = 0; i < depth; i++) {
            const host = container.appendChild(doc.createElement('div'))
            container = host.attachShadow({ mode: 'open' })
          }
          const input = container.appendChild(doc.createElement('input'))
          input.value = 'Retained draft'
          opener.focus()
          let destroyed = 0, upper, opening
          const renderer = () => ({ element: cached, destroy() { destroyed++ } })
          const gallery = new Expose([{ src: renderer }], { ownerDocument: doc, animation: 'none', preload: 0 })
          try {
            await gallery.open()
            input.focus()
            input.setSelectionRange(2, 5)
            if (deepestFocus(doc) !== input) throw new Error('Could not focus native open-shadow input')
            if (action === 'host') gallery.on('slide:load', () => opener.focus())
            if (action === 'newer-modal') gallery.on('slide:load', () => {
              upper = new Expose([{ src: owner => owner.createElement('button') }], { ownerDocument: doc, animation: 'none' })
              opening = upper.open()
            })
            const descriptor = { src: () => { input.disabled = action === 'disabled'; return renderer() } }
            gallery.setSlides([descriptor])
            await opening
            const overlays = doc.querySelectorAll('.expose')
            const expected = action === 'retained' ? input : action === 'host' ? opener : overlays[overlays.length - 1]
            if (deepestFocus(doc) !== expected || !input.isConnected || input.value !== 'Retained draft'
              || input.selectionStart !== 2 || input.selectionEnd !== 5 || gallery.getSlide() !== descriptor
              || destroyed !== 1) {
              throw new Error(`Reused open-shadow control focus/ownership mismatch (${inFrame}, depth ${depth}, ${action})`)
            }
            await upper?.close()
            await gallery.close()
            if (doc.activeElement !== opener || destroyed !== 2 || doc.querySelector('.expose')) {
              throw new Error('Reused shadow content did not restore opener focus and release exactly once')
            }
          } finally { upper?.destroy(); gallery.destroy() }
        }
      } finally { opener.remove(); frame?.remove() }
    }
  })
  console.log('Reused open-shadow slide input retains deep focus, disabled fallback and newer ownership in both document realms')
  console.log('Retired custom slide controls retain modal focus through navigation, removal and replacement')


  await page.evaluate(async () => {
    const { Expose, createAutoplay, createCaptions } = await import('/src/index.js')
    const make = caption => ({
      caption,
      src: doc => {
        const element = doc.createElement('button')
        element.dataset.id = caption
        element.textContent = caption
        return element
      },
    })
    const visible = () => [...document.querySelectorAll('.expose__slide')]
      .filter(el => el.getClientRects().length > 0).map(el => el.querySelector('button')?.dataset.id)
    const assertSnapshots = (actual, expected) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error('Collection cleanup navigation publication: ' + JSON.stringify({ actual, expected }))
      }
    }
    for (const preload of [0, 1]) {
      let gallery, continued, cleanups = 0
      const retired = {
        caption: 'old',
        src: doc => {
          const element = doc.createElement('button')
          element.dataset.id = 'old'
          return { element, destroy() { cleanups++; continued = gallery.goTo(1) } }
        },
      }
      const autoplay = createAutoplay({ interval: 60000 })
      gallery = new Expose([retired, make('old-next')], {
        animation: 'none', preload, loop: false, plugins: [createCaptions(), autoplay],
      })
      const snapshots = []
      const record = (event, index, caption) => snapshots.push([
        event, index, caption, gallery.getIndex(), document.querySelector('.expose__caption').textContent,
        visible(), autoplay.isActive(),
      ])
      gallery.on('slide:change', ({ index, slide }) => record('slide', index, slide.caption))
      gallery.on('slides:change', () => record('slides', gallery.getIndex(), gallery.getSlide().caption))
      try {
        await gallery.open()
        if (!autoplay.start()) throw new Error('Autoplay did not start')
        document.querySelector('[data-id="old"]').focus()
        gallery.setSlides([make('new0'), make('new1'), make('new2')])
        if (gallery.getIndex() !== 0 || document.activeElement !== document.querySelector('.expose')) {
          throw new Error('Replacement did not commit and repair modal focus before navigation')
        }
        await continued
        assertSnapshots(snapshots, [
          ['slide', 0, 'new0', 0, 'new0', ['new0'], true],
          ['slides', 0, 'new0', 0, 'new0', ['new0'], true],
          ['slide', 1, 'new1', 1, 'new1', ['new1'], true],
        ])
        if (cleanups !== 1) throw new Error('Retired renderer released more than once')
      } finally { gallery.destroy() }
    }

    for (const supersede of ['replace', 'close']) {
      let gallery, continued, closing
      const host = document.querySelector('#focus-origin')
      host.focus()
      const retired = {
        src: doc => {
          const element = doc.createElement('button')
          element.dataset.id = 'old'
          return {
            element,
            destroy() {
              continued = gallery.goTo(1)
              if (supersede === 'replace') gallery.setSlides([make('latest')])
              else closing = gallery.close()
            },
          }
        },
      }
      gallery = new Expose([retired], { animation: 'none', preload: 0, plugins: [createCaptions()] })
      const snapshots = []
      gallery.on('slide:change', ({ slide }) => snapshots.push([
        slide.caption, visible(), document.querySelector('.expose__caption')?.textContent,
      ]))
      try {
        await gallery.open()
        document.querySelector('[data-id="old"]').focus()
        gallery.setSlides([make('first'), make('next')])
        await continued
        if (closing) await closing
        if (supersede === 'replace') {
          assertSnapshots(snapshots, [['latest', ['latest'], 'latest']])
          if (document.activeElement !== document.querySelector('.expose')) throw new Error('Nested replacement lost modal focus')
        } else {
          assertSnapshots(snapshots, [])
          if (gallery.isOpen() || document.activeElement !== host) throw new Error('Nested close lost host focus')
        }
      } finally { gallery.destroy() }
    }
  })
  console.log('Renderer cleanup navigation waits for replacement publication and respects nested supersession')


  const strict = await newFixturePage(browser)
  const strictErrors = []
  strict.on('pageerror', error => strictErrors.push(error.message))
  try {
    const strictUrl = `http://${host}:${port}/__strict_expose__`
    await strict.route(strictUrl, route => route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "require-trusted-types-for 'script'; trusted-types 'none'" },
      body: `<!doctype html><html><head>
        <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
        <link rel="stylesheet" href="/styles/expose.css">
        </head><body></body></html>`,
    }))
    await strict.goto(strictUrl)
    const fixture = await strict.evaluate(async () => {
      const { Expose, createAutoplay, createCaptions, createDownload, createFullscreen,
        createThumbnails, createTransform, createZoom } = await import('/src/index.js')
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const src = canvas.toDataURL()
      window.strictGallery = new Expose([{ src, caption: 'First' }, { src, caption: 'Second' }], {
        animation: 'none', animationDuration: 0, loop: false, toolbar: ['counter'],
        plugins: [createAutoplay({ interval: 10000 }), createCaptions(), createDownload(),
          createFullscreen(), createThumbnails(), createTransform(), createZoom()],
      })
      let enforced = false
      try { document.createElement('div').innerHTML = '<b>test</b>' }
      catch (error) { enforced = error instanceof TypeError }
      await window.strictGallery.open()
      return { enforced, icons: document.querySelectorAll('.expose button svg').length }
    })
    if (engineName === 'chromium' && !fixture.enforced) throw new Error('Trusted Types fixture is not enforced')
    if (fixture.icons !== 12) throw new Error('Missing built-in navigation/toolbar icons: ' + fixture.icons)
    const currentThumb = strict.locator('.expose__thumb[aria-current="true"]')
    const checkCurrentThumb = async index => {
      if (await currentThumb.count() !== 1 || await currentThumb.getAttribute('aria-label') !== `Go to slide ${index}`) {
        throw new Error(`The selected thumbnail does not identify slide ${index}`)
      }
    }
    await checkCurrentThumb(1)
    const autoplay = strict.getByRole('button', { name: 'Autoplay', exact: true })
    if (await autoplay.getAttribute('aria-pressed') !== 'false') throw new Error('Missing initial autoplay state')
    await autoplay.click()
    if (await autoplay.getAttribute('aria-pressed') !== 'true') throw new Error('Autoplay start was not announced')
    await autoplay.click()
    if (await autoplay.getAttribute('aria-pressed') !== 'false') throw new Error('Autoplay stop was not announced')
    await autoplay.click()
    await strict.getByRole('button', { name: 'Next slide', exact: true }).click()
    await strict.waitForFunction(() => window.strictGallery.getIndex() === 1)
    await checkCurrentThumb(2)
    if (await autoplay.getAttribute('aria-pressed') !== 'false') throw new Error('End of autoplay was not announced')
    await strict.getByRole('button', { name: 'Go to slide 1', exact: true }).click()
    await strict.waitForFunction(() => window.strictGallery.getIndex() === 0)
    await checkCurrentThumb(1)
    await strict.getByRole('button', { name: 'Close', exact: true }).click()
    await strict.waitForSelector('.expose', { state: 'detached' })
    await strict.evaluate(() => window.strictGallery.destroy())
    if (strictErrors.length) throw new Error(strictErrors.join('; '))
    console.log('Built-in controls under strict Trusted Types CSP passed')
  } finally { await strict.close() }

  const realms = await newFixturePage(browser)
  const realmErrors = []
  realms.on('pageerror', error => realmErrors.push(error.message))
  try {
    const fixtureUrl = `http://${host}:${port}/__expose_realms__`
    await realms.route(fixtureUrl, route => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head>
        <script type="importmap">{"imports":{"@shelamkoff/event-bus":"/node_modules/@shelamkoff/event-bus/dist/index.js"}}</script>
        </head><body></body></html>`,
    }))
    await realms.goto(fixtureUrl)
    const result = await realms.evaluate(async () => {
      const { Expose, createAutoplay, createCaptions, createDownload, createFullscreen,
        createThumbnails, createTransform, createZoom } = await import('/src/index.js')
      const a = document.createElement('iframe'), b = document.createElement('iframe')
      document.body.append(a, b)
      const docs = [a.contentDocument, b.contentDocument]
      const openers = docs.map(doc => {
        const button = doc.createElement('button')
        button.textContent = 'Open'
        doc.body.append(button)
        return button
      })
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const src = canvas.toDataURL()
      const gallery = docs.map(ownerDocument => new Expose([
        { src, caption: 'First' },
        { src: owner => { const el = owner.createElement('article'); el.textContent = 'Custom'; return el }, caption: 'Second' },
      ], {
        ownerDocument, loop: false, toolbar: ['counter'], animation: 'none',
        plugins: [createAutoplay({ interval: 10000 }), createCaptions(), createDownload(),
          createFullscreen(), createThumbnails(), createTransform(), createZoom()],
      }))
      const fullscreenEvents = [0, 0]
      gallery.forEach((g, index) => g.on('fullscreen:change', () => { fullscreenEvents[index]++ }))
      try {
        for (let i = 0; i < gallery.length; i++) {
          openers[i].focus()
          await gallery[i].open()
        }
        const overlays = docs.map(doc => doc.querySelector('.expose'))
        const owners = overlays.every((overlay, i) => overlay && overlay.ownerDocument === docs[i]
          && [...overlay.querySelectorAll('*')].every(node => node.ownerDocument === docs[i]
            && node instanceof docs[i].defaultView.Element))
        if (!owners || document.querySelector('.expose')) throw new Error('gallery leaked DOM outside the owning document')
        docs[0].dispatchEvent(new docs[0].defaultView.Event('fullscreenchange'))
        if (fullscreenEvents[0] !== 1 || fullscreenEvents[1] !== 0) throw new Error('fullscreen subscriptions crossed document boundaries')
        if (!docs.every(doc => doc.documentElement.classList.contains('expose-noscroll'))) throw new Error('missing document-owned scroll locks')
        if (document.documentElement.classList.contains('expose-noscroll')) throw new Error('parent page was locked by iframe galleries')
        docs[0].dispatchEvent(new docs[0].defaultView.KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true, bubbles: true }))
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
        await new Promise(resolve => setTimeout(resolve, 25))
        if (gallery[0].getIndex() !== 1 || gallery[1].getIndex() !== 0) throw new Error('keyboard navigation crossed document boundaries')
        const custom = overlays[0].querySelector('article')
        if (custom?.textContent !== 'Custom' || custom.ownerDocument !== docs[0]) throw new Error('custom renderer used wrong document')
        await gallery[0].close()
        if (docs[0].documentElement.classList.contains('expose-noscroll') || !gallery[1].isOpen()
          || !docs[1].documentElement.classList.contains('expose-noscroll')) throw new Error('closing an iframe gallery released another document')
        if (docs[0].activeElement !== openers[0]) throw new Error('focus did not return to first frame')
        gallery[0].destroy()
        docs[0].dispatchEvent(new docs[0].defaultView.Event('fullscreenchange'))
        if (fullscreenEvents[0] !== 1) throw new Error('destroy retained a document fullscreen subscription')
        await gallery[1].close()
        if (docs[1].activeElement !== openers[1] || docs[1].documentElement.classList.contains('expose-noscroll')) {
          throw new Error('second frame did not restore its own focus and scroll state')
        }
        return true
      } finally { gallery.forEach(g => g.destroy()); a.remove(); b.remove() }
    })
    if (!result || realmErrors.length) throw new Error(realmErrors.join('; ') || 'iframe ownership failed')
    console.log('Independent same-origin iframe gallery ownership passed')
  } finally { await realms.close() }

  // Exercise the exact root document shipped to GitHub Pages, not merely the
  // gallery unit-test fixture. The dev server's root must resolve index.html.
  const demo = await browser.newPage()
  const demoErrors = []
  demo.on('pageerror', error => demoErrors.push(error.message))
  await demo.goto(`http://${host}:${port}/`, { waitUntil: 'domcontentloaded' })
  try {
    await demo.waitForFunction(() => document.body.dataset.status !== 'running', null, { timeout: 10_000 })
  } catch {
    throw new Error(`Root demo did not initialize: ${demoErrors.join('; ') || 'module import or parse failure'}`)
  }
  const demoStatus = await demo.locator('body').getAttribute('data-status')
  if (demoStatus !== 'pass') throw new Error('Demo failed to initialize')
  if (await demo.locator('.grid__item').count() !== 10) {
    throw new Error('Demo did not render ten keyboard-accessible preview buttons')
  }

  await demo.locator('#animation').selectOption('none')
  await demo.locator('[data-index="0"]').click()
  await demo.waitForSelector('.expose[role="dialog"]')
  await demo.waitForFunction(() => document.getElementById('log')?.textContent?.startsWith('Opened at #'))
  await demo.keyboard.press('ArrowRight')
  await demo.waitForFunction(
    () => document.querySelector('.expose__counter-num')?.textContent === '2',
    null, { timeout: 5_000 },
  )
  await demo.locator('.expose__toolbar-btn[aria-label="Close"]').click()
  await demo.waitForSelector('.expose', { state: 'detached' })

  await demo.locator('#preload').selectOption('0')
  await demo.locator('#optZoom').check()
  await demo.locator('#openAt3').click()
  await demo.waitForSelector('.expose')
  await demo.waitForFunction(() => document.getElementById('log')?.textContent?.startsWith('Opened at #'))
  await demo.locator('.expose__toolbar-btn[data-name="demo-add-slide"]').click()
  if (await demo.locator('.grid__item').count() !== 11) {
    throw new Error('Demo failed to add a slide')
  }
  await demo.locator('.expose__toolbar-btn[data-name="demo-remove-slide"]').click()
  if (await demo.locator('.grid__item').count() !== 10) {
    throw new Error('Demo failed to remove the current slide')
  }
  await demo.locator('.expose__toolbar-btn[aria-label="Close"]').click()
  await demo.waitForSelector('.expose', { state: 'detached' })
  await demo.locator('#destroyGallery').click()
  if (demoErrors.length) throw new Error(`Demo script errors: ${demoErrors.join('; ')}`)
  console.log('Root demo smoke passed: previews, keyboard navigation, dynamic slides and teardown')
} finally {
  await browser?.close()
  server.kill('SIGTERM')
}
