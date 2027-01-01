import type { SlideData } from './types.js'

export interface ThumbnailsCallbacks {
  goTo(index: number): void | Promise<void>
  onResize?(): void
}

export interface ThumbnailsOptions {
  thumbnailWidth?: number
  thumbnailHeight?: number
  ownerDocument?: Document
}

export class Thumbnails {
  constructor(callbacks: ThumbnailsCallbacks, options: ThumbnailsOptions)
  get element(): HTMLElement
  build(slides: SlideData[]): void
  setActive(index: number, options?: { preserveFocus?: boolean }): void
  destroy(): void
}
