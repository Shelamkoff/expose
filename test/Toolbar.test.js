import test from 'node:test'
import assert from 'node:assert/strict'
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
