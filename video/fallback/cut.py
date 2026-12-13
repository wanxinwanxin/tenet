"""Narrate and assemble the no-login fallback cut with the full cut's own code (video/narrate.py and
video/assemble.py, imported unchanged and pointed at the fallback's files).

    .venv/bin/python video/fallback/cut.py narrate      # Piper: one WAV per line of video/fallback/narration.json
    .venv/bin/python video/fallback/cut.py plan         # video/build/fallback/timeline.json, for the terminal renders
    .venv/bin/python video/fallback/cut.py assemble     # video/fallback.mp4; refuses any scene still a slate

Everything it writes is under video/build/fallback/, except the cut itself. video/narration.json, video/build/
and video/demo.mp4 are not touched, so the full cut can replace this one.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VIDEO = HERE.parent
BUILD = VIDEO / "build" / "fallback"
sys.path.insert(0, str(VIDEO))
sys.dont_write_bytecode = True  # no __pycache__ beside the full cut's scripts
import assemble as A  # noqa: E402
import narrate as N  # noqa: E402


def narrate():
    N.VIDEO = HERE  # reads HERE / "narration.json"
    N.OUT = BUILD / "narration"
    sys.argv = [sys.argv[0], "--voice", str(VIDEO / "voice" / "en_US-ljspeech-high.onnx")]
    N.main()


def segments(ff):
    A.VIDEO = HERE  # scene clips are relative to video/fallback/
    A.BUILD = BUILD  # cards/, narration/ and segments/ under video/build/fallback/
    scenes = json.loads((HERE / "narration.json").read_text())["scenes"]
    durations = json.loads((BUILD / "narration" / "durations.json").read_text())
    return A.plan(scenes, durations, ff)


def timeline(segs):
    t, out = 0.0, []
    for s in segs:
        out.append({"id": s["id"], "kind": s["kind"], "source": s["source"], "startsAt": round(t, 2), "seconds": s["seconds"],
                    "lines": [{"at": l["start"], "seconds": l["seconds"], "text": l["text"]} for l in s["lines"]]})
        t += s["seconds"]
    (BUILD / "timeline.json").write_text(json.dumps(out, indent=1) + "\n")
    return out, t


def main():
    step = sys.argv[1] if len(sys.argv) > 1 else ""
    if step == "narrate":
        return narrate()
    ff = A.ffmpeg_path(None)
    segs = segments(ff)
    tl, total = timeline(segs)
    if step == "plan":
        for s in tl:
            print(f"{s['startsAt']:6.1f}s  {s['id']:<14} {s['seconds']:5.1f}s  {s['source']}")
        print(f"planned length {total // 60:.0f}:{total % 60:04.1f}")
        return
    if step != "assemble":
        sys.exit(__doc__)
    slates = [s["id"] for s in segs if s["source"] == "PLACEHOLDER"]
    if slates:
        sys.exit(f"not rendered yet: {', '.join(slates)} (node video/fallback/render-terminal.mjs all)")
    (BUILD / "segments").mkdir(parents=True, exist_ok=True)
    for s in segs:
        A.segment(ff, s, BUILD / "segments" / f"{s['id']}.mp4")
        print(f"{s['id']:<14} {s['seconds']:5.1f}s  {s['source']}")
    lst = BUILD / "segments" / "list.txt"
    lst.write_text("".join(f"file '{s['id']}.mp4'\n" for s in segs))
    out = VIDEO / "fallback.mp4"
    subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst),
                    "-c", "copy", "-movflags", "+faststart", str(out)], check=True)
    length = A.media_seconds(ff, out)
    print(f"\n{out.relative_to(VIDEO.parent)}: {length // 60:.0f}:{length % 60:04.1f}")
    if length >= 300:
        sys.exit("over the 5:00 limit")


if __name__ == "__main__":
    main()
