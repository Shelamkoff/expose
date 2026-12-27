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
