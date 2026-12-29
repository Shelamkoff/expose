import { svgIcon } from '../toolbarIcons.js'
import { extractUrl, safeMediaUrl } from '../utils.js'
import { SlideRenderer } from '../SlideRenderer.js'

const ICON = svgIcon([["path",{"d":"M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"}]], 20, false)

/** @type {Record<string, string>} */
const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/ogg': '.ogv',
}

/**
 * Download plugin - download current slide via fetch -> blob.
 * @returns {import('../types').ExposePlugin}
 */
export function createDownload() {
  /** @type {import('../types').PluginContext | null} */
  let ctx = null
  /** @type {AbortController | null} */
  let request = null
  let closing = false
  /** @type {Array<() => void>} */
  let unsubs = []

  function abortRequest() {
    const previous = request
    request = null
    if (!previous) return
    closing = true
    try { previous.abort() } finally { closing = false }
  }

  /** @param {import('../types').PluginContext} context @param {import('../types').SlideData} slide */
  function canDownload(context, slide) {
    if (slide.download) return true
    const type = context.resolveType(slide.src)
    return type === 'image' || type === 'video'
  }

  async function download() {
    if (!ctx || closing) return
    const slide = ctx.getSlide()
    // Direct plugin commands use the same media admission as their toolbar.
    // A hidden action must not supersede an existing valid download.
    if (!slide || !canDownload(ctx, slide)) return

    const document = ctx.getOverlay?.()?.ownerDocument ?? ctx.options?.ownerDocument ?? globalThis.document
    const view = document?.defaultView ?? globalThis
    const renderer = new SlideRenderer(document)
    const url = renderer.getDownloadUrl(slide) || safeMediaUrl(extractUrl(slide.src), 'download', document)
    if (!url) return

    // Reserve the new request first. Synchronous abort handlers may start
    // a newer download, close the gallery or destroy the plugin.
    const previous = request
    request = new (view.AbortController ?? AbortController)()
    const signal = request.signal
    previous?.abort()
    if (signal.aborted) return
    /** @type {string | undefined} */
    let blobUrl
    try {
      const response = await view.fetch(url, { signal })
      if (signal.aborted || !ctx || !response.ok) {
        void response.body?.cancel().catch(() => {})
        if (signal.aborted || !ctx) return
        throw new Error(`Download failed with HTTP ${response.status}`)
      }
      const blob = await response.blob()
      if (signal.aborted || !ctx) return
      blobUrl = view.URL.createObjectURL(blob)

      const a = document.createElement('a')
      a.href = blobUrl
      const ext = MIME_EXT[blob.type] || ''
      a.download = 'image' + ext
      try {
        document.body.appendChild(a)
        if (!signal.aborted && ctx) a.click()
      } finally {
        a.remove()
      }
    } catch (error) {
      if (!signal.aborted && ctx) view.open?.(url, '_blank', 'noopener')
    } finally {
      if (blobUrl) view.URL.revokeObjectURL(blobUrl)
      if (request?.signal === signal) request = null
    }
  }

  return {
    name: 'download',

    install(context) {
      ctx = context

      context.toolbar.add({
        name: 'download',
        icon: ICON,
        title: 'Download',
        visible: slide => canDownload(context, slide),
        onClick: () => download(),
      })
      unsubs.push(context.on('close', abortRequest))
    },

    destroy() {
      abortRequest()
      unsubs.forEach(unsubscribe => unsubscribe())
      unsubs = []
      ctx?.toolbar.remove('download')
      ctx = null
    },

    download,
  }
}
