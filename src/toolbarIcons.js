const SVG_NS = 'http://www.w3.org/2000/svg'

/** Return a reusable factory; each button receives its own SVG in its document.
 * @param {Array<[string, Record<string, string>]>} elements
 * @param {number} [size]
 * @param {boolean} [roundJoin]
 * @returns {(document: Document) => SVGSVGElement}
 */
export function svgIcon(elements, size = 20, roundJoin = false) {
  return document => {
    const svg = document.createElementNS(SVG_NS, 'svg')
    const attrs = {
      width: String(size), height: String(size), viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', 'stroke-width': '2',
      'stroke-linecap': 'round', 'aria-hidden': 'true', focusable: 'false',
    }
    if (roundJoin) attrs['stroke-linejoin'] = 'round'
    for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value)
    for (const [tag, attributes] of elements) {
      const element = document.createElementNS(SVG_NS, tag)
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
      svg.appendChild(element)
    }
    return svg
  }
}

/** @param {unknown} icon */
export function isToolbarIcon(icon) {
  return typeof icon === 'string' || typeof icon === 'function'
}

/**
 * @param {HTMLElement} button
 * @param {import('./types.js').ToolbarIcon} icon
 * @param {() => boolean} [isCurrent]
 */
export function setToolbarIcon(button, icon, isCurrent = () => true) {
  if (typeof icon === 'string') {
    // Explicit, trusted developer markup; the host owns its CSP policy.
    if (isCurrent()) button.innerHTML = icon
    return
  }
  if (typeof icon !== 'function') throw new TypeError('Toolbar icon must be HTML or an element factory')
  const document = button.ownerDocument ?? globalThis.document
  const element = icon(document)
  if (!element || element.nodeType !== 1 || element.ownerDocument !== document || element.parentNode || element.isConnected) {
    throw new TypeError('Toolbar icon factory must return a detached element in the owning document')
  }
  if (isCurrent()) button.replaceChildren(element)
}
