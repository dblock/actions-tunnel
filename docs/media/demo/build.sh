#!/usr/bin/env bash
# Records the demo video of a real run of a Demo workflow. Usage: docs/media/demo/build.sh <run-id>
# Environment: REPO (default dblock/actions-tunnel), OUT (default docs/media/demo/out), CHROME (path of Chrome),
# LOG_PATTERN (what the log scene greps for), CROP_Y (top of the crop of the Actions page, default 185).
set -euo pipefail

fail() {
  echo "$1" >&2
  exit 1
}

[ $# -eq 1 ] && [[ "$1" =~ ^[0-9]+$ ]] || fail "Usage: docs/media/demo/build.sh <run-id>, where the run id is a number."
RUN_ID="$1"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE" && git rev-parse --show-toplevel)"
REPO="${REPO:-dblock/actions-tunnel}"
OUT="${OUT:-$HERE/out}"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
LOG_PATTERN="${LOG_PATTERN:-serves|is at|heard}"
CROP_Y="${CROP_Y:-185}"
WORK="$OUT/work"

for tool in gh git node npx vhs ttyd ffmpeg ffprobe envsubst tar; do
  command -v "$tool" >/dev/null || fail "The tool $tool is required, and it is not installed."
done
[ -x "$CHROME" ] || fail "Google Chrome is required at $CHROME. Set CHROME to another Chrome or Chromium."

mkdir -p "$WORK"
cd "$ROOT"

echo "Reading run $RUN_ID of $REPO."
info="$(gh run view "$RUN_ID" -R "$REPO" --json conclusion,headSha,workflowName,url --jq '[.conclusion,.headSha,.workflowName,.url]|@tsv')" ||
  fail "The run $RUN_ID of $REPO could not be read with gh."
IFS=$'\t' read -r conclusion SHA workflow_name url <<<"$info"
[ "$conclusion" = "success" ] || fail "The run $RUN_ID did not succeed, and the demo shows only green runs."
WORKFLOW_PATH="$(gh api "repos/$REPO/actions/runs/$RUN_ID" --jq .path)"
SHA="${SHA:0:7}"
git cat-file -e "$SHA:$WORKFLOW_PATH" 2>/dev/null ||
  fail "The commit $SHA of the run is not in this checkout. Fetch it with git fetch, and run the script again."
echo "The run is $url, of the workflow $workflow_name at $SHA."

# The lines of the host step and of the worker step of the workflow, as they were at the commit of the run.
workflow="$(git show "$SHA:$WORKFLOW_PATH")"
HOST_LINES="$(awk '/- name: Host/ && !s { s = NR } s && !e && NR > s && /^$/ { e = NR - 1 } END { if (s && e) print s "," e }' <<<"$workflow")"
WORK_LINES="$(awk '/uses: \.\/(work|join)/ && !u { u = NR; n = NR; while (n > 0 && lines[n] !~ /- name:/) n-- ; s = n } /run: node demo\// && u && !e { e = NR } { lines[NR] = $0 } END { if (s && e) print s "," e }' <<<"$workflow")"
[ -n "$HOST_LINES" ] && [ -n "$WORK_LINES" ] ||
  fail "The host step and the worker step could not be found in $WORKFLOW_PATH."

chrome() {
  "$CHROME" --headless=new --no-sandbox --hide-scrollbars --force-device-scale-factor=1 "$@" >/dev/null 2>&1
}

shot() { # shot <url> <png> <height>
  chrome --window-size=1280,"$3" --virtual-time-budget=20000 --screenshot="$2" "$1"
}

card() { # card <html file> <png>
  shot "file://$1" "$2" 720
}

caption() { # caption <scenes file> <png>
  local text
  text="$(node -p 'encodeURIComponent(require("fs").readFileSync(process.argv[1], "utf8").trim())' "$1")"
  chrome --window-size=1280,60 --screenshot="$2" "file://$HERE/scenes/caption.html?text=$text"
}

echo "Rendering the cards and the captions."
card "$HERE/scenes/title.html" "$WORK/title.png"
card "$HERE/scenes/end.html" "$WORK/end.png"
for name in diagram workflow screenshot logs; do
  caption "$HERE/scenes/$name.txt" "$WORK/caption-$name.png"
done

echo "Rendering the diagram of the README."
awk '/^```mermaid/ { on = 1; next } /^```/ { on = 0 } on' "$ROOT/README.md" >"$WORK/diagram.mmd"
[ -s "$WORK/diagram.mmd" ] || fail "README.md has no mermaid diagram."
printf '{"executablePath":"%s","args":["--no-sandbox"]}\n' "$CHROME" >"$WORK/puppeteer.json"
PUPPETEER_SKIP_DOWNLOAD=1 npx -y @mermaid-js/mermaid-cli@latest -q -i "$WORK/diagram.mmd" -o "$WORK/diagram.png" \
  -p "$WORK/puppeteer.json" -b white -s 2

echo "Taking a screenshot of the run page."
shot "https://github.com/$REPO/actions/runs/$RUN_ID" "$WORK/run-full.png" 1100 ||
  fail "The screenshot of the run page failed."

echo "Recording the terminal."
export OUT RUN_ID REPO SHA WORKFLOW_PATH HOST_LINES WORK_LINES LOG_PATTERN
export COMMON_TAPE="$HERE/common.tape"
for tape in demo logs; do
  # shellcheck disable=SC2016 # envsubst takes the names of the variables, which must not expand here.
  envsubst '${OUT} ${RUN_ID} ${REPO} ${SHA} ${WORKFLOW_PATH} ${HOST_LINES} ${WORK_LINES} ${LOG_PATTERN} ${COMMON_TAPE}' \
    <"$HERE/$tape.tape" >"$WORK/$tape.tape"
  vhs "$WORK/$tape.tape" >"$WORK/$tape.log" 2>&1 || fail "vhs failed, and $WORK/$tape.log says why."
done

echo "Joining the scenes."
enc=(-r 30 -c:v libx264 -pix_fmt yuv420p -preset medium -crf 20)
still() { # still <png> <seconds> <mp4>
  ffmpeg -v error -y -loop 1 -framerate 30 -i "$1" -t "$2" "${enc[@]}" "$3"
}
fit() { # fit <video or png> <caption png> <seconds> <mp4>: a 1280x660 picture with a caption bar below
  ffmpeg -v error -y -i "$1" -loop 1 -framerate 30 -i "$2" -t "$3" -filter_complex \
    "[0:v]fps=30,scale=1280:660:force_original_aspect_ratio=decrease,pad=1280:660:(ow-iw)/2:(oh-ih)/2:color=white,tpad=stop_mode=clone:stop_duration=60[a];[a][1:v]vstack=inputs=2:shortest=1[v]" \
    -map "[v]" -t "$3" "${enc[@]}" "$4"
}

# The screenshot is cropped to the summary and the jobs.
ffmpeg -v error -y -i "$WORK/run-full.png" -vf "crop=1280:660:0:$CROP_Y" "$WORK/run.png"

still "$WORK/title.png" 5 "$WORK/s1.mp4"
fit "$WORK/diagram.png" "$WORK/caption-diagram.png" 5 "$WORK/s2.mp4"
fit "$WORK/terminal-workflow.mp4" "$WORK/caption-workflow.png" 17 "$WORK/s3.mp4"
fit "$WORK/run.png" "$WORK/caption-screenshot.png" 9 "$WORK/s4.mp4"
fit "$WORK/terminal-logs.mp4" "$WORK/caption-logs.png" 15 "$WORK/s5.mp4"
still "$WORK/end.png" 5 "$WORK/s6.mp4"

: >"$WORK/list.txt"
for n in 1 2 3 4 5 6; do echo "file 's$n.mp4'" >>"$WORK/list.txt"; done
ffmpeg -v error -y -f concat -safe 0 -i "$WORK/list.txt" -c copy -movflags +faststart "$OUT/actions-tunnel-demo.mp4"

echo "Making the GIF."
ffmpeg -v error -y -i "$OUT/actions-tunnel-demo.mp4" -vf "fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" \
  "$OUT/actions-tunnel-demo.gif"

duration="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT/actions-tunnel-demo.mp4")"
echo "Wrote $OUT/actions-tunnel-demo.mp4 and $OUT/actions-tunnel-demo.gif, $duration seconds."
awk -v d="$duration" 'BEGIN { exit !(d >= 60) }' && echo "The video is not under 60 seconds, so shorten the pauses in the tapes." >&2
exit 0
