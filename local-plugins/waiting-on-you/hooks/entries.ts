import type { Depth, Draft, Entry } from '../types'

export const FILE = 'docs/open-questions.md'
export const QUESTIONS = 'Waiting on user'
export const GOALS = 'Current goals'
const FIELD = /^(asked|default|updated|next|started|progress):\s*(.*)$/i
const VERDICTS = { yes: 'Yes', no: 'No' } as const

/** The `###` items of one `##` section; the rest of the file is Claude's own notes. */
export const parseSection = (markdown: string, section: string): Entry[] => {
  const lines = markdown.split('\n')
  const start = lines.findIndex(line => line.trim().toLowerCase() === `## ${section.toLowerCase()}`)
  if (start === -1) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^##?\s/.test(line))
  const entries: Entry[] = []
  for (const line of end === -1 ? rest : rest.slice(0, end)) {
    const heading = /^###\s+(.*\S)/.exec(line)
    const entry = entries.at(-1)
    if (heading?.[1] !== undefined) entries.push({ title: heading[1], details: '' })
    else if (entry !== undefined) {
      const field = entry.details.trim() === '' ? FIELD.exec(line) : null
      if (field === null) entry.details += `${line}\n`
      else entry[field[1]?.toLowerCase() as Exclude<keyof Entry, 'title' | 'details'>] = field[2]?.trim() ?? ''
    }
  }
  return entries.map(entry => ({ ...entry, details: entry.details.trim() }))
}

export const isPicked = (draft: Draft | undefined): boolean => draft?.verdict !== undefined || (draft?.comment ?? '') !== ''

/** What still needs the user: a sent answer hides its question until Claude removes or rewrites it. */
export const openEntries = (entries: readonly Entry[], drafts: Readonly<Record<string, Draft>>): Entry[] =>
  entries.filter(entry => drafts[entry.title]?.sentDetails !== entry.details)

/** The prompt that carries the picked answers to Claude. */
export const answersText = (picked: readonly { entry: Entry; draft: Draft; isGoal: boolean }[]): string =>
  [
    'Answers from the /waiting pane:',
    ...picked.map(({ entry, draft, isGoal }) => {
      const verdict = draft.verdict === undefined ? [] : [draft.verdict === 'drop' ? `Drop this ${isGoal ? 'goal' : 'question'}` : VERDICTS[draft.verdict]]
      const comment = (draft.comment ?? '') === '' ? [] : [`Comment: ${draft.comment}`]
      return `> ${isGoal ? 'Goal: ' : ''}${entry.title}\n${[...verdict, ...comment].join('. ')}`
    }),
    `Update ${FILE}: remove what this settles, and rewrite what it leaves open.`,
  ].join('\n\n')

const ASKS: Record<Depth, string> = {
  thorough:
    'They want a more thorough explanation than that: the background and why it came up, how the parts work, what each option leads to including costs and risks, how sure you are, and what you recommend. Under 500 words.',
  simple:
    'They want a simpler explanation than that: assume they are tired and have forgotten the context. Everyday words, no jargon or names left unexplained, a concrete example if it helps, then the choice, if there is one, in one sentence. Under 150 words.',
}

/** The rewording asked for last, unless Claude has changed the details since. */
export const shownDetails = (entry: Entry, draft: Draft | undefined): string =>
  draft?.explanation?.of === entry.details ? draft.explanation.text : entry.details

export const explainPrompt = (entry: Entry, depth: Depth, shown: string, isGoal: boolean): string =>
  [
    `The user is reading about this ${isGoal ? 'goal' : 'question'} from ${FILE}:`,
    `### ${entry.title}\n${entry.default === undefined ? '' : `Default: ${entry.default}\n`}${entry.next === undefined ? '' : `Next: ${entry.next}\n`}\n${entry.details}`,
    ...(shown === entry.details ? [] : [`The explanation on their screen now:\n\n${shown}`]),
    ASKS[depth],
    'Your reply replaces the text on their screen, so it has to stand alone. Give the explanation and nothing else, in short Markdown. You have no tools here. Another session may have written this: where this conversation does not cover it, work from the text above and say what you do not know.',
  ].join('\n\n')

const DAY_MS = 86_400_000

const age = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  return ms < DAY_MS ? `${Math.floor(minutes / 60)}h` : `${Math.floor(ms / DAY_MS)}d`
}

export const runningFor = (started: string, now: number): string | undefined => {
  const [, year, month, day, hour, minute] = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d))?/.exec(started) ?? []
  if (year === undefined) return undefined
  const ms = now - new Date(Number(year), Number(month) - 1, Number(day), Number(hour ?? 0), Number(minute ?? 0)).getTime()
  return hour === undefined && ms < DAY_MS ? 'started today' : `running ${age(ms)}`
}

/** A short name for a question's buttons, so a press never lands on whichever question moved into its place. */
export const idOf = (question: string): string => {
  let hash = 0x811c9dc5
  for (let at = 0; at < question.length; at += 1) hash = Math.imul(hash ^ question.charCodeAt(at), 0x01000193)
  return (hash >>> 0).toString(36)
}
