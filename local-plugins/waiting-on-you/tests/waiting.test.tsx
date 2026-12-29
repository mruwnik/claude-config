import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { GOALS, idOf, runningFor, openEntries, parseSection, QUESTIONS } from '../hooks/entries'

const BOLTS = 'Rivnuts in the wall ribs?'
const TANK = 'Big tank, or cans?'
const DOC = `# Open questions

## Waiting on user

### ${BOLTS}
Asked: 2026-12-26, Fitz
Default: yes

A rivnut is a **blind nut** set into a drilled hole.

Default: is a word this line may start with.

### ${TANK}

Cans are safer.

## Current goals

### Line the van walls
Started: 2026-12-29 09:00
Updated: 2026-12-29, Fitz
Progress: 40%
Next: glue the first panel

The ribs come first.

## Judgement calls

### Not a question
`

describe('reading the file', () => {
  test('questions come with who asked, the default and the details', () => {
    expect(parseSection(DOC, QUESTIONS)).toEqual([
      {
        title: BOLTS,
        asked: '2026-12-26, Fitz',
        default: 'yes',
        details: 'A rivnut is a **blind nut** set into a drilled hole.\n\nDefault: is a word this line may start with.',
      },
      { title: TANK, details: 'Cans are safer.' },
    ])
  })

  test('goals come with who updated them and the next step', () => {
    expect(parseSection(DOC, GOALS)).toEqual([
      { title: 'Line the van walls', started: '2026-12-29 09:00', updated: '2026-12-29, Fitz', progress: '40%', next: 'glue the first panel', details: 'The ribs come first.' },
    ])
  })

  test('how long a goal has run, as exactly as its start was written', () => {
    const now = new Date(2026, 11, 29, 11, 5).getTime()
    expect(runningFor('2026-12-29 09:00', now)).toBe('running 2h')
    expect(runningFor('2026-12-26', now)).toBe('running 3d')
    expect(runningFor('2026-12-29', now)).toBe('started today')
    expect(runningFor('a while ago', now)).toBeUndefined()
  })

  test('a file without the section has none', () => {
    expect(parseSection('# Open questions\n\n## Judgement calls\n\n### Keep it?\n', QUESTIONS)).toEqual([])
  })

  test('a sent question comes back when Claude rewrites it', () => {
    const entry = { title: TANK, details: 'Cans are safer.' }
    const drafts = { [TANK]: { sentDetails: 'Cans are safer.' } }
    expect(openEntries([entry], drafts)).toEqual([])
    expect(openEntries([{ ...entry, details: 'Which size of can?' }], drafts)).toHaveLength(1)
  })
})

const PANE_PROPS = {
  title: 'Waiting on you',
  isFocused: true,
  bodyColumns: 60,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 20 },
  view: {},
} as const

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

const world = (on: On, answer: (text: string) => { text: string } | { drop: string } = text => ({ text })) => {
  const file = { text: DOC as string | null }
  const clock = mock.clock(on)
  const sent: string[] = []
  const forked: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/project' }))
  on('command.register', () => ({ value: { command: 'waiting' } }))
  on('fs.read', (_, e) => {
    if (file.text === null || e.path !== '/project/docs/open-questions.md') throw new Error(`ENOENT ${e.path}`)
    return { value: file.text }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return answer(e.text)
  })
  on('model.fork', (_, e) => {
    forked.push(e.prompt)
    return { value: { isAnswered: true, text: `Explanation ${forked.length}`, usage: USAGE } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.modes.join(' & ')}</Text>
  })
  return { file, clock, sent, forked }
}

const start = ($: Engine) => $.session.start({ cwd: '/project', surface: 'terminal', isInteractive: true })

for (const surface of ['terminal', 'desktop'] as const) {
  const footer = async ($: Engine) => {
    const ui = await $.ui.mount({ plugin: 'waiting-on-you', surface, component: 'SessionMode', props: { modes: ['focus'] } })
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()
    return text
  }
  const openPane = async ($: Engine) => {
    await start($)
    return $.ui.mount({ plugin: 'waiting-on-you', surface, component: 'Pane', requestId: 'waiting-on-you', props: PANE_PROPS })
  }
  const [bolts, tank] = [idOf(BOLTS), idOf(TANK)]

  test(`${surface}: the footer follows the file`, async ($, on) => {
    const { file, clock } = world(on)
    await start($)
    expect(await footer($)).toBe('focus & 2 waiting & 1 goal')
    file.text = null
    await clock.advance(10_000)
    expect(await footer($)).toBe('focus')
  })

  test(`${surface}: answers go in one prompt, and only those questions leave`, async ($, on) => {
    const { sent } = world(on)
    const ui = await openPane($)
    expect(await ui.find({ key: 'send' })).toBeUndefined()
    await ui.press({ key: `no:${bolts}` })
    await ui.input({ key: `text:${bolts}`, text: 'no new holes' })
    await ui.press({ key: 'send' })
    expect(sent).toEqual([
      `Answers from the /waiting pane:\n\n> ${BOLTS}\nNo. Comment: no new holes\n\nUpdate docs/open-questions.md: remove what this settles, and rewrite what it leaves open.`,
    ])
    expect(await ui.find({ key: `yes:${bolts}` })).toBeUndefined()
    expect(await ui.find({ key: `yes:${tank}` })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: a comment still being typed is sent, and ✕ asks Claude to drop one`, async ($, on) => {
    const { sent } = world(on)
    const ui = await openPane($)
    await ui.input({ key: `text:${bolts}`, text: 'only in the ribs', kind: 'change' })
    expect((await ui.find({ key: 'send' }))?.text).toMatch(/Send 1 /)
    await ui.press({ key: `drop:${tank}` })
    await ui.press({ key: 'send' })
    expect(sent[0]).toMatch(/Rivnuts in the wall ribs\?\nComment: only in the ribs/)
    expect(sent[0]).toMatch(/Big tank, or cans\?\nDrop this question/)
    await ui.unmount()
  })

  test(`${surface}: a goal shows its next step and progress, explains itself and can be dropped`, async ($, on) => {
    const { sent, forked } = world(on)
    const ui = await openPane($)
    const goal = idOf('Line the van walls')
    expect(await ui.find({ type: 'Text', text: /glue the first panel/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /~40%/ })).toBeDefined()
    await ui.press({ key: `details:${goal}` })
    expect((await ui.find({ type: 'Markdown' }))?.text).toBe('The ribs come first.')
    await ui.press({ key: `simple:${goal}` })
    expect(forked[0]).toMatch(/this goal/)
    await ui.press({ key: `drop:${goal}` })
    await ui.input({ key: `text:${goal}`, text: 'later' })
    await ui.press({ key: 'send' })
    expect(sent[0]).toMatch(/> Goal: Line the van walls\nDrop this goal\. Comment: later/)
    expect(await ui.find({ key: `drop:${goal}` })).toBeUndefined()
    await ui.unmount()
    expect(await footer($)).toBe('focus & 2 waiting')
  })

  test(`${surface}: a refused prompt leaves the answers in the pane`, async ($, on) => {
    world(on, () => ({ drop: 'no' }))
    const ui = await openPane($)
    await ui.press({ key: `yes:${bolts}` })
    await ui.press({ key: 'send' })
    expect(await ui.find({ key: 'send' })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: each explanation replaces the last and builds on it, until the file changes`, async ($, on) => {
    const { file, clock, forked } = world(on)
    const ui = await openPane($)
    const shown = async () => (await ui.findAll({ type: 'Markdown' })).map(one => one.text)
    await ui.press({ key: `details:${bolts}` })
    expect((await shown())[0]).toMatch(/blind nut/)
    await ui.press({ key: `simple:${bolts}` })
    expect(await shown()).toEqual(['Explanation 1'])
    await ui.press({ key: `simple:${bolts}` })
    expect(await shown()).toEqual(['Explanation 2'])
    expect(forked[1]).toMatch(/Explanation 1/)
    await ui.press({ key: `thorough:${bolts}` })
    expect(await shown()).toEqual(['Explanation 3'])
    expect(forked[2]).toMatch(/Explanation 2/)
    file.text = DOC.replace('A rivnut is', 'Rewritten: a rivnut is')
    await clock.advance(10_000)
    expect((await shown())[0]).toMatch(/^Rewritten/)
    await ui.unmount()
  })

  test(`${surface}: yes and no in a default have their own colours`, async ($, on) => {
    const { file } = world(on)
    file.text = DOC.replace('Cans are safer.', 'Default: no, cans\n\nCans are safer.')
    const ui = await openPane($)
    const colorsOf = async (text: RegExp) => (await ui.findAll({ type: 'Text', text })).map(one => one.props.color)
    expect(await colorsOf(/^yes$/)).toContain('success')
    expect(await colorsOf(/^no$/)).toContain('error')
    await ui.unmount()
  })
}

test('/waiting leaves nothing for the model to read', async ($, on) => {
  world(on)
  await start($)
  const ran = await $.command.run({
    command: 'waiting',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })
  expect(ran.text).toBeUndefined()
  expect(ran.context).toBeUndefined()
})
