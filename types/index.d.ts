/** One pull request the mod watches. */
export type WatchedPr = {
  /** The PR's URL, https://github.com/<owner>/<repo>/pull/<number>. */
  url: string
  /** `<owner>/<repo>`. */
  repo: string
  number: number
  /** The session's folder when the PR was found: where the checkout is tidied. */
  cwd: string
  /** When the mod started watching it, in ms since the epoch. */
  addedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'merge-watch': { watched: Shaped<WatchedPr[]> }
  }
}
