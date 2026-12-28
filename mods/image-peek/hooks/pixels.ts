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

/** Quadrant blocks by which quarters they fill: 1 top left, 2 top right, 4 bottom left, 8 bottom right. */
const QUADRANTS = ' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█'
/** A Raster paints at most this many color pairs at once, its neighbours' included. */
const PAIRS = 900

/** A Raster's `cells`: each cell holds 2x2 averaged pixels, drawn as a quadrant block in two colors. */
export function rasterCells(px: Pixels, { columns, rows }: Cells): string {
  const quads = shrink(px, columns * 2, rows * 2)
  const count = columns * rows
  const mask = new Uint8Array(count)
  const inks = new Float32Array(count * 6)
  for (let i = 0; i < count; i++) {
    const top = (Math.floor(i / columns) * columns * 4 + (i % columns) * 2) * 3
    const at = [top, top + 3, top + columns * 6, top + columns * 6 + 3]
    const light = at.map(a => quads[a]! * 0.3 + quads[a + 1]! * 0.59 + quads[a + 2]! * 0.11)
    const middle = (Math.max(...light) + Math.min(...light)) / 2
    const sums = [0, 0, 0, 0, 0, 0]
    let filled = 0
    at.forEach((a, q) => {
      const isInk = light[q]! > middle
      if (isInk) {
        mask[i]! |= 1 << q
        filled++
      }
      for (let c = 0; c < 3; c++) sums[(isInk ? 0 : 3) + c]! += quads[a + c]!
    })
    for (let c = 0; c < 3; c++) {
      const back = sums[3 + c]! / (4 - filled)
      inks[i * 6 + 3 + c] = back
      inks[i * 6 + c] = filled === 0 ? back : sums[c]! / filled
    }
  }
  const words = new Uint32Array(count * 3)
  // Coarser colors until the pairs fit: past the limit the terminal picks worse ones by itself.
  for (const step of [1, 4, 8, 12, 16, 24, 32, 48]) {
    const pairs = new Set<string>()
    const color = (at: number) => {
      let out = 0
      for (let c = 0; c < 3; c++) out = (out << 8) | Math.min(255, Math.round(inks[at + c]! / step) * step)
      return out
    }
    for (let i = 0; i < count; i++) {
      words[i * 3] = QUADRANTS.charCodeAt(mask[i]!)
      words[i * 3 + 1] = color(i * 6)
      words[i * 3 + 2] = color(i * 6 + 3)
      pairs.add(`${words[i * 3 + 1]} ${words[i * 3 + 2]}`)
    }
    if (pairs.size <= PAIRS) break
  }
  return toBase64(new Uint8Array(words.buffer))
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
