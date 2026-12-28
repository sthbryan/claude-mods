import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { ago, fit, fromBase64, numbersIn, parseBmp, rasterCells } from '../hooks/pixels'

const NOW = 1_800_000_000_000
const UUID = '1abd5792-4fec-4118-89fc-4d99dff63e13'
// Drawn under the row's uuid with its last group replaced by the block's number.
const DRAWN = '1abd5792-4fec-4118-89fc-000000000000'

/** A `width` x `height` BMP whose left half is red and right half blue. */
function bmp(width: number, height: number, bits: 24 | 32, isTopDown: boolean): Uint8Array {
  const step = bits / 8
  const stride = Math.ceil((width * step) / 4) * 4
  const bytes = new Uint8Array(54 + stride * height)
  const view = new DataView(bytes.buffer)
  bytes.set([0x42, 0x4d])
  view.setUint32(10, 54, true)
  view.setInt32(18, width, true)
  view.setInt32(22, isTopDown ? -height : height, true)
  view.setUint16(28, bits, true)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) bytes[54 + y * stride + x * step + (x < width / 2 ? 2 : 0)] = 255
  return bytes
}
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

test('the tags of a text, each once', () => {
  expect(numbersIn('a [Image #2] b [Image #10][Image #2] [Image #x]')).toEqual([2, 10])
})

test('a BMP of either depth and direction', () => {
  for (const bits of [24, 32] as const) {
    for (const isTopDown of [true, false]) {
      const px = parseBmp(bmp(6, 2, bits, isTopDown))
      expect([px?.width, px?.height]).toEqual([6, 2])
      expect([...px!.rgb.slice(0, 3)]).toEqual([255, 0, 0])
      expect([...px!.rgb.slice(15, 18)]).toEqual([0, 0, 255])
    }
  }
  expect(parseBmp(new Uint8Array(80))).toBe(null)
  expect(parseBmp(bmp(6, 2, 24, true).slice(0, 60))).toBe(null)
})

test('a picture keeps its shape within the room', () => {
  expect(fit({ width: 1920, height: 1080 }, { columns: 200, rows: 9 })).toEqual({ columns: 32, rows: 9 })
  expect(fit({ width: 1920, height: 1080 }, { columns: 20, rows: 40 })).toEqual({ columns: 20, rows: 6 })
  expect(fit({ width: 10, height: 9000 }, { columns: 20, rows: 9 })).toEqual({ columns: 1, rows: 9 })
})

test('a cell splits where the colors do', () => {
  // Three pixels a side: the middle cell of three holds the edge between them.
  const cells = fromBase64(rasterCells(parseBmp(bmp(6, 2, 24, true))!, { columns: 3, rows: 1 }))
  const words = new Uint32Array(cells.buffer, cells.byteOffset, 9)
  expect(words[1]).toBe(0xff0000)
  expect(String.fromCharCode(words[3]!)).toBe('▌')
  expect([words[4], words[5]]).toEqual([0xff0000, 0x0000ff])
})

test('a thin line keeps its own block', () => {
  // One cell, 8 pixels a side: the bottom row is red.
  const rgb = new Uint8Array(8 * 8 * 3)
  for (let x = 0; x < 8; x++) rgb[(7 * 8 + x) * 3] = 255
  const cells = fromBase64(rasterCells({ width: 8, height: 8, rgb }, { columns: 1, rows: 1 }))
  const words = new Uint32Array(cells.buffer, cells.byteOffset, 3)
  expect([String.fromCharCode(words[0]!), words[1], words[2]]).toEqual(['▁', 0xff0000, 0])
})

test('more colors than the terminal takes become the nearest ones', () => {
  const rgb = Uint8Array.from({ length: 64 * 64 * 3 }, (_, i) => (i * 7919) % 256)
  const cells = fromBase64(rasterCells({ width: 64, height: 64, rgb }, { columns: 32, rows: 32 }, 50))
  const words = new Uint32Array(cells.buffer, cells.byteOffset, 32 * 32 * 3)
  const pairs = new Set<string>()
  for (let i = 0; i < words.length; i += 3) pairs.add(`${words[i + 1]} ${words[i + 2]}`)
  expect(pairs.size).toBeLessThanOrEqual(50)
  expect(pairs.size).toBeGreaterThan(40)
})

test('how long ago', () => {
  expect([ago(5_000), ago(12 * 60_000), ago(3 * 3_600_000), ago(72 * 3_600_000)]).toEqual(['1 min', '12 min', '3 h', '3 d'])
})

/** Stands for the engine and the commands: one pasted image, and one sent message that carries it. */
function engine(on: On, { text = '', sent = {} as Record<string, number> } = {}) {
  mock.store(on, { sent })
  mock.clock(on, { now: NOW })
  mock.env(on, {})
  const picture = { base64: base64(bmp(8, 4, 24, true)) }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'sid' }))
  on('session.info', () => ({ value: { transcriptPath: '/t.jsonl' } as never }))
  on('prompt.read', () => ({ value: { text, cursor: 0 } }))
  on('state.get', { plugin: 'engine' }, () => ({ value: { value: undefined, version: 1 } }) as never)
  on('fs.list', (_, e) => ({
    value: e.path.endsWith('/images')
      ? [{ name: '1.png', kind: 'file', size: 9, mtimeMs: 1, isLink: false }]
      : [{ name: '-work', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }],
  }))
  on('fs.read', () => ({ value: picture }))
  on('fs.write', () => ({ value: undefined }) as never)
  on('fs.copy', () => ({ value: undefined }))
  on('fs.remove', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const [command = '', ...args] = e.argv
    const stdout = command.endsWith('id')
      ? '501\n'
      : command.endsWith('cksum')
        ? `77 9 ${args[0]}\n`
        : args.includes('index')
          ? `${UUID} 0 100 1\n@ 100\n`
          : args.includes('extract')
            ? '1\n'
            : args.includes('-g')
              ? 'pixelWidth: 1920\n  pixelHeight: 1080\n'
              : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

const VIEWPORT = { columns: 120, rows: 40, isFullscreen: true }
const BAND = {
  plugin: 'image-peek',
  surface: 'terminal',
  component: 'AbovePrompt',
  viewport: VIEWPORT,
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 18, bodyColumns: 115, scroll: { offset: 0, bodyRows: 18 }, view: {} },
} as const
const message = (text: string, isFullscreen: boolean) =>
  ({
    plugin: 'image-peek',
    surface: 'terminal',
    component: 'UserMessage',
    requestId: DRAWN,
    viewport: { ...VIEWPORT, isFullscreen },
    props: { text, origin: { kind: 'composer' }, isExpanded: false },
  }) as const

test('the draft shows its image, and says when it was already sent', async ($, on) => {
  engine(on, { text: 'look [Image #1]', sent: { '77-9': NOW - 12 * 60_000 } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect((await ui.find({ type: 'Button' }))?.text).toMatch('#1 1920×1080')
  expect(await ui.find({ type: 'Text', text: /sent 12 min ago/ })).toBeDefined()
  await ui.unmount()
})

test('an empty draft leaves the band alone', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('a sent message carries its image, on the main screen too', async ($, on) => {
  engine(on)
  for (const isFullscreen of [true, false]) {
    const ui = await $.ui.mount(message('look [Image #1]', isFullscreen))
    expect(await ui.find({ type: 'Raster' })).toBeDefined()
    expect((await ui.find({ type: 'Button', key: `${DRAWN}-0` })) !== undefined).toBe(isFullscreen)
    await ui.unmount()
  }
})

test('a message with no image is the engine\'s', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount(message('look', true))
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  await ui.unmount()
})
