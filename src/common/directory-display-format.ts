export interface FormattedDirectoryName {
  readonly anchorPrefix: string
  readonly collapsed: boolean
  readonly contextBefore: string
  readonly highlightSegment: string
  readonly tailSuffix: string
  readonly fullText: string
}

function commonPrefixLength(first: string, second: string): number {
  const limit = Math.min(first.length, second.length)
  let index = 0
  while (index < limit && first.charCodeAt(index) === second.charCodeAt(index)) {
    index += 1
  }
  return index
}

function uncollapsedPlain(name: string): FormattedDirectoryName {
  return {
    anchorPrefix: name,
    collapsed: false,
    contextBefore: '',
    highlightSegment: '',
    tailSuffix: '',
    fullText: name,
  }
}

function formatUnclusteredLong(name: string, budgetChars: number): FormattedDirectoryName {
  const usable = Math.max(8, budgetChars - 1)
  const headLen = Math.ceil(usable * 0.65)
  const tailLen = Math.max(3, usable - headLen)
  return {
    anchorPrefix: name.slice(0, headLen),
    collapsed: true,
    contextBefore: '',
    highlightSegment: '',
    tailSuffix: name.slice(name.length - tailLen),
    fullText: name,
  }
}

/**
 * Formats sibling directory names using sorted local-neighbor prefix clustering so one unrelated short
 * name never collapses common prefixes across long sibling groups, keeping divergent chars focused.
 */
export function formatSiblingDirectoryNames(
  names: readonly string[],
  budgetChars = 28,
): ReadonlyMap<string, FormattedDirectoryName> {
  const budget = Math.max(14, Math.floor(budgetChars))
  const unique = [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const out = new Map<string, FormattedDirectoryName>()

  for (let i = 0; i < unique.length; i += 1) {
    const name = unique[i]
    const prev = i > 0 ? unique[i - 1] : ''
    const next = i + 1 < unique.length ? unique[i + 1] : ''
    const sharedLeft = prev ? commonPrefixLength(prev, name) : 0
    const sharedRight = next ? commonPrefixLength(name, next) : 0
    const localShared = Math.max(sharedLeft, sharedRight)

    if (localShared < 6) {
      out.set(name, name.length <= budget ? uncollapsedPlain(name) : formatUnclusteredLong(name, budget))
      continue
    }

    const prefix = name.slice(0, localShared)
    let minDistinctEnd = localShared + 1
    for (let j = i - 1; j >= 0 && unique[j].startsWith(prefix); j -= 1) {
      const diff = commonPrefixLength(unique[j], name) + 1
      if (diff > minDistinctEnd) minDistinctEnd = diff
    }
    for (let j = i + 1; j < unique.length && unique[j].startsWith(prefix); j += 1) {
      const diff = commonPrefixLength(name, unique[j]) + 1
      if (diff > minDistinctEnd) minDistinctEnd = diff
    }

    const divergeStart = Math.min(localShared, name.length)
    const highlightEnd = Math.min(name.length, Math.max(divergeStart + 1, minDistinctEnd + 2))

    if (name.length <= budget) {
      if (divergeStart >= name.length) {
        out.set(name, uncollapsedPlain(name))
      } else {
        out.set(name, {
          anchorPrefix: name.slice(0, divergeStart),
          collapsed: false,
          contextBefore: '',
          highlightSegment: name.slice(divergeStart, highlightEnd),
          tailSuffix: name.slice(highlightEnd),
          fullText: name,
        })
      }
      continue
    }

    if (divergeStart < 8) {
      const headBudget = Math.max(divergeStart + 3, Math.ceil((budget - 1) * 0.65))
      const clampedHighlightEnd = Math.min(highlightEnd, headBudget)
      const tailRoom = Math.max(3, budget - clampedHighlightEnd - 1)
      out.set(name, {
        anchorPrefix: name.slice(0, divergeStart),
        collapsed: true,
        contextBefore: '',
        highlightSegment: name.slice(divergeStart, clampedHighlightEnd),
        tailSuffix: name.slice(name.length - tailRoom),
        fullText: name,
      })
      continue
    }

    const anchorLen = Math.min(8, Math.max(6, Math.floor(budget * 0.35)))
    const contextBeforeLen = Math.min(2, Math.max(0, divergeStart - anchorLen))
    const focusStart = divergeStart - contextBeforeLen
    if (focusStart <= anchorLen + 1) {
      const headEnd = Math.min(highlightEnd, budget - 4)
      const tailRoom = Math.max(2, budget - headEnd - 1)
      out.set(name, {
        anchorPrefix: name.slice(0, divergeStart),
        collapsed: true,
        contextBefore: '',
        highlightSegment: name.slice(divergeStart, headEnd),
        tailSuffix: name.slice(name.length - tailRoom),
        fullText: name,
      })
      continue
    }

    const contextBefore = name.slice(focusStart, divergeStart)
    const highlightRoom = Math.max(2, budget - anchorLen - 1 - contextBefore.length)
    const boundedHighlightEnd = Math.min(highlightEnd, divergeStart + highlightRoom)
    const highlightSegment = name.slice(divergeStart, boundedHighlightEnd)
    const remain = Math.max(0, budget - anchorLen - 1 - contextBefore.length - highlightSegment.length)

    let tailSuffix = ''
    if (boundedHighlightEnd < name.length) {
      const restLen = name.length - boundedHighlightEnd
      if (restLen <= remain) {
        tailSuffix = name.slice(boundedHighlightEnd)
      } else if (remain >= 2) {
        tailSuffix = `${name.slice(boundedHighlightEnd, boundedHighlightEnd + remain - 1)}…`
      } else {
        tailSuffix = '…'
      }
    }

    out.set(name, {
      anchorPrefix: name.slice(0, anchorLen),
      collapsed: true,
      contextBefore,
      highlightSegment,
      tailSuffix,
      fullText: name,
    })
  }

  return out
}
