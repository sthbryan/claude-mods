/**
 * image-peek: see the images you paste.
 *
 *   - the draft: a thumbnail above the prompt for each `[Image #n]`, with a
 *     warning when it repeats an image already sent (a clipboard that didn't
 *     change, which over SSH is the other computer's)
 *   - the conversation: a label under each message for each image it carried;
 *     the pointer over it unfolds the picture there, a click fills the window
 *   - pictures are real where the terminal draws them (asked, not guessed: over
 *     SSH no variable names it) and colored blocks everywhere else. The bytes
 *     are sent, never a path: over SSH the terminal can't read this computer.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Draft, Shot } from '../types'
import { clean, draftImage, pixelsOf, pngOf, sentImages } from './images'
import { ago, fit, numbersIn, rasterCells } from './pixels'
import type { Cells } from './pixels'

const PANE = 'image-peek'
const draft = atom({ plugin: 'image-peek', key: 'draft' } as const, [] as Draft[], { shape: 'draft-1' })
const open = atom({ plugin: 'image-peek', key: 'open' } as const, null as Shot | null, { shape: 'open-1' })
const pictures = atom({ plugin: 'image-peek', key: 'pictures' } as const, null as boolean | null, { shape: 'pictures-1' })
const cellPixels = { plugin: 'engine', key: 'cellPixels' } as const

const THUMB_ROWS = 9
/** Blocks need more room to say as much. */
const THUMB_BLOCK_ROWS = 14
/** An unfolded picture at its largest. */
const PEEK: Cells = { columns: 160, rows: 45 }
/** The longest side of the PNG sent for a thumbnail, and for a preview. */
const THUMB_PX = 400
const PEEK_PX = 1200
/** Sent images remembered to spot a repeat. */
const SENT = 300
/** A pasted file, and a sent message, can land a moment after they are named. */
const TRIES = 20
const RETRY_MS = 150

type Sent = Record<string, number>
const sentBefore = async ($: EngineInterface) => ((await $.store.get('sent').catch(() => undefined)) ?? {}) as Sent

let checking: Promise<void> = Promise.resolve()
/** Brings the thumbnails in line with the prompt box. */
function check($: EngineInterface, tries = TRIES) {
  checking = checking
    .then(async () => {
      const numbers = numbersIn((await $.prompt.read()).text)
      const shown = await read($, draft)
      if (numbers.join() === shown.map(d => d.n).join() && shown.every(d => d.shot)) return
      const known = numbers.length > 0 ? await sentBefore($) : {}
      const next: Draft[] = []
      for (const n of numbers) {
        const found = await draftImage($, n).catch(() => null)
        const sameAs = found && next.find(d => d.shot?.key === found.key)?.n
        next.push({
          n,
          shot: found && { n, ...found },
          ...(sameAs ? { sameAs } : {}),
          ...(found && known[found.key] ? { sentAt: known[found.key] } : {}),
        })
      }
      if (JSON.stringify(next) !== JSON.stringify(shown)) await update($, draft, () => next)
      if (tries > 0 && next.some(d => !d.shot)) $.clock.after(RETRY_MS, () => check($, tries - 1))
    })
    .catch(() => undefined)
  return checking
}

/** Notes what was sent, for later pastes in any session. */
async function remember($: EngineInterface, text: string) {
  const keys: string[] = []
  for (const n of numbersIn(text)) {
    const found = await draftImage($, n).catch(() => null)
    if (found) keys.push(found.key)
  }
  if (keys.length === 0) return
  const now = await $.clock.now()
  const all = { ...(await sentBefore($)), ...Object.fromEntries(keys.map(k => [k, now])) }
  const newest = Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, SENT)
  await $.store.set('sent', Object.fromEntries(newest))
}

/** How often each sent message was looked for, so one that never lands isn't sought forever. */
const looks = new Map<string, number>()

const drawn = new Map<string, string>()
/** `rasterCells`, kept for the redraws that change nothing. */
function cellsOf(key: string, size: Cells): string | undefined {
  const id = `${key} ${size.columns}x${size.rows}`
  const known = drawn.get(id)
  if (known) return known
  const px = pixelsOf(key)
  if (!px) return undefined
  const cells = rasterCells(px, size)
  if (drawn.size > 40) drawn.clear()
  drawn.set(id, cells)
  return cells
}

const cellShape = async ($: EngineInterface) => {
  const { value } = await $.state.get(cellPixels)
  return value ? value.height / value.width : 2
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    void check($)
    return started
  })

  on('session.end', async ($, e, next) => {
    // After /clear and /resume the process goes on, and may draw the same pictures again.
    if (e.reason !== 'resume' && e.reason !== 'clear') await clean($).catch(() => undefined)
    return next(e)
  })

  on('prompt.edit', async ($, e, next) => {
    const box = await next(e)
    void check($)
    return box
  })

  on('prompt.change', async ($, e, next) => {
    const seen = await next(e)
    void check($)
    return seen
  })

  on('prompt.submit', ($, e, next) => {
    void remember($, e.text).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.hasSurvey) return next(e)
    const list = await read($, draft)
    if (list.length === 0 || e.props.maxRows < 5) return next(e)
    const { Box, Button, Image, Raster, Text } = $.ui.resolve(e)
    const [real, shape, now] = [await read($, pictures), await cellShape($), await $.clock.now()]
    const rows = Math.min(real ? THUMB_ROWS : THUMB_BLOCK_ROWS, e.props.maxRows - 3)
    // The main screen has no cell beside the prompt to ask from.
    const isAsking = real === null && e.viewport?.isFullscreen === false
    if (isAsking) startProbe($, e.requestId)
    const GAP = 2
    const NARROWEST = 16
    const fits = Math.max(1, Math.min(list.length, Math.floor((e.props.bodyColumns - 4 + GAP) / (NARROWEST + GAP))))
    const widest = Math.max(NARROWEST, Math.floor((e.props.bodyColumns - 4 + GAP) / fits) - GAP)
    const tiles = []
    for (const { n, shot, sameAs, sentAt } of list.slice(0, fits)) {
      const size = shot && fit(shot, { columns: widest, rows }, shape)
      const png = shot && real ? await pngOf($, shot.key, THUMB_PX) : undefined
      const cells = shot && size && !png ? cellsOf(shot.key, size) : undefined
      tiles.push(
        <Box flexDirection="column" width={Math.max(NARROWEST, size?.columns ?? 0)}>
          {size && png && <Image key={`png-${n}`} source={{ png }} columns={size.columns} rows={size.rows} alt={`#${n}`} />}
          {size && cells && <Raster key={`cells-${n}`} columns={size.columns} rows={size.rows} cells={cells} />}
          {shot ? (
            <Button key={`draft-${n}`} plain label={labelOf(shot)} onPress={() => show($, shot)} />
          ) : (
            <Text dimColor>#{n} no preview</Text>
          )}
          {sameAs !== undefined ? (
            <Text color="warning" wrap="truncate">same as #{sameAs}</Text>
          ) : (
            sentAt !== undefined && <Text color="warning" wrap="truncate">sent {ago(now - sentAt)} ago</Text>
          )}
        </Box>,
      )
    }
    return (
      <Box flexDirection="row" columnGap={GAP}>
        {tiles}
        {list.length > fits && <Text dimColor>+{list.length - fits}</Text>}
        {isAsking && <Image key="probe" source={DOT} columns={1} rows={1} alt=" " />}
      </Box>
    )
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || numbersIn(e.props.text).length === 0) return next(e)
    const row = await next(e)
    // Nobody sees it: don't read a long history's pictures until they are scrolled to.
    if (e.props.onScreen === null) return row
    const shots = await sentImages($, e.requestId).catch(() => [])
    if (shots === undefined) {
      const tries = looks.get(e.requestId) ?? 0
      looks.set(e.requestId, tries + 1)
      if (tries < TRIES) $.clock.after(RETRY_MS, () => $.ui.invalidate('ui.render'))
      return row
    }
    if (shots.length === 0) return row

    const { Box, Button, Image, Raster, Text } = $.ui.resolve(e)
    const [real, shape] = [await read($, pictures), await cellShape($)]
    const { columns = 80, rows = 24, isFullscreen } = e.viewport ?? {}
    // The main screen has no pointer: there the pictures stay unfolded, small, side by side.
    const isStill = isFullscreen === false
    const max = isStill
      ? { columns: Math.max(10, Math.floor((columns - 4) / shots.length) - 2), rows: THUMB_ROWS }
      : { columns: Math.min(PEEK.columns, columns - 6), rows: Math.max(6, Math.min(PEEK.rows, Math.floor(rows * 0.55))) }
    // One tree's pictures share 2 MiB.
    const side = isStill ? THUMB_PX : Math.round(PEEK_PX / Math.sqrt(shots.length))
    const views = []
    for (const [i, shot] of shots.entries()) {
      const id = `${e.requestId}-${i}`
      const size = fit(shot, max, shape)
      const png = real ? await pngOf($, shot.key, side) : undefined
      const cells = png ? undefined : cellsOf(shot.key, size)
      const picture = png ? (
        <Image key={`png-${i}`} source={{ png }} columns={size.columns} rows={size.rows} alt={labelOf(shot)} />
      ) : (
        cells && <Raster key={`cells-${i}`} columns={size.columns} rows={size.rows} cells={cells} />
      )
      views.push({ id, shot, picture })
    }
    if (isStill) {
      return (
        <Box flexDirection="column">
          {row}
          <Box flexDirection="row" columnGap={2} paddingLeft={2}>
            {views.map(({ shot, picture }) => <Box flexDirection="column">{picture}<Text dimColor>{labelOf(shot)}</Text></Box>)}
          </Box>
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="row" columnGap={2} paddingLeft={2}>
          {views.map(({ id, shot }) => (
            <Box hover={{ scope: id }}>
              <Button key={id} plain dimColor label={`▣ ${labelOf(shot)}`} onPress={() => show($, shot)} />
            </Box>
          ))}
        </Box>
        {/* Where the conversation follows its foot, unfolding moves the label up by the picture's
            rows: the pointer lands on this last one, which holds it open and takes the click. */}
        {views.map(({ id, shot, picture }) => (
          <Box flexDirection="column" alignSelf="flex-start" marginLeft={2} display="none" hover={{ scope: id, display: 'flex' }}>
            {picture}
            <Button key={`${id}-full`} plain dimColor label={`▣ ${labelOf(shot)} · click to fill the window`} onPress={() => show($, shot)} />
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const shot = await read($, open)
    if (e.surface !== 'terminal' || !shot) return next(e)
    const { Box, Image, Raster, Text } = $.ui.resolve(e)
    const size = fit(shot, { columns: Math.min(255, e.props.bodyColumns), rows: Math.max(1, e.props.scroll.bodyRows - 1) }, await cellShape($))
    const png = (await read($, pictures)) ? await pngOf($, shot.key, PEEK_PX) : undefined
    const cells = png ? undefined : cellsOf(shot.key, size)
    return (
      <Box flexDirection="column">
        {png && <Image key="png" source={{ png }} columns={size.columns} rows={size.rows} alt={`#${shot.n}`} />}
        {cells && <Raster key="cells" columns={size.columns} rows={size.rows} cells={cells} />}
        <Text dimColor>#{shot.n} · {shot.width}×{shot.height}{!png && !cells ? ' · no longer in memory: open it again' : ''} · Esc closes</Text>
      </Box>
    )
  })

  // Nothing of the mod's shows beside the prompt: it is where the question can be asked unseen.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || (await read($, pictures)) !== null) return next(e)
    const { Box, Image } = $.ui.resolve(e)
    startProbe($, e.requestId)
    return (
      <Box width={0} height={1}>
        <Box position="absolute" anchor="above" right={0}>
          <Image key="probe" source={DOT} columns={1} rows={1} alt=" " />
        </Box>
      </Box>
    )
  })
}

const labelOf = (shot: Shot) => `#${shot.n} ${shot.width}×${shot.height}`

let isProbing = false
const DOT = { rgba: 'AAAAAA==', width: 1, height: 1 }

/**
 * Asks the terminal, once, whether it draws pictures, with a one-cell picture under the key
 * `probe`: over SSH no variable says which terminal it is.
 */
function startProbe($: EngineInterface, requestId: string) {
  if (isProbing) return
  isProbing = true
  $.clock.after(300, () => probe($, requestId))
}

/** Over SSH the terminal's own answer about what it is takes a moment, and until then the engine says no. */
async function probe($: EngineInterface, requestId: string, tries = 6) {
  const { deny } = await $.ui.blit({ requestId, key: 'probe', source: DOT })
  if (deny !== undefined && tries > 1) {
    $.clock.after(500, () => probe($, requestId, tries - 1))
    return
  }
  // Asked again after /clear and /resume, which empty the mod's state.
  isProbing = false
  await update($, pictures, () => deny === undefined)
}

async function show($: EngineInterface, shot: Shot) {
  await update($, open, () => shot)
  await $.ui.open({ id: PANE, title: `Image #${shot.n}`, placement: 'full', focus: true, closeOnEscape: true })
}
