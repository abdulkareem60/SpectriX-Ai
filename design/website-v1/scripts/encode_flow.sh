#!/usr/bin/env bash
# Encode Google Flow clips (illustrative, AI-generated) for the website.
# usage: encode_flow.sh <in dir with <name>.mp4> <frontend/public/marketing dir> name [name ...]
# Each 8 s clip becomes a 7.5 s seamless loop: its last 0.5 s cross-fades into its first frame.
set -euo pipefail
IN=$1; OUT=$2; shift 2
for k in "$@"; do
  src="$IN/$k.mp4"
  loop="$IN/$k-loop.mp4"
  ffmpeg -y -loglevel error -i "$src" -filter_complex \
    "[0:v]trim=0.5:8,setpts=PTS-STARTPTS[main];[0:v]trim=0:0.5,setpts=PTS-STARTPTS[head];[main][head]xfade=transition=fade:duration=0.5:offset=7.0,format=yuv420p[v]" \
    -map "[v]" -an -c:v libx264 -crf 14 -preset fast "$loop"
  ffmpeg -y -loglevel error -i "$loop" -an -vf scale=960:-2 -c:v libx264 -preset slow -crf 28 -pix_fmt yuv420p -movflags +faststart "$OUT/flow-$k-960.mp4"
  ffmpeg -y -loglevel error -i "$loop" -an -vf scale=960:-2 -c:v libvpx-vp9 -b:v 0 -crf 46 -row-mt 1 "$OUT/flow-$k-960.webm"
  ffmpeg -y -loglevel error -i "$loop" -an -vf scale=640:-2 -c:v libx264 -preset slow -crf 29 -pix_fmt yuv420p -movflags +faststart "$OUT/flow-$k-640.mp4"
  ffmpeg -y -loglevel error -ss 1 -i "$loop" -frames:v 1 -vf scale=960:-2 -q:v 5 "$OUT/flow-$k-poster.jpg"
  echo "$k: $(du -k "$OUT/flow-$k-960.mp4" "$OUT/flow-$k-960.webm" "$OUT/flow-$k-640.mp4" | awk '{printf "%s KB ", $1}')"
done
