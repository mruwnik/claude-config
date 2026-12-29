export type Verdict = 'yes' | 'no' | 'drop'
export type Depth = 'thorough' | 'simple'

/** One `###` item of docs/open-questions.md: a question (asked, default) or a goal (started, updated, progress, next). */
export type Entry = { title: string; details: string; asked?: string; default?: string; updated?: string; next?: string; started?: string; progress?: string }

/** What the user has done with an item in the pane, by its title. */
export type Draft = {
  verdict?: Verdict
  comment?: string
  /** Something is typed in its comment field, kept or not. */
  hasText?: boolean
  isExpanded?: boolean
  /** The details Claude had written when the answer was sent: the question stays hidden until they change. */
  sentDetails?: string
  /** Claude's latest rewording, shown in place of the details it was made from. */
  explanation?: { of: string; text: string }
  asking?: Depth
}

declare module 'claude-code' {
  interface PluginState {
    'waiting-on-you': { entries: Shaped<{ questions: Entry[]; goals: Entry[] }>; drafts: Shaped<Record<string, Draft>> }
  }
}
