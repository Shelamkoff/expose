import {
  Expose,
  createAutoplay,
  createDownload,
  createFullscreen,
  createTransform,
  createZoom,
  type PluginContext,
  type ExposePlugin,
} from '../src/index.js'
import { Toolbar } from '../src/Toolbar.js'

const autoplay = createAutoplay()
const started: boolean = autoplay.start()
const stopped: boolean = autoplay.stop()
const download: Promise<void> = createDownload().download()
const fullscreen: Promise<void> = createFullscreen().toggle()
const rotation: void = createTransform().rotateCW()
const scale: number = createZoom().getScale()

const gallery = new Expose([{ src: '/photo.jpg' }, { src: doc => doc.createElement('article') }], { preload: 1, animation: 'none', ownerDocument: document })
gallery.on('slide:change', ({ index, slide }) => {
  const next: number = index
  const source = slide.src
  void [next, source]
})
const off = gallery.once('custom:event', (value: string, count: number) => {
  void [value, count]
})
gallery.on('custom:event', (text: string) => { void text })
gallery.off('custom:event', () => {})
off()

const plugin: ExposePlugin = {
  name: 'custom',
  install(ctx: PluginContext) {
    ctx.emit('custom:event', 'value', 10)
    ctx.gestures.setSwipeBlocked(true)
    ctx.gestures.setSwipeBlocked(false)
    ctx.toolbar.add({
      name: 'async',
      icon: '<svg></svg>',
      async onClick() { await Promise.resolve() },
    })
  },
}
gallery.use(plugin)

const toolbar = new Toolbar({ toolbar: ['counter'] }, { close: () => gallery.close() })
toolbar.appendCloseButton()
toolbar.addButton({ name: 'example', icon: '<svg></svg>', onClick: () => 1 })
toolbar.addButton({
  name: 'factory', icon: doc => doc.createElement('span'),
  onStateChange: active => doc => doc.createElement(active ? 'b' : 'i'),
  onClick() {},
})
toolbar.removeButton('example')
toolbar.destroy()

void [started, stopped, download, fullscreen, rotation, scale]


// Both public and plugin event registrations dispatch detached callbacks.
// String event overloads must not bypass the required receiver check.
const receiverContract = {
  calls: 0,
  handle(this: { calls: number }, _value: unknown) { this.calls++ },
}
const boundReceiverContract = receiverContract.handle.bind(receiverContract)
// @ts-expect-error a built-in event does not supply an object receiver
gallery.on('slide:load', receiverContract.handle)
// @ts-expect-error a custom event does not supply an object receiver
gallery.once('custom:receiver', receiverContract.handle)
// @ts-expect-error binding the gallery registration does not bind its callback
gallery.on.bind(gallery)('custom:receiver', receiverContract.handle)
gallery.on('slide:load', boundReceiverContract)
gallery.once('custom:receiver', boundReceiverContract)
// off compares identity without invoking the handler
gallery.off('slide:load', receiverContract.handle)
gallery.on('open', function (payload) {
  const absent: undefined = this
  const index: number = payload.index
  void [absent, index]
})
const receiverPlugin: ExposePlugin = {
  name: 'receiver-contract',
  install(ctx) {
    // @ts-expect-error plugin built-in listeners are detached too
    ctx.once('slide:load', receiverContract.handle)
    // @ts-expect-error plugin custom listeners are also detached
    ctx.on('custom:receiver', receiverContract.handle)
    ctx.once('slide:load', boundReceiverContract)
    ctx.on('custom:receiver', boundReceiverContract)
    ctx.on('open', function (payload) {
      const absent: undefined = this
      const index: number = payload.index
      void [absent, index]
    })
  },
}
void receiverPlugin
