import { Fragment, Slice, type Node as PMNode, type Mark } from '@tiptap/pm/model'
import { diffArrays } from 'diff'

/**
 * Structural diff between two ProseMirror documents.
 *
 * The result is a list of replacements, in old-document coordinates, that
 * turn the old document into the new one. Replacements are as small as we
 * can make them (a word, a list item, a paragraph), because each one becomes
 * a tracked change that a person has to review.
 */
export interface Hunk {
  from: number
  to: number
  slice: Slice
}

/** Marks that annotate the text rather than being part of what was written. */
const ANNOTATION_MARKS = new Set(['comment', 'insertion', 'deletion', 'modification'])

const HAN = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}'
/** CJK characters are one token each; other scripts tokenize by word. */
const TOKEN_RE = new RegExp(`[${HAN}]|(?:(?![${HAN}])[\\p{L}\\p{N}_])+(?:['’](?:(?![${HAN}])\\p{L})+)*|\\s+|[^\\s]`, 'gu')

function marksKey(marks: readonly Mark[]): string {
  const parts: string[] = []
  for (const m of marks) if (!ANNOTATION_MARKS.has(m.type.name)) parts.push(m.type.name + JSON.stringify(m.attrs))
  return parts.length ? parts.sort().join('+') : ''
}

interface Segment {
  text: string | null
  node: PMNode
  mk: string
  from: number
  to: number
}

/** Inline content with adjacent text merged when it differs only by annotations. */
function segments(block: PMNode): Segment[] {
  const out: Segment[] = []
  block.forEach((child, offset) => {
    const mk = marksKey(child.marks)
    const last = out[out.length - 1]
    if (child.isText) {
      if (last && last.text !== null && last.mk === mk) {
        last.text += child.text!
        last.to = offset + child.nodeSize
      } else out.push({ text: child.text!, node: child, mk, from: offset, to: offset + child.nodeSize })
    } else {
      out.push({ text: null, node: child, mk, from: offset, to: offset + child.nodeSize })
    }
  })
  return out
}

/** A column's width is not in the Markdown, so it is no difference. */
const attrsKey = (node: PMNode) => JSON.stringify(node.attrs, (k, v) => (k === 'colwidth' ? undefined : v))

const keyCache = new WeakMap<PMNode, string>()

/** Identity of a node's content, ignoring annotations. */
export function nodeKey(node: PMNode): string {
  let key = keyCache.get(node)
  if (key !== undefined) return key
  key = node.type.name + attrsKey(node) + '['
  if (node.inlineContent) {
    for (const s of segments(node)) key += s.text !== null ? `${JSON.stringify(s.text)}{${s.mk}}` : nodeKey(s.node) + `{${s.mk}}`
  } else {
    node.forEach((c) => (key += nodeKey(c) + ','))
  }
  key += ']'
  keyCache.set(node, key)
  return key
}

interface Token {
  key: string
  from: number
  to: number
  space: boolean
}

function tokenize(block: PMNode): Token[] {
  const out: Token[] = []
  for (const s of segments(block)) {
    if (s.text === null) {
      out.push({ key: '\u0002' + nodeKey(s.node) + s.mk, from: s.from, to: s.to, space: false })
      continue
    }
    for (const m of s.text.matchAll(TOKEN_RE)) {
      const from = s.from + m.index!
      out.push({ key: m[0] + '\u0001' + s.mk, from, to: from + m[0].length, space: /^\s+$/.test(m[0]) })
    }
  }
  return out
}

const wordCache = new WeakMap<PMNode, Map<string, number>>()
function wordBag(node: PMNode): Map<string, number> {
  let bag = wordCache.get(node)
  if (bag) return bag
  bag = new Map()
  for (const m of node.textContent.toLowerCase().matchAll(TOKEN_RE)) {
    if (/^\s+$/.test(m[0])) continue
    bag.set(m[0], (bag.get(m[0]) || 0) + 1)
  }
  wordCache.set(node, bag)
  return bag
}

function sameShape(a: PMNode, b: PMNode): boolean {
  if (a.childCount !== b.childCount) return false
  for (let i = 0; i < a.childCount; i++) if (a.child(i).childCount !== b.child(i).childCount) return false
  return true
}

/** Tables known to be the same one, whatever they say now. */
let known = new Map<PMNode, PMNode>()

/** 0 = unrelated, 1 = same words. Only nodes of the same kind are comparable. */
function similarity(a: PMNode, b: PMNode): number {
  if (a.type !== b.type || attrsKey(a) !== attrsKey(b)) return 0
  if (a.isLeaf || a.isAtom) return 0
  // A table is only edited in place when its grid is unchanged.
  if (a.type.name === 'table' && !sameShape(a, b)) return 0
  if (known.has(a)) return known.get(a) === b ? 1 : 0
  // One with the same headings is the same table, whatever became of its numbers.
  if (a.type.name === 'table' && a.child(0).textContent.trim() && nodeKey(a.child(0)) === nodeKey(b.child(0))) return 1
  const x = wordBag(a)
  const y = wordBag(b)
  let nx = 0
  let ny = 0
  let common = 0
  for (const v of x.values()) nx += v
  for (const [k, v] of y) {
    ny += v
    common += Math.min(v, x.get(k) || 0)
  }
  if (nx + ny === 0) return 1
  return (2 * common) / (nx + ny)
}

const PAIR_THRESHOLD = 0.34

type Op = { i: number; j: number } | { i: number; j?: undefined } | { i?: undefined; j: number }

/** Pair up the old and new nodes of a changed run so related ones are edited in place. */
function align(a: PMNode[], b: PMNode[]): Op[] {
  const n = a.length
  const m = b.length
  const ops: Op[] = []
  if (n * m > 40000) {
    const k = Math.min(n, m)
    for (let i = 0; i < k; i++) {
      if (similarity(a[i], b[i]) >= PAIR_THRESHOLD) ops.push({ i, j: i })
      else ops.push({ i }, { j: i })
    }
    for (let i = k; i < n; i++) ops.push({ i })
    for (let j = k; j < m; j++) ops.push({ j })
    return ops
  }
  const sim: number[] = new Array(n * m)
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) sim[i * m + j] = similarity(a[i], b[j])
  const w = m + 1
  const dp = new Float64Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      let best = Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
      const s = sim[i * m + j]
      if (s >= PAIR_THRESHOLD) best = Math.max(best, dp[(i + 1) * w + j + 1] + s + 0.01)
      dp[i * w + j] = best
    }
  let i = 0
  let j = 0
  while (i < n && j < m) {
    const s = sim[i * m + j]
    if (s >= PAIR_THRESHOLD && dp[i * w + j] === dp[(i + 1) * w + j + 1] + s + 0.01) ops.push({ i: i++, j: j++ })
    else if (dp[i * w + j] === dp[(i + 1) * w + j]) ops.push({ i: i++ })
    else ops.push({ j: j++ })
  }
  while (i < n) ops.push({ i: i++ })
  while (j < m) ops.push({ j: j++ })
  return ops
}

function diffInline(oldBlock: PMNode, newBlock: PMNode, start: number, out: Hunk[]) {
  const A = tokenize(oldBlock)
  const B = tokenize(newBlock)
  const parts = diffArrays(
    A.map((t) => t.key),
    B.map((t) => t.key),
  )
  let changes: { a0: number; a1: number; b0: number; b1: number }[] = []
  let ia = 0
  let ib = 0
  let open: (typeof changes)[number] | null = null
  for (const part of parts) {
    const count = part.count ?? part.value.length
    if (!part.added && !part.removed) {
      open = null
      ia += count
      ib += count
      continue
    }
    if (!open) changes.push((open = { a0: ia, a1: ia, b0: ib, b1: ib }))
    if (part.removed) open.a1 = ia += count
    else open.b1 = ib += count
  }
  if (!changes.length) return

  // Changes separated by a single space read better as one change:
  // "quick brown" → "fast red" rather than two separate replacements.
  const merged: typeof changes = []
  for (const c of changes) {
    const prev = merged[merged.length - 1]
    if (prev && c.a0 - prev.a1 === 1 && A[prev.a1].space && c.b0 - prev.b1 === 1) {
      prev.a1 = c.a1
      prev.b1 = c.b1
    } else merged.push({ ...c })
  }
  changes = merged

  // When most of the block changed, word-by-word tracking is noise.
  const changed = changes.reduce((n, c) => n + (c.a1 - c.a0) + (c.b1 - c.b0), 0)
  if (changes.length > 2 && changed / (A.length + B.length) > 0.6) {
    const first = changes[0]
    const last = changes[changes.length - 1]
    changes = [{ a0: first.a0, a1: last.a1, b0: first.b0, b1: last.b1 }]
  }

  const offset = (T: Token[], idx: number, size: number) => (idx < T.length ? T[idx].from : size)
  for (const c of changes) {
    const aFrom = offset(A, c.a0, oldBlock.content.size)
    const aTo = c.a1 > c.a0 ? A[c.a1 - 1].to : aFrom
    const bFrom = offset(B, c.b0, newBlock.content.size)
    const bTo = c.b1 > c.b0 ? B[c.b1 - 1].to : bFrom
    out.push({
      from: start + aFrom,
      to: start + aTo,
      slice: bTo > bFrom ? newBlock.slice(bFrom, bTo) : Slice.empty,
    })
  }
}

function children(node: PMNode): PMNode[] {
  const out: PMNode[] = []
  node.forEach((c) => out.push(c))
  return out
}

/** In a table each cell is compared with the one in its place. A row or cell is never taken out for another. */
function inPlace(a: PMNode, b: PMNode): boolean {
  const role = a.type.spec.tableRole
  if (!role || a.childCount !== b.childCount || (role === 'table' && !sameShape(a, b))) return false
  if (role !== 'table' && role !== 'row' && a.childCount !== 1) return false
  for (let i = 0; i < a.childCount; i++) if (a.child(i).type !== b.child(i).type || attrsKey(a.child(i)) !== attrsKey(b.child(i))) return false
  return true
}

function diffChildren(oldParent: PMNode, newParent: PMNode, start: number, out: Hunk[]) {
  const a = children(oldParent)
  const b = children(newParent)
  const pos: number[] = []
  let p = start
  for (const n of a) {
    pos.push(p)
    p += n.nodeSize
  }
  pos.push(p)

  const within = (i: number, j: number) => (a[i].inlineContent ? diffInline(a[i], b[j], pos[i] + 1, out) : diffChildren(a[i], b[j], pos[i] + 1, out))
  if (inPlace(oldParent, newParent)) {
    for (let i = 0; i < a.length; i++) if (nodeKey(a[i]) !== nodeKey(b[i])) within(i, i)
    return
  }

  const flush = (i0: number, i1: number, j0: number, j1: number) => {
    if (i0 === i1 && j0 === j1) return
    const ops = align(a.slice(i0, i1), b.slice(j0, j1))
    let dels: number[] = []
    let ins: PMNode[] = []
    const emit = (at: number) => {
      if (!dels.length && !ins.length) return
      const from = dels.length ? pos[dels[0]] : at
      const to = dels.length ? pos[dels[dels.length - 1] + 1] : at
      out.push({ from, to, slice: ins.length ? new Slice(Fragment.from(ins), 0, 0) : Slice.empty })
      dels = []
      ins = []
    }
    for (const op of ops) {
      if (op.i !== undefined && op.j !== undefined) {
        const i = i0 + op.i
        emit(pos[i])
        within(i, j0 + op.j)
      } else if (op.i !== undefined) dels.push(i0 + op.i)
      else ins.push(b[j0 + op.j!])
    }
    emit(pos[i1])
  }

  const parts = diffArrays(a.map(nodeKey), b.map(nodeKey))
  let i = 0
  let j = 0
  let run: [number, number] | null = null
  for (const part of parts) {
    const count = part.count ?? part.value.length
    if (!part.added && !part.removed) {
      if (run) flush(run[0], i, run[1], j)
      run = null
      i += count
      j += count
      continue
    }
    if (!run) run = [i, j]
    if (part.removed) i += count
    else j += count
  }
  if (run) flush(run[0], i, run[1], j)
}

export function diffDocs(oldDoc: PMNode, newDoc: PMNode, tables = new Map<PMNode, PMNode>()): Hunk[] {
  known = tables
  const out: Hunk[] = []
  diffChildren(oldDoc, newDoc, 0, out)
  return out.sort((x, y) => x.from - y.from)
}
