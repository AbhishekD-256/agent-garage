/** The text of Claude's last finished reply, as markdown. */
export type ReplyText = string

declare module 'claude-code' {
  interface PluginState {
    'read-aloud': {
      // Change the tag in register.tsx when this value's form changes: it
      // declines what an earlier version stored.
      reply: Shaped<ReplyText | null>
      isSpeaking: boolean
    }
  }
}
