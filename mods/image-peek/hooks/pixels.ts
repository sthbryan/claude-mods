/** Pictures as terminal cells: no `$` here. */

export type Pixels = { width: number; height: number; rgb: Uint8Array }
export type Size = { width: number; height: number }
export type Cells = { columns: number; rows: number }

// The environment has both; the library `claude plugin validate` checks against doesn't list them yet.
export const fromBase64 = (text: string): Uint8Array =>
  (Uint8Array as unknown as { fromBase64(text: string): Uint8Array }).fromBase64(text)
const toBase64 = (bytes: Uint8Array): string => (bytes as unknown as { toBase64(): string }).toBase64()

/** The distinct image numbers a text names, in order. */
export function numbersIn(text: string): number[] {
  return [...new Set([...text.matchAll(/\[Image #(\d+)\]/g)].map(m => Number(m[1])))]
}

/** An uncompressed 24 or 32-bit BMP, as sips writes it; null for anything else. */
export function parseBmp(bytes: Uint8Array): Pixels | null {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const start = view.getUint32(10, true)
  const width = view.getInt32(18, true)
  const signed = view.getInt32(22, true)
  const height = Math.abs(signed)
  const step = view.getUint16(28, true) / 8
  if ((step !== 3 && step !== 4) || width <= 0 || height === 0) return null
  const stride = Math.ceil((width * step) / 4) * 4
  if (bytes.length < start + stride * height) return null
  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    // A positive height stores the bottom row first.
    let from = start + stride * (signed < 0 ? y : height - 1 - y)
    let to = y * width * 3
    for (let x = 0; x < width; x++, from += step, to += 3) {
      rgb[to] = bytes[from + 2]!
      rgb[to + 1] = bytes[from + 1]!
      rgb[to + 2] = bytes[from]!
    }
  }
  return { width, height, rgb }
}

/** The largest box within `max` that keeps the picture's shape. `cell` is a cell's height over its width. */
export function fit(size: Size, max: Cells, cell = 2): Cells {
  const perRow = (size.width / size.height) * cell
  const rows = Math.min(max.rows, max.columns / perRow)
  return {
    columns: Math.max(1, Math.min(max.columns, Math.round(rows * perRow))),
    rows: Math.max(1, Math.min(max.rows, Math.round(rows))),
  }
}

/** Samples a side in a cell: as fine as the thinnest block. */
const FINE = 8
/** Blocks the terminal draws edge to edge, and the samples each one fills. Swapped colors give the rest. */
const BLOCKS: { code: number; filled: number[] }[] = [
  ...[...'▘▝▀▖▌▞▛'].map((char, i) => block(char, (x, y) => (((i + 1) >> ((y >> 2) * 2 + (x >> 2))) & 1) === 1)),
  ...[...'▁▂▃▅▆▇'].map(char => block(char, (_, y) => y >= FINE - (char.charCodeAt(0) - 0x2580))),
  ...[...'▏▎▍▋▊▉'].map(char => block(char, x => x < 0x2590 - char.charCodeAt(0))),
]
function block(char: string, isFilled: (x: number, y: number) => boolean) {
  const filled = []
  for (let i = 0; i < FINE * FINE; i++) if (isFilled(i % FINE, Math.floor(i / FINE))) filled.push(i)
  return { code: char.charCodeAt(0), filled }
}
/** The terminal paints 1024 color pairs at once, those of everything else on screen included. */
const PAIRS = 900

/** A Raster's `cells`: each cell takes the block and the two colors that come closest to its pixels. */
export function rasterCells(px: Pixels, { columns, rows }: Cells, pairs = PAIRS): string {
  const wide = columns * FINE
  const fine = shrink(px, wide, rows * FINE)
  const count = columns * rows
  const words = new Uint32Array(count * 3)
  const inks = new Float32Array(count * 6)
  const cell = new Float32Array(FINE * FINE * 3)
  for (let i = 0; i < count; i++) {
    const start = (Math.floor(i / columns) * wide * FINE + (i % columns) * FINE) * 3
    let [r, g, b] = [0, 0, 0]
    for (let s = 0; s < FINE * FINE; s++) {
      const from = start + (Math.floor(s / FINE) * wide + (s % FINE)) * 3
      r += cell[s * 3] = fine[from]!
      g += cell[s * 3 + 1] = fine[from + 1]!
      b += cell[s * 3 + 2] = fine[from + 2]!
    }
    const all = FINE * FINE
    // The least squared error is the largest sum of each side's total squared over its size.
    let best = (r * r + g * g + b * b) / all + 1
    words[i * 3] = 0x20
    inks.set([r / all, g / all, b / all, r / all, g / all, b / all], i * 6)
    for (const { code, filled } of BLOCKS) {
      let [fr, fg, fb] = [0, 0, 0]
      for (const s of filled) {
        fr += cell[s * 3]!
        fg += cell[s * 3 + 1]!
        fb += cell[s * 3 + 2]!
      }
      const [n, rest] = [filled.length, all - filled.length]
      const score = (fr * fr + fg * fg + fb * fb) / n + ((r - fr) ** 2 + (g - fg) ** 2 + (b - fb) ** 2) / rest
      if (score <= best) continue
      best = score
      words[i * 3] = code
      inks.set([fr / n, fg / n, fb / n, (r - fr) / rest, (g - fg) / rest, (b - fb) / rest], i * 6)
    }
  }
  for (const group of groupsOf(inks, count, pairs)) {
    const mean = [0, 0, 0, 0, 0, 0].map((_, c) => {
      let sum = 0
      for (const i of group) sum += inks[i * 6 + c]!
      return Math.min(255, Math.round(sum / group.length))
    })
    const front = (mean[0]! << 16) | (mean[1]! << 8) | mean[2]!
    const back = (mean[3]! << 16) | (mean[4]! << 8) | mean[5]!
    for (const i of group) {
      words[i * 3 + 1] = front
      words[i * 3 + 2] = back
    }
  }
  return toBase64(new Uint8Array(words.buffer))
}

/** The cells in at most `most` groups of near color pairs: the widest group is halved until they are enough. */
function groupsOf(inks: Float32Array, count: number, most: number): number[][] {
  const measured = (cells: number[]) => {
    let [axis, spread] = [0, 0]
    for (let c = 0; c < 6; c++) {
      let [sum, squares] = [0, 0]
      for (const i of cells) {
        const v = inks[i * 6 + c]!
        sum += v
        squares += v * v
      }
      const own = squares - (sum * sum) / cells.length
      if (own > spread) [axis, spread] = [c, own]
    }
    return { cells, axis, spread }
  }
  const groups = [measured(Array.from({ length: count }, (_, i) => i))]
  while (groups.length < most) {
    let widest = 0
    for (let g = 1; g < groups.length; g++) if (groups[g]!.spread > groups[widest]!.spread) widest = g
    const { cells, axis, spread } = groups[widest]!
    if (spread < 1) break
    let middle = 0
    for (const i of cells) middle += inks[i * 6 + axis]! / cells.length
    const low = cells.filter(i => inks[i * 6 + axis]! <= middle)
    const high = cells.filter(i => inks[i * 6 + axis]! > middle)
    if (low.length === 0 || high.length === 0) break
    groups[widest] = measured(low)
    groups.push(measured(high))
  }
  return groups.map(g => g.cells)
}

/** Averages the picture down (or repeats it up) to `width` x `height` RGB values. */
function shrink(px: Pixels, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * px.height) / height)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * px.height) / height))
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * px.width) / width)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * px.width) / width))
      const to = (y * width + x) * 3
      const area = (x1 - x0) * (y1 - y0)
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const from = (sy * px.width + sx) * 3
          for (let c = 0; c < 3; c++) out[to + c]! += px.rgb[from + c]! / area
        }
      }
    }
  }
  return out
}

/** "3 min", "2 h", "4 d": how long ago, for a thumbnail's label. */
export function ago(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`
}
