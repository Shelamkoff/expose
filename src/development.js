// Keep the CSS asset address when a dev server prebundles the JS entry.
import stylesheet from '../styles/expose.css?url'

export * from './index.js'
export const exposeStylesUrl = new URL(stylesheet, import.meta.url).href
