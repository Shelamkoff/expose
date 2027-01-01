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
    const owner = ctx
    if (closing || !owner || owner.isOpen?.() === false) return
    const slide = owner.getSlide()
    if (!slide || !canDownload(owner, slide)) return

    const document = owner.getOverlay?.()?.ownerDocument ?? owner.options?.ownerDocument ?? globalThis.document
    const view = document?.defaultView ?? globalThis
    const renderer = new SlideRenderer(document)
    const url = renderer.getDownloadUrl(slide) || safeMediaUrl(extractUrl(slide.src), 'download', document)
    if (!url) return

    if (owner !== ctx || owner.isOpen?.() === false) return
    const previous = request
    const controller = new (view.AbortController ?? AbortController)()
    request = controller
    const { signal } = controller
    const isCurrent = () => ctx === owner && request === controller
      && !signal.aborted && owner.isOpen?.() !== false
    /** @type {string | undefined} */
    let blobUrl
    try {
      previous?.abort()
      if (!isCurrent()) return
      const response = await view.fetch(url, { signal })
      if (!isCurrent() || !response.ok) {
        void response.body?.cancel().catch(() => {})
        if (!isCurrent()) return
        throw new Error(`Download failed with HTTP ${response.status}`)
      }
      const blob = await response.blob()
      if (!isCurrent()) return
      blobUrl = view.URL.createObjectURL(blob)

      const a = document.createElement('a')
      a.href = blobUrl
      const ext = MIME_EXT[blob.type] || ''
      a.download = 'image' + ext
      try {
        document.body.appendChild(a)
        if (isCurrent()) a.click()
      } finally {
        a.remove()
      }
    } catch (error) {
      if (isCurrent()) view.open?.(url, '_blank', 'noopener')
    } finally {
      if (request === controller) request = null
      if (blobUrl) view.URL.revokeObjectURL(blobUrl)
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
      const owner = ctx
      ctx = null
      abortRequest()
      unsubs.forEach(unsubscribe => unsubscribe())
      unsubs = []
      owner?.toolbar.remove('download')
    },

    download,
  }
}
