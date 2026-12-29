import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Depth, Draft, Entry, Verdict } from '../types'
import { answersText, explainPrompt, FILE, GOALS, idOf, isPicked, openEntries, parseSection, QUESTIONS, runningFor, shownDetails } from './entries'

const PANE = 'waiting-on-you'
const COMMAND = 'waiting'
const POLL_MS = 5000
const DEPTHS: readonly { depth: Depth; label: string }[] = [
  { depth: 'simple', label: 'Simpler' },
  { depth: 'thorough', label: 'More thorough' },
]
const VERDICT_COLORS = { yes: 'success', no: 'error', drop: 'inactive' } as const

const entries = atom({ plugin: 'waiting-on-you', key: 'entries' } as const, { questions: [], goals: [] }, { shape: 'entries-3' })
const drafts = atom({ plugin: 'waiting-on-you', key: 'drafts' } as const, {}, { shape: 'drafts-2' })

/** Comments as typed: they reach the field's `value` only on Enter or Send, so a redraw never fights the typing. */
const typing = new Map<string, string>()

const load = async ($: EngineInterface) => {
  const text = await $.fs.read(`${await $.session.root()}/${FILE}`).catch(() => '')
  const fresh = { questions: parseSection(text, QUESTIONS), goals: parseSection(text, GOALS) }
  if (JSON.stringify(fresh) !== JSON.stringify(await read($, entries))) await update($, entries, () => fresh)
}

const change = ($: EngineInterface, question: string, fields: (draft: Draft) => Draft) =>
  update($, drafts, all => ({ ...all, [question]: { ...all[question], ...fields(all[question] ?? {}) } }))

const pick = ($: EngineInterface, question: string, verdict: Verdict) =>
  change($, question, draft => ({ verdict: draft.verdict === verdict ? undefined : verdict }))

const saveComment = async ($: EngineInterface, question: string, text: string) => {
  typing.delete(question)
  await change($, question, () => ({ comment: text.trim(), hasText: text.trim() !== '' }))
}

const noteTyping = async ($: EngineInterface, title: string, text: string) => {
  typing.set(title, text)
  const hasText = text.trim() !== ''
  if (((await read($, drafts))[title]?.hasText ?? false) !== hasText) await change($, title, () => ({ hasText }))
}

const explain = async ($: EngineInterface, entry: Entry, depth: Depth, isGoal: boolean) => {
  const draft = (await read($, drafts))[entry.title]
  if (draft?.asking !== undefined) return
  await change($, entry.title, () => ({ asking: depth }))
  const reply = await $.model.fork({ prompt: explainPrompt(entry, depth, shownDetails(entry, draft), isGoal) })
  await change($, entry.title, () => ({
    asking: undefined,
    ...(reply.isAnswered ? { explanation: { of: entry.details, text: reply.text } } : {}),
  }))
  if (!reply.isAnswered) $.ui.toast(`Could not get an explanation: ${reply.reason}`)
}

/** Everything in the pane, less what was sent and not changed since. */
const readOpen = async ($: EngineInterface) => {
  const { questions, goals } = await read($, entries)
  const all = await read($, drafts)
  return { questions: openEntries(questions, all), goals: openEntries(goals, all), all }
}

const send = async ($: EngineInterface) => {
  for (const [question, text] of [...typing]) await saveComment($, question, text)
  const { questions, goals, all } = await readOpen($)
  const picked = [...questions, ...goals].flatMap(entry => {
    const draft = all[entry.title]
    return draft !== undefined && isPicked(draft) ? [{ entry, draft, isGoal: goals.includes(entry) }] : []
  })
  if (picked.length === 0) return
  const settle = Object.fromEntries(picked.map(({ entry }) => [entry.title, { sentDetails: entry.details }]))
  await update($, drafts, now => ({ ...now, ...settle }))
  const putBack = async (why: string) => {
    await update($, drafts, now => ({ ...now, ...Object.fromEntries(picked.map(({ entry, draft }) => [entry.title, draft])) }))
    $.ui.toast(`Answers not sent: ${why}`)
  }
  // Resolves only once Claude is idle, which can be long after the press.
  await $.prompt.submit({ text: answersText(picked), consent: 'Pressed Send in the /waiting pane' }).then(
    result => ('drop' in result && result.drop !== undefined ? putBack(result.drop) : undefined),
    (error: unknown) => putBack(error instanceof Error ? error.message : String(error)),
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: COMMAND, description: `Claude's open questions and current goals, from ${FILE}` })
    // A reload cuts off explanations under way.
    await update($, drafts, all =>
      Object.fromEntries(
        Object.entries(all).map(([question, draft]) => [
          question,
          { ...draft, asking: undefined, hasText: (draft.comment ?? '') !== '' },
        ]),
      ),
    )
    await load($)
    $.clock.every(POLL_MS, () => void load($))
    // Keeps "running 5m" moving.
    $.clock.every(60_000, () => $.ui.invalidate('ui.render'))
    return next(e)
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const { questions, goals } = await readOpen($)
    const counts = [
      ...(questions.length === 0 ? [] : [`${questions.length} waiting`]),
      ...(goals.length === 0 ? [] : [`${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}`]),
    ]
    if (counts.length === 0) return next(e)
    return next({ ...e, props: { ...e.props, modes: [...e.props.modes, ...counts] } })
  })

  // No `text` when the pane opens, and display-only otherwise: Claude hears of the pane only through Send.
  on('command.run', { command: COMMAND }, async $ => {
    await load($)
    const { isPlaced } = await $.ui.open({ id: PANE, title: 'Waiting on you', focus: true, closeOnEscape: true })
    if (isPlaced) return {}
    const { questions } = await readOpen($)
    return { text: questions.map(entry => `- ${entry.title}`).join('\n') || 'Nothing is waiting on you.', isTextDisplayOnly: true as const }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Markdown, Progress, Text } = $.ui.resolve(e)
    const { questions, goals, all } = await readOpen($)
    const now = await $.clock.now()
    const list = [...questions, ...goals]
    const picked = list.filter(({ title }) => all[title]?.verdict !== undefined || all[title]?.hasText).length

    const choice = (title: string, verdict: Verdict, label: string) => {
      const isOn = all[title]?.verdict === verdict
      return (
        <Button key={`${verdict}:${idOf(title)}`} onPress={() => pick($, title, verdict)}>
          <Text color={VERDICT_COLORS[verdict]} bold={isOn}>{isOn ? `● ${label}` : label}</Text>
        </Button>
      )
    }
    const detailsButton = (title: string) => (
      <Button
        key={`details:${idOf(title)}`}
        plain
        label={all[title]?.isExpanded ? '▾ Details' : '▸ Details'}
        onPress={() => change($, title, draft => ({ isExpanded: !draft.isExpanded }))}
      />
    )
    const details = (entry: Entry, isGoal: boolean) => {
      const draft = all[entry.title]
      if (!draft?.isExpanded) return null
      return (
        <Box flexDirection="column" marginLeft={2} gap={1}>
          <Markdown text={shownDetails(entry, draft) || 'Claude wrote no details for this one.'} />
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {DEPTHS.map(({ depth, label }) => (
              <Button key={`${depth}:${idOf(entry.title)}`} label={label} onPress={() => void explain($, entry, depth, isGoal)} />
            ))}
            {draft.asking !== undefined && <Text color="claude">asking Claude…</Text>}
          </Box>
        </Box>
      )
    }
    const commentField = (title: string) => (
      <Input
        key={`text:${idOf(title)}`}
        placeholder="Comment"
        value={all[title]?.comment ?? ''}
        submitLabel="keep"
        onInput={text => void noteTyping($, title, text)}
        onSubmit={text => saveComment($, title, text)}
      />
    )
    const defaultLine = (text: string) => {
      const [, word, rest] = /^(yes|no)\b(.*)$/is.exec(text) ?? []
      return (
        <Box flexDirection="row">
          <Text dimColor>Default: </Text>
          <Box flexShrink={1}>
            <Text wrap="wrap">
              {word !== undefined && <Text bold color={word.toLowerCase() === 'yes' ? 'success' : 'error'}>{word}</Text>}
              {word === undefined ? text : rest}
            </Text>
          </Box>
        </Box>
      )
    }

    const row = (entry: Entry) => {
      const { title: question } = entry
      const id = idOf(question)
      return (
        <Box key={`item:${id}`} flexDirection="column">
          <Text bold wrap="wrap">{question}</Text>
          {entry.default !== undefined && defaultLine(entry.default)}
          {entry.asked !== undefined && <Text dimColor wrap="wrap">{entry.asked}</Text>}
          <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
            {choice(question, 'yes', 'Yes')}
            {choice(question, 'no', 'No')}
            {detailsButton(question)}
            {choice(question, 'drop', '✕')}
          </Box>
          {details(entry, false)}
          {commentField(question)}
        </Box>
      )
    }

    const goalRow = (goal: Entry) => {
      const percent = /^~?(\d{1,3})\s*%/.exec(goal.progress ?? '')?.[1]
      const about = [goal.started === undefined ? undefined : runningFor(goal.started, now), goal.updated === undefined ? undefined : `updated ${goal.updated}`]
      return (
        <Box key={`item:${idOf(goal.title)}`} flexDirection="column">
          <Text bold wrap="wrap">{goal.title}</Text>
          {percent !== undefined && <Progress label="Estimated" value={Number(percent)} max={100} valueText={`~${percent}%`} color="success" />}
          {goal.next !== undefined && <Text color="suggestion" wrap="wrap">Next: {goal.next}</Text>}
          <Text dimColor wrap="wrap">{about.filter(part => part !== undefined).join(' · ')}</Text>
          <Box flexDirection="row" columnGap={1}>
            {detailsButton(goal.title)}
            {choice(goal.title, 'drop', '✕')}
          </Box>
          {details(goal, true)}
          {commentField(goal.title)}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {questions.length === 0 ? <Text dimColor>Nothing is waiting on you.</Text> : <Text bold color="warning">Waiting on you</Text>}
        {questions.map(row)}
        {goals.length > 0 && <Text bold color="claude">Current goals</Text>}
        {goals.map(goalRow)}
        {picked > 0 && (
          <Button key="send" variant="primary" label={`Send ${picked} to Claude`} onPress={() => void send($)} />
        )}
      </Box>
    )
  })
}
