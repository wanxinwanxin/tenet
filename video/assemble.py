"""Assemble the demo video: recorded clips or cards, burned-in captions, and the Piper narration.

    .venv/bin/python video/assemble.py [--final] [--ffmpeg PATH]

Inputs:
  video/narration.json        scenes, spoken lines (= captions), clip paths
  video/build/narration/      one WAV per line and durations.json (video/narrate.py)
  video/build/cards/          cards, placeholder slates, caption overlays (node video/render-cards.mjs)
  video/raw/<scene>.mp4       recorded clips (browser scenes after the login; the terminal scene)

A scene whose clip is missing is shown as a labelled sample render (video/build/<scene>.sample.mp4, e.g. the
terminal scene from the sample transcript) or else its placeholder slate, and the result goes to
video/build/rough-cut.mp4. With every clip present the result is video/demo.mp4; --final refuses placeholders.
Also writes video/build/timeline.json: each scene's length and when each line is spoken, so recordings can be
paced to the narration. A line may set "at" (seconds into its scene) to sync with the action on screen.
ffmpeg: --ffmpeg, else $FFMPEG, else the static build from the imageio-ffmpeg package (needs libx264 and aac).
"""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

VIDEO = Path(__file__).resolve().parent
BUILD = VIDEO / "build"
LEAD, GAP, TAIL, FADE, CAP_HOLD = 0.6, 0.45, 0.9, 0.25, 0.3
W, H, FPS = 1280, 720, 30


def ffmpeg_path(arg):
    if arg:
        return arg
    if os.environ.get("FFMPEG"):
        return os.environ["FFMPEG"]
    import imageio_ffmpeg  # noqa: PLC0415  (only needed when no ffmpeg is given)

    return imageio_ffmpeg.get_ffmpeg_exe()


def media_seconds(ff, path):
    r = subprocess.run([ff, "-hide_banner", "-i", str(path)], capture_output=True, text=True)
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", r.stderr)
    if not m:
        sys.exit(f"cannot read the length of {path}")
    return int(m[1]) * 3600 + int(m[2]) * 60 + float(m[3])


def plan(scenes, durations, ff):
    out = []
    for sc in scenes:
        if sc.get("enabled", True) is False:
            continue
        clips = durations.get(sc["id"])
        if not clips or len(clips) != len(sc["lines"]):
            sys.exit(f"{sc['id']}: narration missing or stale; run video/narrate.py")
        lines, t = [], LEAD
        for line, c in zip(sc["lines"], clips):
            start = float(line.get("at", t))
            lines.append({"n": c["n"], "start": round(start, 2), "seconds": c["seconds"], "wav": c["file"], "text": line["text"]})
            t = start + c["seconds"] + GAP
        speech_end = max(l["start"] + l["seconds"] for l in lines)
        dur = max(float(sc.get("min", 0)), speech_end + TAIL)
        clip = VIDEO / sc["clip"] if sc.get("clip") else None
        sample = BUILD / f"{sc['id']}.sample.mp4"
        if clip and clip.exists():
            source, base = "clip", clip
            dur = max(dur, media_seconds(ff, clip))
        elif sample.exists():
            source, base = "SAMPLE", sample
            dur = max(dur, media_seconds(ff, sample))
        elif sc["kind"] == "card":
            source, base = "card", BUILD / "cards" / f"{sc['card']}.png"
        else:
            source, base = "PLACEHOLDER", BUILD / "cards" / f"slate-{sc['id']}.png"
        if not base.exists():
            sys.exit(f"{sc['id']}: {base} missing; run node video/render-cards.mjs")
        out.append({"id": sc["id"], "kind": sc["kind"], "source": source, "base": base, "seconds": round(dur, 2), "lines": lines})
    return out


def segment(ff, s, path):
    dur = s["seconds"]
    still = s["source"] not in ("clip", "SAMPLE")
    args = [ff, "-hide_banner", "-loglevel", "error", "-y"]
    args += (["-loop", "1", "-framerate", str(FPS), "-t", f"{dur}", "-i", str(s["base"])] if still else ["-i", str(s["base"])])
    for l in s["lines"]:
        args += ["-i", str(BUILD / "cards" / f"caption-{s['id']}-{l['n']}.png")]
    for l in s["lines"]:
        args += ["-i", str(BUILD / "narration" / l["wav"])]
    k = len(s["lines"])
    fc = [f"[0:v]scale={W}:{H}:force_original_aspect_ratio=decrease,pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color=0xf7f8f9,fps={FPS},"
          f"tpad=stop_mode=clone:stop_duration={dur},trim=duration={dur},setpts=PTS-STARTPTS[v0]"]
    for i, l in enumerate(s["lines"]):
        nxt = s["lines"][i + 1]["start"] if i + 1 < k else dur
        end = min(l["start"] + l["seconds"] + CAP_HOLD, nxt, dur)
        fc.append(f"[v{i}][{i + 1}:v]overlay=0:0:enable='between(t,{l['start']},{end:.2f})'[v{i + 1}]")
    fc.append(f"[v{k}]fade=t=in:st=0:d={FADE},fade=t=out:st={dur - FADE:.2f}:d={FADE},format=yuv420p[v]")
    for i, l in enumerate(s["lines"]):
        ms = int(l["start"] * 1000)
        fc.append(f"[{1 + k + i}:a]aresample=48000,aformat=channel_layouts=mono,adelay={ms}[a{i}]")
    mix = "".join(f"[a{i}]" for i in range(k))
    fc.append(f"{mix}amix=inputs={k}:normalize=0:duration=longest,apad,atrim=0:{dur},aformat=channel_layouts=stereo[a]" if k > 1
              else f"[a0]apad,atrim=0:{dur},aformat=channel_layouts=stereo[a]")
    args += ["-filter_complex", ";".join(fc), "-map", "[v]", "-map", "[a]", "-t", f"{dur}",
             "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-r", str(FPS),
             "-c:a", "aac", "-b:a", "160k", "-ar", "48000", str(path)]
    subprocess.run(args, check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--final", action="store_true", help="fail if any scene is still a placeholder")
    ap.add_argument("--ffmpeg")
    a = ap.parse_args()
    ff = ffmpeg_path(a.ffmpeg)
    scenes = json.loads((VIDEO / "narration.json").read_text())["scenes"]
    durations = json.loads((BUILD / "narration" / "durations.json").read_text())
    segs = plan(scenes, durations, ff)
    missing = [s["id"] for s in segs if s["source"] in ("PLACEHOLDER", "SAMPLE")]
    if a.final and missing:
        sys.exit(f"--final: still placeholders: {', '.join(missing)}")
    (BUILD / "segments").mkdir(parents=True, exist_ok=True)
    t = 0.0
    timeline = []
    for s in segs:
        p = BUILD / "segments" / f"{s['id']}.mp4"
        segment(ff, s, p)
        timeline.append({"id": s["id"], "kind": s["kind"], "source": s["source"], "startsAt": round(t, 2), "seconds": s["seconds"],
                         "lines": [{"at": l["start"], "seconds": l["seconds"], "text": l["text"]} for l in s["lines"]]})
        print(f"{t:6.1f}s  {s['id']:<14} {s['seconds']:5.1f}s  {s['source']}")
        t += s["seconds"]
    (BUILD / "timeline.json").write_text(json.dumps(timeline, indent=1) + "\n")
    out = (VIDEO / "demo.mp4") if not missing else (BUILD / "rough-cut.mp4")
    lst = BUILD / "segments" / "list.txt"
    lst.write_text("".join(f"file '{s['id']}.mp4'\n" for s in segs))
    subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst),
                    "-c", "copy", "-movflags", "+faststart", str(out)], check=True)
    total = media_seconds(ff, out)
    print(f"\n{out.relative_to(VIDEO.parent)}: {total // 60:.0f}:{total % 60:04.1f}")
    if missing:
        print(f"placeholders ({len(missing)}): {', '.join(missing)}. Record them, then run again.")
    if total >= 300:
        sys.exit("over the 5:00 limit")
    if total > 190:
        print("warning: longer than the 3:10 target")


if __name__ == "__main__":
    main()
