/**
 * Reserve the actual layout height of one overlay-owned footer section.
 * Absolute sections can resize independently of the slide (caption wrapping,
 * configured thumbnail size, or later CSS). Keep the observer scoped to the
 * section's lifetime; layout coordinates remain unscaled during animations.
 * @param {HTMLElement} overlay
 * @param {HTMLElement} element
 * @param {string} property
 * @param {{ observe?: boolean }} [options] - A strip can reuse its own observer.
 */
export function createFooterSpace(overlay, element, property, { observe = true } = {}) {
  const style = overlay.style
  const original = style.getPropertyValue(property)
  const priority = style.getPropertyPriority(property)
  let active = true
  let written = null
  let observer = null

  const update = () => {
    if (!active || element.parentElement !== overlay) return
    const value = `${element.offsetHeight}px`
    if (style.getPropertyValue(property) !== value) style.setProperty(property, value)
    written = value
  }
  const destroy = () => {
    if (!active) return
    active = false
    observer?.disconnect()
    observer = null
    // Only retire the value this section still owns.
    if (style.getPropertyValue(property) === written) {
      if (original) style.setProperty(property, original, priority)
      else style.removeProperty(property)
    }
  }

  update()
  const Observer = overlay.ownerDocument.defaultView?.ResizeObserver
  if (observe && typeof Observer === 'function') {
    observer = new Observer(update)
    try { observer.observe(element) }
    catch (error) { destroy(); throw error }
  }
  return { update, destroy }
}
