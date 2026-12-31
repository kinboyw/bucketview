export interface FoldedDirectoryHint {
  readonly baseObjectName: string
  readonly tailText: string
  readonly targetPrefix: string
  readonly depth: number
}

export interface SafeTriangleOrigin {
  readonly x: number
  readonly y: number
}

export interface SafeTriangleSubmenuEdge {
  readonly top: number
  readonly bottom: number
  readonly x: number
}

export interface PopoverPlacement {
  readonly x: number
  readonly y: number
  readonly rightOffset: number
  readonly bottomOffset: number
  readonly bounceLeft: boolean
  readonly bounceUp: boolean
}

export const CHAIN_FOLD_MAX_ITEMS = 40
export const CHAIN_FOLD_MAX_DEPTH = 6
export const CHAIN_FOLD_CONCURRENCY = 2

/** Geometric pointer-triangle guard preventing sibling menu switching during diagonal travel to submenu. */
export function isInSafeTriangle(
  origin: SafeTriangleOrigin | null,
  submenuEdge: SafeTriangleSubmenuEdge | null,
  mx: number,
  my: number,
): boolean {
  if (!origin || !submenuEdge) return false
  const { x: ox, y: oy } = origin
  const { top: bt, bottom: bb, x: bx } = submenuEdge
  const cross = (ax: number, ay: number, bx2: number, by2: number, px: number, py: number) =>
    (bx2 - ax) * (py - ay) - (by2 - ay) * (px - ax)
  const s1 = cross(ox, oy, bx, bt, mx, my)
  const s2 = cross(bx, bt, bx, bb, mx, my)
  const s3 = cross(bx, bb, ox, oy, mx, my)
  const hasNeg = s1 < 0 || s2 < 0 || s3 < 0
  const hasPos = s1 > 0 || s2 > 0 || s3 > 0
  return !(hasNeg && hasPos)
}

/** Computes viewport-clamped cascaded submenu coordinates with horizontal/vertical edge flipping. */
export function computeSubmenuPlacement(
  anchor: { left: number; right: number; top: number; bottom: number },
  viewportWidth: number,
  viewportHeight: number,
  forceBounceLeft = false,
  minWidth = 220,
  maxHeight = 300,
  gap = 4,
): PopoverPlacement {
  const rightSpace = viewportWidth - anchor.right
  const bounceLeft = forceBounceLeft || rightSpace < minWidth + gap
  const x = bounceLeft ? 0 : Math.max(8, Math.min(viewportWidth - minWidth - 8, anchor.right + gap))
  const rightOffset = bounceLeft ? Math.max(8, viewportWidth - anchor.left + gap) : 0
  const bottomSpace = viewportHeight - anchor.top
  const bounceUp = bottomSpace < maxHeight && anchor.bottom > maxHeight
  const y = bounceUp ? 0 : Math.max(8, Math.min(viewportHeight - maxHeight - 8, anchor.top))
  const bottomOffset = bounceUp ? Math.max(8, viewportHeight - anchor.bottom) : 0
  return { x, y, rightOffset, bottomOffset, bounceLeft, bounceUp }
}
