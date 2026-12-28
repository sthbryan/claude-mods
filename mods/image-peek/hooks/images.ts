/** Where the pasted images are, and their pixels. */
import type { EngineInterface } from 'claude-code'

import type { Shot } from '../types'
import { fromBase64, parseBmp } from './pixels'
import type { Pixels } from './pixels'

/** `file` is a private copy of the picture while it is remembered, to make a PNG from. */
type Held = { shot: Omit<Shot, 'n'>; pixels: Pixels; file: string; pngs: Map<number, string> }

/** The newest pictures drawn; an older one is read again when it is needed. */
const HELD = 24
/** The longest side kept to make blocks from: about six pixels to a column of the widest preview. */
const PIXELS = 960
const held = new Map<string, Held>()

export const pixelsOf = (key: string): Pixels | undefined => held.get(key)?.pixels

let root: Promise<string> | undefined
/** Claude Code's temp folder, `/tmp/claude-<uid>`. */
function tempRoot($: EngineInterface): Promise<string> {
  root ??= Promise.all([$.env.get('CLAUDE_CODE_TMPDIR'), $.process.run(['/usr/bin/id', '-u'])]).then(
    ([base, id]) => `${(base ?? '/tmp').replace(/\/+$/, '')}/claude-${id.stdout.trim()}`,
  )
  return root
}

let folder: Promise<string> | undefined
/** This run's working folder: in the temp folder, so a crash leaves nothing for good. */
function workDir($: EngineInterface): Promise<string> {
  folder ??= Promise.all([tempRoot($), $.clock.now()]).then(([base, now]) => `${base}/image-peek/${now}`)
  return folder
}

let copies = 0
/** Reads the image at `source` once: its checksum is its key, so equal images share one. */
async function hold($: EngineInterface, source: string): Promise<Omit<Shot, 'n'> | null> {
  const sum = await $.process.run(['/usr/bin/cksum', source])
  if (sum.exitCode !== 0) return null
  const key = sum.stdout.split(' ').slice(0, 2).join('-')
  const known = held.get(key)
  if (known) {
    held.delete(key)
    held.set(key, known)
    return known.shot
  }
  const file = `${await workDir($)}/${++copies}`
  await $.fs.copy(source, file)
  const bmp = `${file}.bmp`
  const [made, facts] = await Promise.all([
    $.process.run(['/usr/bin/sips', '-s', 'format', 'bmp', '-Z', String(PIXELS), file, '--out', bmp]),
    $.process.run(['/usr/bin/sips', '-g', 'pixelWidth', '-g', 'pixelHeight', file]),
  ])
  const pixels = made.exitCode === 0 ? parseBmp(fromBase64((await $.fs.read(bmp, { as: 'bytes' })).base64)) : null
  await $.fs.remove(bmp).catch(() => undefined)
  // The same image can be read twice at once, for the draft and for what is being sent.
  const twin = held.get(key)
  if (!pixels || twin) {
    await $.fs.remove(file).catch(() => undefined)
    return twin?.shot ?? null
  }
  const side = (name: string) => Number(new RegExp(`${name}: (\\d+)`).exec(facts.stdout)?.[1])
  const shot = { key, width: side('pixelWidth') || pixels.width, height: side('pixelHeight') || pixels.height }
  held.set(key, { shot, pixels, file, pngs: new Map() })
  for (const [old, { file: oldFile }] of held) {
    if (held.size <= HELD) break
    held.delete(old)
    await $.fs.remove(oldFile).catch(() => undefined)
  }
  return shot
}

/** The picture as a PNG at most `side` pixels long, base64: for terminals that draw real pictures. */
export async function pngOf($: EngineInterface, key: string, side: number): Promise<string | undefined> {
  const it = held.get(key)
  if (!it) return undefined
  const known = it.pngs.get(side)
  if (known) return known
  const out = `${it.file}-${side}.png`
  const { exitCode } = await $.process.run(['/usr/bin/sips', '-s', 'format', 'png', '-Z', String(side), it.file, '--out', out])
  if (exitCode !== 0) return undefined
  const { base64 } = await $.fs.read(out, { as: 'bytes' })
  await $.fs.remove(out).catch(() => undefined)
  it.pngs.set(side, base64)
  return base64
}

/**
 * The file of the draft's `[Image #n]`: `<temp>/<project>/<session>/images/<n>.<ext>`. A session
 * resumed from another folder has one under each and counts from 1 again, so the newest wins.
 */
export async function draftImage($: EngineInterface, n: number): Promise<Omit<Shot, 'n'> | null> {
  const [base, id] = await Promise.all([tempRoot($), $.session.id()])
  const projects = await $.fs.list(base).catch(() => [])
  let best: { path: string; at: number } | undefined
  await Promise.all(
    projects.map(async ({ name, kind }) => {
      if (kind !== 'dir') return
      const dir = `${base}/${name}/${id}/images`
      for (const f of await $.fs.list(dir).catch(() => [])) {
        if (f.kind !== 'file' || !f.name.startsWith(`${n}.`) || f.size === 0) continue
        if (!best || f.mtimeMs > best.at) best = { path: `${dir}/${f.name}`, at: f.mtimeMs }
      }
    }),
  )
  return best ? hold($, best.path) : null
}

/**
 * What a transcript row and its drawing share: a message of several blocks is drawn under its
 * uuid with the last group replaced by the block's number.
 */
export const rowOf = (uuid: string): string => uuid.slice(0, 23)

type Row = { offset: number; length: number; ids: number[] }
let sent: { path: string; next: number; rows: Map<string, Row> } | undefined
let reading: Promise<void> = Promise.resolve()

/** Reads what the transcript gained since the last look. */
async function index($: EngineInterface) {
  const { transcriptPath: path } = await $.session.info()
  if (!path) return
  if (sent?.path !== path) sent = { path, next: 0, rows: new Map() }
  const at = sent
  const { exitCode, stdout } = await $.process.run(['/usr/bin/perl', `${$.plugin.root}/hooks/pasted.pl`, 'index', path, String(at.next)])
  if (exitCode !== 0) return
  for (const line of stdout.split('\n')) {
    const [uuid, offset, length, ids] = line.split(' ')
    if (uuid === '@') at.next = Number(offset)
    else if (uuid && ids) at.rows.set(rowOf(uuid), { offset: Number(offset), length: Number(length), ids: ids.split(',').map(Number) })
  }
}

const messages = new Map<string, Promise<Shot[]>>()

/**
 * The images a sent message carries, from the transcript itself: the numbers start over when a
 * session is resumed, so the temp folder may hold a later image under the same one.
 * Undefined while the transcript doesn't have the message.
 */
export async function sentImages($: EngineInterface, id: string): Promise<Shot[] | undefined> {
  const uuid = rowOf(id)
  if (!sent?.rows.has(uuid)) {
    reading = reading.then(() => (sent?.rows.has(uuid) ? undefined : index($))).catch(() => undefined)
    await reading
  }
  const row = sent?.rows.get(uuid)
  if (!sent || !row) return undefined
  const known = await messages.get(uuid)
  if (known?.every(shot => held.has(shot.key))) return known
  const { path } = sent
  const load = (async () => {
    const out = `${await workDir($)}/sent-${uuid}`
    await $.process.run(['/bin/mkdir', '-p', await workDir($)])
    const { stdout } = await $.process.run(['/usr/bin/perl', `${$.plugin.root}/hooks/pasted.pl`, 'extract', path, String(row.offset), String(row.length), out])
    const shots: Shot[] = []
    for (let i = 0; i < Number(stdout); i++) {
      const shot = await hold($, `${out}-${i}`)
      await $.fs.remove(`${out}-${i}`).catch(() => undefined)
      if (shot) shots.push({ n: row.ids[i] ?? i + 1, ...shot })
    }
    return shots
  })()
  messages.set(uuid, load)
  load.catch(() => messages.delete(uuid))
  return load
}

/** Removes this run's copies, in one command: a session that is closing doesn't wait for many. */
export async function clean($: EngineInterface) {
  if (!folder) return
  // What is in memory stays: the classic renderer draws the conversation once more as it closes.
  await $.process.run(['/bin/rm', '-rf', await folder])
}
