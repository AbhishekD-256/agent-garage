import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { pickVoice, toSpeech } from '../hooks/speech'

const BAND = {
  plugin: 'read-aloud',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

const REPLY = 'Here is **the plan**.\n\n```ts\nconst x = 1\n```\n\nSee [docs](https://example.com).'
const SPOKEN = 'Here is the plan.\n\nCode block skipped.\n\nSee docs.'
// The shell line that starts the helper; the helper's own path follows it.
const KOKORO_PREFIX = [
  '/bin/sh',
  '-c',
  'exec "${KOKORO_PYTHON:-$HOME/kokoro-demo/bin/python}" "$@"',
  'sh',
]

type Spawned = {
  argv: readonly string[]
  input?: string
  env?: Record<string, string>
}

// What the machine answers to the commands the mod runs: whether Kokoro's
// Python is there (the `sh -c test -x` check) and what `say -v '?'` lists.
const machine = (hasKokoro: boolean, voices = '') => (
  _: unknown,
  e: { argv: readonly string[] },
) => ({
  value: {
    exitCode: e.argv[0] === '/bin/sh' && !hasKokoro ? 1 : 0,
    stdout: e.argv[0] === 'say' ? voices : '',
    stderr: '',
    isStdoutTruncated: false,
    isStderrTruncated: false,
  },
})

test('code blocks, links and markup are cleaned for the voice', () => {
  expect(toSpeech(REPLY)).toBe(SPOKEN)
  expect(toSpeech('# Title\n- one\n- two')).toBe('Title.\none.\ntwo.')
  expect(toSpeech('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('a, b.\n1, 2.')
  expect(toSpeech('Open https://example.com/x now')).toBe('Open link now')
  expect(toSpeech('Use `npm test` first')).toBe('Use npm test first')
})

test('file paths shrink to the file name; ordinary slashes stay', () => {
  expect(toSpeech('Edit `/Users/me/app/src/index.ts` now')).toBe(
    'Edit index.ts now',
  )
  expect(toSpeech('See src/utils/format.ts and ~/.claude/dev-mods/read-aloud/')).toBe(
    'See format.ts and read-aloud',
  )
  expect(toSpeech('Use input/output and/or 12/02/2026')).toBe(
    'Use input/output and/or 12/02/2026',
  )
  expect(toSpeech('Run /stop-reading')).toBe('Run /stop-reading')
})

test('emoji, arrows, dashes and abbreviations are spoken as words', () => {
  expect(toSpeech('Done ✅ — see this (e.g. a, i.e. b) A → B & C')).toBe(
    'Done, see this (for example a, that is b) A to B and C',
  )
})

test('the best Mac voice is picked: Premium, then Samantha, then none', () => {
  const listing = [
    'Albert              en_US    # Hello! My name is Albert.',
    'Daniel (Enhanced)   en_GB    # Hello! My name is Daniel.',
    'Ava (Premium)       en_US    # Hello! My name is Ava.',
    'Samantha            en_US    # Hello! My name is Samantha.',
    'Zoe (Premium)       en_US    # Hello! My name is Zoe.',
    'Amélie (Premium)    fr_CA    # Bonjour! Je m’appelle Amélie.',
  ].join('\n')

  expect(pickVoice(listing)).toBe('Ava (Premium)')
  expect(
    pickVoice(
      'Albert   en_US    # Hello!\nSamantha            en_US    # Hello!',
    ),
  ).toBe('Samantha')
  expect(pickVoice('Albert   en_US    # Hello! My name is Albert.')).toBeNull()
  expect(pickVoice('')).toBeNull()
})

// The mod's drawing and storage need these four answers from the engine.
const standIns = (on: On, spawned: Spawned[]) => {
  on('command.register', () => ({ value: { command: 'read-aloud' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.toast', () => ({ value: undefined }))
  on('process.spawn', async function* (_, e) {
    spawned.push({ argv: e.argv, input: e.input, env: e.env })

    return { value: { code: 0, signal: null } }
  })
  // What the engine draws when the mod leaves the band alone.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
}

const finishReply = (
  $: { turn: { complete: (input: never) => Promise<unknown> } },
  answer: string,
  extra: Record<string, unknown> = {},
) =>
  $.turn.complete({
    answer,
    durationMs: 1,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    ...extra,
  } as never)

test('no button before the first reply; one after it', async ($, on) => {
  standIns(on, [])
  on('process.run', machine(false))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const before = await $.ui.mount({ ...BAND, surface })
    expect(await before.find({ type: 'Button' })).toBeUndefined()
    await before.unmount()
  }

  await finishReply($, REPLY)

  for (const surface of ['terminal', 'desktop'] as const) {
    const after = await $.ui.mount({ ...BAND, surface })
    expect(await after.find({ type: 'Button', key: 'read' })).toBeDefined()
    await after.unmount()
  }
})

test('a subagent reply is not kept as the last reply', async ($, on) => {
  standIns(on, [])
  on('process.run', machine(false))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishReply($, 'I am a subagent report.', { agentId: 'agent-1' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('with Kokoro installed, the button speaks through the helper', async ($, on) => {
  const spawned: Spawned[] = []
  standIns(on, spawned)
  on('process.run', machine(true))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishReply($, REPLY)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'read' })

  const argv = spawned[0]?.argv ?? []

  expect(spawned).toHaveLength(1)
  expect(argv.slice(0, 4)).toEqual(KOKORO_PREFIX)
  expect(argv[4]?.endsWith('/scripts/speak_kokoro.py')).toBe(true)
  expect(argv.slice(5)).toEqual(['af_bella', '1'])
  expect(spawned[0]?.input).toBe(SPOKEN)
  expect(spawned[0]?.env).toEqual({ PYTHONWARNINGS: 'ignore' })
  await ui.unmount()
})

const KOKORO_SETTINGS = {
  options: {
    kokoroVoice: 'bf_emma',
    kokoroSpeed: 1.25,
    kokoroPython: '/opt/kokoro/bin/python',
  },
}

test('the Kokoro settings reach the helper', KOKORO_SETTINGS, async ($, on) => {
  const spawned: Spawned[] = []
  standIns(on, spawned)
  on('process.run', machine(true))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishReply($, REPLY)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'read' })

  expect(spawned[0]?.argv.slice(-2)).toEqual(['bf_emma', '1.25'])
  expect(spawned[0]?.env).toEqual({
    KOKORO_PYTHON: '/opt/kokoro/bin/python',
    PYTHONWARNINGS: 'ignore',
  })
  await ui.unmount()
})

test('without Kokoro, the Mac voice speaks: Premium first', async ($, on) => {
  const spawned: Spawned[] = []
  standIns(on, spawned)
  on(
    'process.run',
    machine(
      false,
      'Samantha            en_US    # Hello!\nAva (Premium)       en_US    # Hello!\n',
    ),
  )

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishReply($, REPLY)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'read' })

  expect(spawned[0]?.argv).toEqual(['say', '-v', 'Ava (Premium)', '-f', '-'])
  expect(spawned[0]?.input).toBe(SPOKEN)
  await ui.unmount()
})

test('without Kokoro or a Premium voice, Samantha speaks', async ($, on) => {
  const spawned: Spawned[] = []
  standIns(on, spawned)
  on('process.run', machine(false, 'Samantha            en_US    # Hello!\n'))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishReply($, REPLY)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'read' })

  expect(spawned[0]?.argv).toEqual(['say', '-v', 'Samantha', '-f', '-'])
  await ui.unmount()
})

test('the engine setting can force the Mac voice', { options: { engine: 'say' } }, async ($, on) => {
  const spawned: Spawned[] = []
  standIns(on, spawned)
  on('process.run', machine(true, 'Samantha            en_US    # Hello!\n'))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await finishReply($, REPLY)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'read' })

  expect(spawned[0]?.argv[0]).toBe('say')
  await ui.unmount()
})
