import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { Toolbar } from '../src/Toolbar.js'

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.style = {}
    this.dataset = {}
    this.attributes = new Map()
    this.handlers = new Map()
    this.classList = { add() {}, toggle() {} }
    this._textContent = ''
  }
  appendChild(child) { this.children.push(child); return child }
  append(...children) { this.children.push(...children) }
  replaceChildren(...children) { this.children = children }
  get nodeType() { return 1 }
  get ownerDocument() { return globalThis.document }
  addEventListener(type, handler) { this.handlers.set(type, handler) }
  click() { this.handlers.get('click')?.({ stopPropagation() {} }) }
  setAttribute(name, value) { this.attributes.set(name, value) }
  remove() {}
  get offsetHeight() { return 1 }
  set innerHTML(value) { this._innerHTML = value; if (value === '') this.children = [] }
  get innerHTML() { return this._innerHTML ?? '' }
  set textContent(value) { this._textContent = String(value) }
  get textContent() { return this._textContent }
}

test('counter always rolls upward, including last to first', () => {
  const previousDocument = globalThis.document
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  try {
    const toolbar = new Toolbar({ toolbar: ['counter'] }, { close() {} })
    toolbar.updateCounter(2, 3)
    toolbar.updateCounter(0, 3)
    const counter = toolbar.element.children[0]
    const number = counter.children[1]
    assert.equal(number.style.transform, 'translateY(-100%)')
    toolbar.destroy()
  } finally {
    globalThis.document = previousDocument
  }
})

test('counterFormat controls prefix, number and suffix', () => {
  const previousDocument = globalThis.document
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  try {
    const toolbar = new Toolbar(
      { toolbar: ['counter'], counterFormat: 'Slide {current} of {total}' },
      { close() {} },
    )
    toolbar.updateCounter(1, 5)
    const [prefix, number, suffix] = toolbar.element.children[0].children
    assert.equal(prefix.textContent, 'Slide ')
    assert.equal(number.textContent, '2')
    assert.equal(suffix.textContent, ' of 5')
    toolbar.destroy()
  } finally {
    globalThis.document = previousDocument
  }
})

test('counter total updates without changing the active index', () => {
  const previousDocument = globalThis.document
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  try {
    const toolbar = new Toolbar({ toolbar: ['counter'] }, { close() {} })
    toolbar.updateCounter(0, 1)
    toolbar.updateCounter(0, 2)
    assert.equal(toolbar.element.children[0].children[2].textContent, ' / 2')
    toolbar.destroy()
  } finally {
    globalThis.document = previousDocument
  }
})

test('toolbar rejects duplicate and malformed extension buttons', () => {
  const previousDocument = globalThis.document
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  try {
    const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
    const config = { name: 'action', icon: '<span></span>', onClick() {} }
    toolbar.addButton(config)
    assert.throws(() => toolbar.addButton(config), /already exists/)
    assert.throws(() => toolbar.addButton({ name: '', icon: '', onClick() {} }), TypeError)
    toolbar.destroy()
  } finally {
    globalThis.document = previousDocument
  }
})

test('toolbar observes asynchronous and synchronous click errors', async () => {
  const previousDocument = globalThis.document
  const previousError = console.error
  const errors = []
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  console.error = (...args) => errors.push(args)
  const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
  try {
    toolbar.addButton({ name: 'async', icon: '<svg></svg>', onClick: () => Promise.reject(new Error('async failure')) })
    toolbar.addButton({ name: 'sync', icon: '<svg></svg>', onClick: () => { throw new Error('sync failure') } })
    toolbar.element.children[0].click()
    toolbar.element.children[1].click()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(errors.length, 2)
    assert.match(errors[0][0], /toolbar action/)
    assert.match(errors[1][0], /toolbar action/)
  } finally {
    toolbar.destroy()
    console.error = previousError
    globalThis.document = previousDocument
  }
})

for (const loggerMode of ['throw', 'reject']) {
  for (const actionMode of ['throw', 'reject']) {
    test(`toolbar isolates a failing ${loggerMode} logger from a ${actionMode} action`, async () => {
      const previousDocument = globalThis.document
      const previousError = console.error
      const reported = []
      const actionError = new Error('ordinary toolbar action failed')
      const loggerError = new Error('host logger unavailable')
      let continued = 0
      globalThis.document = { createElement: tag => new FakeElement(tag) }
      console.error = (...args) => {
        reported.push(args)
        if (loggerMode === 'throw') throw loggerError
        return Promise.reject(loggerError)
      }
      const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
      try {
        toolbar.addButton({
          name: 'failure',
          icon: '<svg></svg>',
          onClick() {
            if (actionMode === 'throw') throw actionError
            return Promise.reject(actionError)
          },
        })
        toolbar.addButton({ name: 'continue', icon: '<svg></svg>', onClick() { continued++ } })
        assert.doesNotThrow(() => toolbar.element.children[0].click())
        toolbar.element.children[1].click()
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(reported, [['Expose: toolbar action "failure" failed', actionError]])
        assert.equal(continued, 1)
      } finally {
        toolbar.destroy()
        console.error = previousError
        globalThis.document = previousDocument
      }
    })
  }
}

for (const actionMode of ['throw', 'reject']) {
  test(`toolbar ignores a fulfilled logger value after a ${actionMode} action`, async () => {
    const previousDocument = globalThis.document
    const previousError = console.error
    const reported = []
    const actionError = new Error('ordinary toolbar action failed')
    let reads = 0
    let continued = 0
    const value = {
      get then() {
        if (++reads !== 1) throw new Error('ignored logger value was re-assimilated')
        return undefined
      },
    }
    const result = Promise.resolve(value)
    globalThis.document = { createElement: tag => new FakeElement(tag) }
    console.error = (...args) => {
      reported.push(args)
      return result
    }
    const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
    try {
      toolbar.addButton({
        name: 'failure',
        icon: '<svg></svg>',
        onClick() {
          if (actionMode === 'throw') throw actionError
          return Promise.reject(actionError)
        },
      })
      toolbar.addButton({ name: 'continue', icon: '<svg></svg>', onClick() { continued++ } })
      assert.doesNotThrow(() => toolbar.element.children[0].click())
      toolbar.element.children[1].click()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(reads, 1)
      assert.deepEqual(reported, [['Expose: toolbar action "failure" failed', actionError]])
      assert.equal(continued, 1)
    } finally {
      toolbar.destroy()
      console.error = previousError
      globalThis.document = previousDocument
    }
  })
}

for (const stage of ['update', 'add']) {
  for (const mode of ['throw', 'reject', 'foreign-reject', 'thenable', 'fulfilled', 'foreign-fulfilled']) {
    test(`toolbar visibility survives a ${mode} logger during ${stage}`, async () => {
      const previousDocument = globalThis.document
      const previousError = console.error
      const failure = new Error('ordinary visibility failure')
      const loggerFailure = new Error('logger unavailable')
      const reported = []
      let reads = 0
      let thenCalls = 0
      let healthyCalls = 0
      const value = { get then() { reads++; return undefined } }
      globalThis.document = { createElement: tag => new FakeElement(tag) }
      console.error = (...args) => {
        reported.push(args)
        if (mode === 'throw') throw loggerFailure
        if (mode === 'reject') return Promise.reject(loggerFailure)
        if (mode === 'foreign-reject') return runInNewContext('Promise.reject(error)', { error: loggerFailure })
        if (mode === 'thenable') return { then(_resolve, reject) { thenCalls++; reject(loggerFailure) } }
        if (mode === 'foreign-fulfilled') return runInNewContext('Promise.resolve(value)', { value })
        return Promise.resolve(value)
      }
      const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
      const conditional = {
        name: 'conditional', icon: '<svg></svg>', onClick() {},
        visible(slide) { if (slide.caption === 'bad') throw failure; return true },
      }
      const following = {
        name: 'following', icon: '<svg></svg>', onClick() { healthyCalls++ },
        visible: slide => slide.caption === 'bad',
      }
      const find = name => toolbar.element.children.find(button => button.dataset.name === name)
      const good = { src: '/good.jpg', caption: 'good' }
      const bad = { src: '/bad.jpg', caption: 'bad' }
      try {
        if (stage === 'update') toolbar.addButton(conditional)
        toolbar.addButton(following)
        toolbar.updateVisibility(good)
        if (stage === 'update') assert.equal(find('conditional').style.display, '')
        assert.equal(find('following').style.display, 'none')
        assert.doesNotThrow(() => toolbar.updateVisibility(bad))
        if (stage === 'add') assert.doesNotThrow(() => toolbar.addButton(conditional))
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(reported, [['Expose: toolbar visibility rule "conditional" failed', failure]])
        assert.equal(find('conditional').style.display, 'none')
        assert.equal(find('following').style.display, '')
        find('following').click()
        assert.equal(healthyCalls, 1)
        if (mode === 'thenable') assert.equal(thenCalls, 1)
        if (mode.endsWith('fulfilled')) assert.equal(reads, 1)
        toolbar.updateVisibility(good)
        assert.equal(find('conditional').style.display, '')
        assert.equal(find('following').style.display, 'none')
      } finally {
        toolbar.destroy()
        console.error = previousError
        globalThis.document = previousDocument
      }
    })
  }
}

test('a reentrant visibility update from the failing logger owns the current button state', () => {
  const previousDocument = globalThis.document
  const previousError = console.error
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
  const good = { src: '/good.jpg', caption: 'good' }
  const bad = { src: '/bad.jpg', caption: 'bad' }
  const failure = new Error('ordinary visibility failure')
  const reported = []
  console.error = (...args) => {
    reported.push(args)
    toolbar.updateVisibility(good)
    throw new Error('host logger unavailable')
  }
  try {
    toolbar.addButton({
      name: 'conditional', icon: '<svg></svg>', onClick() {},
      visible(slide) { if (slide.caption === 'bad') throw failure; return true },
    })
    toolbar.addButton({
      name: 'following', icon: '<svg></svg>', onClick() {},
      visible: slide => slide.caption === 'bad',
    })
    assert.doesNotThrow(() => toolbar.updateVisibility(bad))
    const [conditional, following] = toolbar.element.children
    assert.deepEqual(reported, [['Expose: toolbar visibility rule "conditional" failed', failure]])
    assert.equal(conditional.style.display, '')
    assert.equal(following.style.display, 'none')
  } finally {
    toolbar.destroy()
    console.error = previousError
    globalThis.document = previousDocument
  }
})

test('toolbar observes a getter-backed thenable with one lookup and its actual receiver', async () => {
  const previousDocument = globalThis.document
  const previousError = console.error
  const errors = []
  const failure = new Error('one-read action rejection')
  let reads = 0
  let calls = 0
  let continued = 0
  const result = {
    get then() {
      if (++reads !== 1) return undefined
      return function (_resolve, reject) {
        assert.equal(this, result)
        calls++
        reject(failure)
      }
    },
  }
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  console.error = (...args) => errors.push(args)
  const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
  try {
    toolbar.addButton({ name: 'one-read', icon: '<svg></svg>', onClick: () => result })
    toolbar.addButton({ name: 'continue', icon: '<svg></svg>', onClick() { continued++ } })
    toolbar.element.children[0].click()
    toolbar.element.children[1].click()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reads, 1)
    assert.equal(calls, 1)
    assert.equal(continued, 1)
    assert.deepEqual(errors, [['Expose: toolbar action "one-read" failed', failure]])
  } finally {
    toolbar.destroy()
    console.error = previousError
    globalThis.document = previousDocument
  }
})

test('toolbar ignores the fulfilled value of an action promise without re-assimilating it', async () => {
  const previousDocument = globalThis.document
  const previousError = console.error
  const errors = []
  let reads = 0
  const value = {
    get then() {
      if (++reads !== 1) throw new Error('ignored value was re-assimilated')
      return undefined
    },
  }
  // Promise resolution reads the non-thenable value once. A toolbar that
  // ignores the value must never read the getter on that fulfillment again.
  const result = Promise.resolve(value)
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  console.error = (...args) => errors.push(args)
  const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
  try {
    toolbar.addButton({ name: 'fulfilled', icon: '<svg></svg>', onClick: () => result })
    toolbar.element.children[0].click()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reads, 1)
    assert.deepEqual(errors, [])
  } finally {
    toolbar.destroy()
    console.error = previousError
    globalThis.document = previousDocument
  }
})

test('toolbar accepts ordinary ignored action returns and reports a throwing then getter once', async () => {
  const previousDocument = globalThis.document
  const previousError = console.error
  const errors = []
  let ordinaryReads = 0
  let throwingReads = 0
  const failure = new Error('then getter failure')
  const ordinary = { get then() { ordinaryReads++; return undefined } }
  const throwing = { get then() { throwingReads++; throw failure } }
  const values = [undefined, null, false, 1, 'text', ordinary, throwing]
  globalThis.document = { createElement: tag => new FakeElement(tag) }
  console.error = (...args) => errors.push(args)
  const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
  try {
    for (const [index, value] of values.entries()) {
      toolbar.addButton({ name: String(index), icon: '<svg></svg>', onClick: () => value })
      toolbar.element.children[index].click()
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ordinaryReads, 1)
    assert.equal(throwingReads, 1)
    assert.deepEqual(errors, [['Expose: toolbar action "6" failed', failure]])
  } finally {
    toolbar.destroy()
    console.error = previousError
    globalThis.document = previousDocument
  }
})

test('toolbar built-ins and element factories work without string HTML sinks', () => {
  const previousDocument = globalThis.document
  const create = tag => {
    const element = new FakeElement(tag)
    Object.defineProperty(element, 'innerHTML', { set() { throw new TypeError('TrustedHTML required') } })
    return element
  }
  globalThis.document = { createElement: create, createElementNS: (_namespace, tag) => create(tag) }
  const toolbar = new Toolbar({ toolbar: ['counter'] }, { close() {} })
  try {
    let calls = 0
    toolbar.addButton({
      name: 'factory', toggle: true,
      icon: doc => doc.createElement('span'),
      onStateChange: () => doc => doc.createElementNS('http://www.w3.org/2000/svg', 'svg'),
      onClick() { calls++ },
    })
    toolbar.appendCloseButton()
    toolbar.updateCounter(0, 3)
    const button = toolbar.element.children[1]
    assert.equal(button.children[0].tagName, 'SPAN')
    button.click()
    assert.equal(button.children[0].tagName, 'SVG')
    assert.equal(calls, 1)
    assert.equal(toolbar.element.children[2].children[0].tagName, 'SVG')
    toolbar.destroy()
    assert.equal(toolbar.element.children.length, 0)
  } finally { toolbar.destroy(); globalThis.document = previousDocument }
})


for (const stage of ['callback', 'factory']) {
  for (const latest of [false, true]) {
    test(`a newer toggle icon owns the same button during ${stage}, active=${latest}`, () => {
      const previousDocument = globalThis.document
      globalThis.document = { createElement: tag => new FakeElement(tag) }
      const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
      try {
        let nested = false
        const notifications = []
        const icon = label => doc => {
          const element = doc.createElement('span')
          element.textContent = label
          return element
        }
        const correct = () => toolbar.setToggleState('toggle', latest)
        toolbar.addButton({
          name: 'toggle', toggle: true, icon: icon('initial'), onClick() {},
          onStateChange(active) {
            notifications.push(active)
            if (nested) return icon('latest')
            nested = true
            if (stage === 'callback') {
              correct()
              return icon('obsolete')
            }
            return doc => {
              correct()
              return icon('obsolete')(doc)
            }
          },
        })
        const button = toolbar.element.children[0]
        toolbar.setToggleState('toggle', true)
        assert.equal(button.attributes.get('aria-pressed'), String(latest))
        assert.equal(button.children[0].textContent, 'latest')
        assert.deepEqual(notifications, [true, latest])
        // A later explicit same-state update still invokes the callback.
        toolbar.setToggleState('toggle', latest)
        assert.deepEqual(notifications, [true, latest, latest])
        assert.equal(button.children[0].textContent, 'latest')
      } finally { toolbar.destroy(); globalThis.document = previousDocument }
    })
  }
}

for (const stage of ['callback', 'factory']) {
  test(`a throwing older toggle ${stage} preserves the newer appearance and original error`, () => {
    const previousDocument = globalThis.document
    globalThis.document = { createElement: tag => new FakeElement(tag) }
    const toolbar = new Toolbar({ toolbar: [] }, { close() {} })
    const failure = new Error('host toggle failed')
    try {
      const supersedeAndThrow = () => {
        toolbar.setToggleState('toggle', false)
        throw failure
      }
      toolbar.addButton({
        name: 'toggle', toggle: true, icon: 'initial', onClick() {},
        onStateChange(active) {
          if (active) {
            if (stage === 'callback') supersedeAndThrow()
            return supersedeAndThrow
          }
          return 'latest'
        },
      })
      const button = toolbar.element.children[0]
      assert.throws(() => toolbar.setToggleState('toggle', true), error => error === failure)
      assert.equal(button.attributes.get('aria-pressed'), 'false')
      assert.equal(button.innerHTML, 'latest')
    } finally { toolbar.destroy(); globalThis.document = previousDocument }
  })
}

test('repeated counter placeholders stay synchronized during a roll and a total change', () => {
  let finishRoll
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: tag => new FakeElement(tag),
    defaultView: { setTimeout(callback) { finishRoll = callback; return 1 }, clearTimeout() {} },
  }
  const toolbar = new Toolbar({ toolbar: ['counter'], counterFormat: '{current}/{total} (slide {current} of {total})' }, { close() {} })
  const text = () => toolbar.element.children[0].children.map(node => node.textContent).join('')
  try {
    toolbar.updateCounter(0, 3)
    assert.equal(text(), '1/3 (slide 1 of 3)')
    toolbar.updateCounter(1, 3)
    toolbar.updateCounter(1, 4)
    assert.equal(text(), '1/4 (slide 1 of 4)')
    finishRoll()
    assert.equal(text(), '2/4 (slide 2 of 4)')
  } finally { toolbar.destroy(); globalThis.document = previousDocument }
})
