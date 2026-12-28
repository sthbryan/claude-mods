# image-peek

See the images you paste into Claude Code, before you send them and afterwards in the conversation.

## Install

```bash
claude plugin marketplace add sthbryan/claude-mods
```

```bash
claude plugin install image-peek@claude-mods
```

It needs Claude Code 2.1.358 or newer, and loads in your next session. If you have another image mod, such as `image-view`, uninstall it or you'll see everything twice.

## What it does

- **While you write:** each `[Image #1]` gets a thumbnail above the prompt, with its size in pixels. Click the label under it to fill the window; Esc goes back.
- **In the conversation:** each message that carried images gets a line such as `▣ #1 1920×1080`. Move the pointer over it and the picture unfolds there. Click to fill the window. It works for resumed sessions too.
- **When you paste an old one:** `sent 12 min ago` means that exact image was already sent, in this session or another. `same as #1` means it's in the draft twice.

In the classic renderer (`/tui default`) there's no pointer, so pictures in the conversation stay open, small.

## Real pictures or blocks

The mod asks the terminal whether it can draw pictures, so it works over SSH too. Where Claude Code draws them (kitty, Ghostty, and iTerm2 3.5 or later in fullscreen) you get the real picture. Everywhere else you get colored blocks: enough to tell which screenshot it is, not to read small text.

### Real pictures in WezTerm

WezTerm can draw iTerm2's pictures, but Claude Code doesn't send them to it. [`wezterm/claude`](wezterm/claude) starts Claude Code so that it does. Add this to `~/.zshrc` on the Mac Claude Code runs on, which over SSH is the other one:

```bash
alias claude="$HOME/.claude/plugins/marketplaces/claude-mods/mods/image-peek/wezterm/claude"
```

It passes everything through between WezTerm and Claude Code. It only answers "iTerm2" when Claude Code asks which terminal this is, and takes out the marks that would show around a picture. In other terminals, and with `claude -p`, it changes nothing. Inside tmux you still get blocks.

`CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` doesn't help: it sends kitty's pictures, which WezTerm draws in the wrong place.

## Pasting over SSH

Ctrl+V pastes from the clipboard of the computer Claude Code runs on. Over SSH that isn't the one in front of you, which is how an old screenshot gets pasted.

If both are Macs, [`ssh/send-images.js`](ssh/send-images.js) fixes it. Copy it to the Mac in front of you and leave it running there:

```bash
./send-images.js user@other-mac
```

Every image you copy also goes to the other Mac's clipboard, replacing what was there. Wait for `sent`, then press Ctrl+V. It uses your own SSH, which has to connect without asking for a password, and sends images only, never text.

## Limits

- Claude Code has to run on macOS: the mod uses `sips` to read images.
- Previews are in the terminal only. The desktop app shows images by itself.

## Privacy

Everything stays on this computer. The mod reads this session's pasted images and transcript, and keeps working copies in Claude Code's temp folder until the session ends. To spot repeats it stores a checksum, a size and a time for the last 300 images sent, never the images.
