const CODE_NOTE = 'Code block skipped.'
const FENCE = /^\s*(```|~~~)/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/
const BULLET = /^\s*[-*+]\s+(\[[ xX]\]\s+)?/
const NUMBERED = /^\s*\d+[.)]\s+/
const PATH = /(?:~|\.{0,2})(?:\/[\w.@+-]+){2,}\/?|[\w.@+-]+(?:\/[\w.@+-]+)+\/?/g

// A voice finishes a thought at a full stop; list items and table rows have
// none of their own, so they run together without one.
const finish = (text: string): string =>
  text === '' || /[.!?:;,]$/.test(text) ? text : `${text}.`

const lastSegment = (path: string): string => {
  const parts = path
    .split('/')
    .filter(part => part !== '' && part !== '~' && part !== '.' && part !== '..')

  return parts[parts.length - 1] ?? path
}

// "/Users/me/app/src/index.ts" is spoken "index.ts": the folders in front are
// noise when heard. "and/or" and "12/02/2026" are left as they are.
const shortenPaths = (line: string): string =>
  line.replace(PATH, match => {
    if (!/[A-Za-z]/.test(match)) {
      return match
    }

    const slashes = match.split('/').length - 1
    const hasExtension = /\.[A-Za-z0-9]{1,5}\/?$/.test(match)
    const isAbsolute = /^[/~.]/.test(match)

    return isAbsolute || slashes >= 2 || hasExtension ? lastSegment(match) : match
  })

const spellOut = (line: string): string =>
  line
    .replace(/[\p{Extended_Pictographic}️‍]/gu, '')
    .replace(/\bi\.e\./gi, 'that is')
    .replace(/\be\.g\./gi, 'for example')
    .replace(/\betc\./gi, 'and so on')
    .replace(/\bvs\.?(?=\s)/gi, 'versus')
    .replace(/\s*(→|->|=>)\s*/g, ' to ')
    .replace(/\s&\s/g, ' and ')
    .replace(/\s*[—–]\s*/g, ', ')

/**
 * Turns a markdown reply into plain text that sounds right when spoken:
 * code blocks become one short note, links keep their words, file paths shrink
 * to the file's name, markup and emoji go, and headings, list items and table
 * rows end in a full stop so the voice pauses between them.
 */
export const toSpeech = (markdown: string): string => {
  const lines: string[] = []
  let fence: string | null = null

  for (const raw of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const opens = FENCE.exec(raw)

    if (fence !== null) {
      if (opens !== null && opens[1] === fence) {
        fence = null
      }
      continue
    }

    if (opens !== null) {
      fence = opens[1] ?? '```'
      lines.push(CODE_NOTE)
      continue
    }

    if (TABLE_SEPARATOR.test(raw) && raw.includes('-') && raw.includes('|')) {
      continue
    }

    if (RULE.test(raw)) {
      continue
    }

    let line = raw
    let isStandalone = false
    const heading = HEADING.exec(line)

    if (heading !== null) {
      line = heading[1] ?? ''
      isStandalone = true
    } else {
      line = line.replace(/^\s*>+\s?/, '')

      if (BULLET.test(line)) {
        line = line.replace(BULLET, '')
        isStandalone = true
      } else if (NUMBERED.test(line)) {
        isStandalone = true
      }
    }

    if ((line.match(/\|/g) ?? []).length >= 2) {
      line = line
        .split('|')
        .map(cell => cell.trim())
        .filter(cell => cell !== '')
        .join(', ')
      isStandalone = true
    }

    const cleaned = spellOut(
      shortenPaths(
        line
          .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
          .replace(/https?:\/\/\S+/g, 'link')
          .replace(/`([^`]+)`/g, '$1')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .replace(/__([^_]+)__/g, '$1')
          .replace(/\*([^*\n]+)\*/g, '$1'),
      ),
    )
      .replace(/[ \t]+/g, ' ')
      .trim()

    lines.push(isStandalone ? finish(cleaned) : cleaned)
  }

  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Reads the output of `say -v '?'` and names the best English voice that is
 * a Premium or Enhanced download (the natural-sounding ones). Without one it
 * names `fallback` when the Mac has it, else null (the system voice). Among
 * equals the first in the listing wins.
 */
export const pickVoice = (
  listing: string,
  fallback = 'Samantha',
): string | null => {
  const found: { name: string; rank: number }[] = []

  for (const line of listing.split('\n')) {
    const parts = /^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/.exec(line)
    const name = parts?.[1]
    const locale = parts?.[2]

    if (name === undefined || locale === undefined || !locale.startsWith('en_')) {
      continue
    }

    if (/\(Premium\)/i.test(name)) {
      found.push({ name, rank: 2 })
    } else if (/\(Enhanced\)/i.test(name)) {
      found.push({ name, rank: 1 })
    }
  }

  found.sort((a, b) => b.rank - a.rank)

  if (found[0] !== undefined) {
    return found[0].name
  }

  return listing.split('\n').some(line => line.startsWith(`${fallback} `))
    ? fallback
    : null
}
