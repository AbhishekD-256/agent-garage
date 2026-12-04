#!/usr/bin/env python3
"""Speaks the text on standard input with Kokoro, a few sentences at a time.

Usage:
  speak_kokoro.py VOICE [SPEED]           speak standard input out loud
  speak_kokoro.py --check VOICE [SPEED]   synthesize silently and report timing

Run it with the Python of the virtual environment that has kokoro-mlx
installed. The first sentences are short so the voice starts quickly; the
rest is prepared while the earlier pieces play. Exit codes: 0 done,
2 unknown voice.
"""
import os
import queue
import re
import sys
import threading
import time
import warnings

os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
warnings.filterwarnings("ignore")

FIRST_LIMIT = 60  # characters in the first piece, so sound starts quickly
LIMIT = 360  # characters in every later piece
LONGEST_SENTENCE = 400  # a longer sentence is cut at commas and the like


def sentences_of(text):
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", text):
        sentence = sentence.strip()

        if not sentence:
            continue

        if len(sentence) <= LONGEST_SENTENCE:
            yield sentence
            continue

        for part in re.split(r"(?<=[,;:])\s+", sentence):
            if part.strip():
                yield part.strip()


def split_text(text):
    pieces = []
    current = ""
    cap = FIRST_LIMIT

    for sentence in sentences_of(text):
        if current and len(current) + 1 + len(sentence) > cap:
            pieces.append(current)
            current = sentence
            cap = LIMIT
        else:
            current = f"{current} {sentence}".strip()

    if current:
        pieces.append(current)

    return pieces


def play(audio_queue):
    """Plays what arrives on the queue through one gapless output stream."""
    import sounddevice as sd

    stream = None

    try:
        while True:
            item = audio_queue.get()

            if item is None:
                break

            audio, rate = item

            if stream is None:
                stream = sd.OutputStream(samplerate=rate, channels=1, dtype="float32")
                stream.start()

            stream.write(audio)
    finally:
        if stream is not None:
            stream.stop()
            stream.close()


def main(argv):
    check = "--check" in argv
    args = [arg for arg in argv if arg != "--check"]
    voice = args[0] if args else "af_bella"
    speed = float(args[1]) if len(args) > 1 else 1.0
    text = sys.stdin.read().strip()

    if not text:
        return 0

    started = time.monotonic()

    import numpy as np
    from kokoro_mlx import KokoroTTS

    with KokoroTTS.from_pretrained() as tts:
        voices = tts.list_voices()

        if voice not in voices:
            print(
                f"Unknown Kokoro voice '{voice}'. Some that exist: {', '.join(voices[:8])}",
                file=sys.stderr,
            )
            return 2

        loaded = time.monotonic()
        pieces = split_text(text)
        audio_queue = queue.Queue(maxsize=3)
        player = None

        if not check:
            player = threading.Thread(target=play, args=(audio_queue,), daemon=True)
            player.start()

        first = None
        seconds = 0.0

        for piece in pieces:
            result = tts.generate(piece, voice=voice, speed=speed)
            audio = np.asarray(result.audio, dtype=np.float32).reshape(-1, 1)
            seconds += len(audio) / result.sample_rate

            if first is None:
                first = time.monotonic()

            if player is not None:
                audio_queue.put((audio, result.sample_rate))

        done = time.monotonic()

        if player is not None:
            audio_queue.put(None)
            player.join()

        if check:
            print(
                f"model load {loaded - started:.1f}s; "
                f"first piece ready {(first or done) - loaded:.1f}s after that; "
                f"{len(pieces)} pieces; {seconds:.1f}s of speech; "
                f"all synthesized in {done - loaded:.1f}s"
            )

    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
