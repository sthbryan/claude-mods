#!/usr/bin/osascript -l JavaScript
// Over SSH, Ctrl+V in Claude Code pastes from the clipboard of the Mac it runs on, not of the
// one in front of you. Run this on the Mac in front of you: each image you copy (a screenshot
// with Control held, say) is also put on the other Mac's clipboard, ready for Ctrl+V there.
//
//   ./send-images.js user@other-mac
//
// Only images are sent, over your own ssh. Ctrl+C stops it. Both ends have to be Macs.
ObjC.import('AppKit')

const REMOTE = `
  ObjC.import("AppKit")
  function run([file, name]) {
    const board = name ? $.NSPasteboard.pasteboardWithName(name) : $.NSPasteboard.generalPasteboard
    board.clearContents
    board.setDataForType($.NSData.dataWithContentsOfFile(file), "public.png")
  }`

const quote = text => `'${text.replace(/'/g, `'\\''`)}'`
const say = text => $.NSFileHandle.fileHandleWithStandardError.writeData($(`${text}\n`).dataUsingEncoding($.NSUTF8StringEncoding))

function pngOn(board) {
  const png = board.dataForType('public.png')
  if (!png.isNil()) return png
  const tiff = board.dataForType('public.tiff')
  if (tiff.isNil()) return null
  const image = $.NSBitmapImageRep.imageRepWithData(tiff)
  return image.isNil() ? null : image.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $())
}

// The names are for testing on private clipboards.
function run([host, from, to]) {
  if (!host || host.startsWith('-')) return 'usage: send-images.js user@other-mac'
  const shell = Application.currentApplication()
  shell.includeStandardAdditions = true
  const board = from ? $.NSPasteboard.pasteboardWithName(from) : $.NSPasteboard.generalPasteboard
  const file = `${ObjC.unwrap($.NSTemporaryDirectory())}send-images-${$.NSProcessInfo.processInfo.processIdentifier}.png`
  const remote = `f=$(mktemp) && cat > "$f" && osascript -l JavaScript -e ${quote(REMOTE)} "$f" ${to ? quote(to) : ''}; s=$?; rm -f "$f"; exit $s`
  let seen = board.changeCount
  let sent = null
  let sentAt = 0
  say(`Sending each image you copy to ${host}. Ctrl+C stops.`)
  while (true) {
    delay(0.4)
    if (board.changeCount === seen) continue
    seen = board.changeCount
    const png = pngOn(board)
    // Universal Clipboard can bring back what was just sent.
    if (!png || (sent && Date.now() - sentAt < 10_000 && png.isEqualToData(sent))) continue
    png.writeToFileAtomically(file, true)
    try {
      shell.doShellScript(`ssh -o BatchMode=yes -o ConnectTimeout=5 ${quote(host)} ${quote(remote)} < ${quote(file)}; s=$?; rm -f ${quote(file)}; exit $s`)
      sent = png
      sentAt = Date.now()
      say(`sent ${Math.round(png.length / 1024)} KB`)
    } catch (error) {
      say(`not sent: ${error.message}`)
    }
  }
}
