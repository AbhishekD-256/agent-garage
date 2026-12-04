# read-aloud

Reads Claude's last reply out loud. After each finished reply a button appears above the prompt: **🔊 Read last reply aloud**. While it speaks the button becomes **⏹ Stop reading**. The slash commands `/read-aloud` and `/stop-reading` do the same, and submitting a new prompt stops the voice.

Code blocks are skipped ("Code block skipped."), links keep their words, file paths shrink to the file name, and markup and emoji are dropped, so the reply sounds like speech and not like markdown.

## Install

At the prompt of a Claude Code terminal session:

```text
/plugin install read-aloud --marketplace AbhishekD-256/agent-garage
```

## Voices

- **Kokoro** (default when installed): a free neural voice that runs on your Mac. Install it once in its own folder:

  ```
  python3 -m venv ~/kokoro-demo
  ~/kokoro-demo/bin/pip install "kokoro-mlx[audio]"
  ```

  The first reading downloads the voice model (about 350 MB). The default voice is `af_bella`; others include `af_heart`, `am_michael`, `bf_emma` and `bm_george`.
- **The Mac's own voice** (`say`): used when Kokoro is not installed. It picks the best downloaded Premium voice, else Samantha.

## Settings

`engine` (auto, kokoro or say), `kokoroVoice`, `kokoroSpeed`, `kokoroPython` (the Python that has kokoro-mlx, when it is not in `~/kokoro-demo`), `voice` and `rate` for the Mac voice.

## Notes

Needs an Apple Silicon Mac for Kokoro and macOS for either voice. Press Stop before dictating your next prompt, so the microphone does not pick up the voice.
