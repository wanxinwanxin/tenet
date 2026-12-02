"""Speak the narration offline with Piper: one WAV per line of video/narration.json.

    .venv/bin/python video/narrate.py [--voice video/voice/en_US-ljspeech-high.onnx] [--scale 0.92]

Needs `piper-tts` in the venv and a Piper voice (en_US-ljspeech-high: the LJ Speech dataset is public domain;
https://huggingface.co/rhasspy/piper-voices). Writes video/build/narration/<scene>-<n>.wav and durations.json,
which video/assemble.py uses to time captions and scenes. A clip is re-spoken only when its text changes.
"""
import argparse
import hashlib
import json
import subprocess
import sys
import wave
from pathlib import Path

VIDEO = Path(__file__).resolve().parent
OUT = VIDEO / "build" / "narration"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default=str(VIDEO / "voice" / "en_US-ljspeech-high.onnx"))
    ap.add_argument("--scale", default="0.92", help="Piper length scale: below 1 is faster")
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    scenes = json.loads((VIDEO / "narration.json").read_text())["scenes"]
    index_path = OUT / "durations.json"
    old = json.loads(index_path.read_text()) if index_path.exists() else {}
    index = {}
    total = 0.0
    for sc in scenes:
        clips = []
        for n, line in enumerate(sc["lines"], 1):
            say = line.get("say", line["text"]).strip()
            key = hashlib.sha1(f"{a.voice}|{a.scale}|{say}".encode()).hexdigest()[:12]
            wav = OUT / f"{sc['id']}-{n}.wav"
            prev = next((c for c in old.get(sc["id"], []) if c.get("n") == n), None)
            if not (wav.exists() and prev and prev.get("key") == key):
                subprocess.run([sys.executable, "-m", "piper", "-m", a.voice, "-f", str(wav), "--length-scale", a.scale,
                                "--sentence-silence", "0.2"], input=say, text=True, check=True, capture_output=True)
            with wave.open(str(wav)) as w:
                dur = round(w.getnframes() / w.getframerate(), 2)
            clips.append({"n": n, "file": wav.name, "seconds": dur, "key": key})
        index[sc["id"]] = clips
        speech = sum(c["seconds"] for c in clips)
        if sc.get("enabled", True):
            total += speech
        flag = "" if sc.get("enabled", True) else "  (disabled)"
        print(f"{sc['id']:<14} {speech:5.1f} s speech, min {sc.get('min', 0):>3} s{flag}")
    index_path.write_text(json.dumps(index, indent=1) + "\n")
    print(f"total speech in enabled scenes: {total:.1f} s")


if __name__ == "__main__":
    main()
