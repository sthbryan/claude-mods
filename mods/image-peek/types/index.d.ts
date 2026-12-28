/** One image to draw. Its pixels stay in the module's memory under `key`. */
export type Shot = {
  /** The number of its `[Image #n]` tag. */
  n: number
  key: string
  width: number
  height: number
}

/** An image in the draft; `shot` is null while its file can't be read. */
export type Draft = {
  n: number
  shot: Shot | null
  /** The draft's earlier image it repeats. */
  sameAs?: number
  /** When an identical image was last sent, in any session. */
  sentAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'image-peek': {
      draft: Shaped<Draft[]>
      open: Shaped<Shot | null>
      /** Whether this terminal draws real pictures; null until it has been asked. */
      pictures: Shaped<boolean | null>
    }
  }
}
