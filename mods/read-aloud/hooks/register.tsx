import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  ProcessSpawnRequest,
  Register,
} from 'claude-code'

import type { ReplyText } from '../types'
import { pickVoice, toSpeech } from './speech'

const reply = atom({ plugin: 'read-aloud', key: 'reply' } as const, null, {
  shape: 'reply-1',
})
const isSpeaking = atom(
  { plugin: 'read-aloud', key: 'isSpeaking' } as const,
  false,
)

type Engine = 'auto' | 'kokoro' | 'say'

// Settings, read once when the module loads. The module's own variables start
// over on a reload, which also ends the speech, so none outlives what it
// describes.
let engine: Engine = 'auto'
let kokoroVoice = 'af_bella'
let kokoroSpeed = 1
let kokoroPython = ''
let voice = ''
let rate = 0
// Each reading gets a number, so a reading that was cut off by a newer one
// does not clear the "speaking" flag the newer one has set.
let generation = 0
let isTalking = false

// The shell expands this, so a "~/kokoro-demo" install is found on any Mac
// and the setting can name another Python.
const PYTHON = '${KOKORO_PYTHON:-$HOME/kokoro-demo/bin/python}'
const SCRIPT_NAME = 'speak_kokoro.py'

const kokoroEnv = (): Record<string, string> =>
  kokoroPython === '' ? {} : { KOKORO_PYTHON: kokoroPython }

// Stops whatever is being read, by the name of the program doing the talking,
// then the reading's own loop clears the flag.
const stop = async ($: EngineInterface): Promise<boolean> => {
  if (!isTalking) {
    return false
  }

  await $.process.run(['pkill', '-f', SCRIPT_NAME])
  await $.process.run(['pkill', '-x', 'say'])

  return true
}

const hasKokoro = async ($: EngineInterface): Promise<boolean> => {
  try {
    const { exitCode } = await $.process.run(
      ['/bin/sh', '-c', `test -x "${PYTHON}"`],
      { env: kokoroEnv() },
    )

    return exitCode === 0
  } catch {
    return false
  }
}

const kokoroRequest = (
  $: EngineInterface,
  text: string,
): ProcessSpawnRequest => ({
  argv: [
    '/bin/sh',
    '-c',
    `exec "${PYTHON}" "$@"`,
    'sh',
    `${$.plugin.root}/scripts/${SCRIPT_NAME}`,
    kokoroVoice,
    String(kokoroSpeed),
  ],
  env: { ...kokoroEnv(), PYTHONWARNINGS: 'ignore' },
  input: text,
})

// The Mac voice: the one set in the mod's settings, else the best Premium or
// Enhanced English voice the Mac has downloaded, else Samantha, else the
// system voice.
const chooseMacVoice = async ($: EngineInterface): Promise<string> => {
  if (voice !== '') {
    return voice
  }

  try {
    const { stdout } = await $.process.run(['say', '-v', '?'])

    return pickVoice(stdout) ?? ''
  } catch {
    return ''
  }
}

const sayRequest = async (
  $: EngineInterface,
  text: string,
): Promise<ProcessSpawnRequest> => {
  const chosen = await chooseMacVoice($)

  return {
    argv: [
      'say',
      ...(chosen === '' ? [] : ['-v', chosen]),
      ...(rate === 0 ? [] : ['-r', String(rate)]),
      '-f',
      '-',
    ],
    input: text,
  }
}

const speak = async ($: EngineInterface, markdown: ReplyText) => {
  const text = toSpeech(markdown)

  if (text === '') {
    $.ui.toast('Nothing to read in that reply.')

    return
  }

  await stop($)
  generation += 1
  const mine = generation
  isTalking = true
  await update($, isSpeaking, () => true)

  const wantsKokoro = engine !== 'say'
  const useKokoro = wantsKokoro && (await hasKokoro($))

  if (engine === 'kokoro' && !useKokoro) {
    $.ui.toast('Kokoro was not found, so the Mac voice is used instead.')
  }

  // The reading runs on after the hook that began it returns, and ends with
  // the speech.
  void (async () => {
    try {
      const request = useKokoro
        ? kokoroRequest($, text)
        : await sayRequest($, text)
      const child = $.process.spawn(request)
      let problem = ''

      for await (const piece of child) {
        if (piece.stream === 'stderr') {
          problem += piece.text
        }
      }

      const { code, signal } = await child.result

      if (code !== 0 && signal === null) {
        const lastLine = problem.trim().split('\n').pop() ?? ''

        $.ui.toast(
          `Could not read aloud: ${lastLine || `the speech program exited with code ${code}`}`,
        )
      }
    } catch (error) {
      $.ui.toast(
        `Could not start speech: ${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      if (mine === generation) {
        isTalking = false
        await update($, isSpeaking, () => false)
      }
    }
  })()
}

const readLast = async ($: EngineInterface): Promise<boolean> => {
  const text = await read($, reply)

  if (text === null) {
    return false
  }

  await speak($, text)

  return true
}

export const register: Register = (on, options) => {
  engine =
    options.engine === 'kokoro' || options.engine === 'say'
      ? options.engine
      : 'auto'
  kokoroVoice =
    typeof options.kokoroVoice === 'string' && options.kokoroVoice.trim() !== ''
      ? options.kokoroVoice.trim()
      : 'af_bella'
  kokoroSpeed =
    typeof options.kokoroSpeed === 'number' && options.kokoroSpeed > 0
      ? options.kokoroSpeed
      : 1
  kokoroPython =
    typeof options.kokoroPython === 'string' ? options.kokoroPython.trim() : ''
  voice = typeof options.voice === 'string' ? options.voice.trim() : ''
  rate =
    typeof options.rate === 'number' && options.rate > 0
      ? Math.round(options.rate)
      : 0

  on('session.start', async ($, e, next) => {
    await update($, isSpeaking, () => false)
    await $.command.register({
      name: 'read-aloud',
      description: "Read Claude's last reply out loud",
      immediate: true,
    })
    await $.command.register({
      name: 'stop-reading',
      description: 'Stop reading out loud',
      immediate: true,
    })

    return next(e)
  })

  // Keep the latest finished reply of the main conversation (not a subagent's).
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.answer.trim() !== '') {
      await update($, reply, () => e.answer)
    }

    return next(e)
  })

  // A new prompt means the person is done listening, and the voice would
  // otherwise talk over the next dictation.
  on('prompt.submit', async ($, e, next) => {
    await stop($)

    return next(e)
  })

  on('command.run', { command: 'read-aloud' }, async $ => {
    const isReading = await readLast($)

    return {
      text: isReading
        ? 'Reading the last reply. Run /stop-reading to stop.'
        : 'Nothing to read yet. Ask Claude something first.',
    }
  })

  on('command.run', { command: 'stop-reading' }, async $ => ({
    text: (await stop($)) ? 'Stopped.' : 'Nothing is being read.',
  }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const text = await read($, reply)
    const isReading = await read($, isSpeaking)

    if (e.props.hasSurvey || (text === null && !isReading)) {
      return next(e)
    }

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box>
        {isReading ? (
          <Button key="stop" label="⏹ Stop reading" onPress={() => stop($)} />
        ) : (
          <Button
            key="read"
            label="🔊 Read last reply aloud"
            onPress={() => readLast($)}
          />
        )}
      </Box>
    )
  })
}
