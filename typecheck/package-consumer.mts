import '@shelamkoff/expose/styles.css'
import { Expose, createZoom, exposeStylesUrl, type ExposePlugin } from '@shelamkoff/expose'

const plugin: ExposePlugin = {
  name: 'consumer',
  install(ctx) {
    ctx.toolbar.add({ name: 'number', icon: '', onClick: () => 1 })
    ctx.toolbar.add({ name: 'async', icon: '', onClick: async () => {} })
    ctx.gestures.setSwipeBlocked(false)
  },
}

const gallery = new Expose([{ src: '/photo.jpg' }], { plugins: [plugin, createZoom()] })
const cleanup = gallery.on('slide:load', ({ element, index }) => {
  element.dataset.index = String(index)
})
const stylesheet: string = exposeStylesUrl
void [cleanup, stylesheet]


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
