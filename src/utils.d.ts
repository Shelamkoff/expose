export function clamp(value: number, min: number, max: number): number
export function lockBodyScroll(ownerDocument?: Document): void
export function unlockBodyScroll(ownerDocument?: Document): void
export function safeMediaUrl(value: unknown, kind: 'image' | 'video' | 'iframe' | 'download', ownerDocument?: Document): string | null
export function safeImageSrcset(value: unknown): string | null
export function detectType(url: string, ownerDocument?: Document): 'image' | 'video' | 'iframe'
export function extractUrl(src: import('./types.js').SlideSource): string | null
export function resolveType(src: import('./types.js').SlideSource, ownerDocument?: Document): import('./types.js').SlideType
