# Demo Video

This directory builds the demo video of actions-tunnel from a real, green run of a `Demo` workflow. Nothing in it is mocked: the terminal scenes run real `git`, `gh` and `tar` commands against the run when you record, and the page scene is a screenshot of the run on GitHub.

The video is about a minute long, at 1280x720 and 30 frames per second, with a small GIF of the same. It has six scenes, each with a one-line caption: a title card, the diagram of the README, the workflow file and the jobs of the run in a terminal, the run on GitHub, a few lines of the log of the run in a terminal, and an end card with the install lines.

## Requirements

- `gh`, logged in, `git`, Node.js with `npx`, `tar` and `envsubst` from gettext.
- `vhs` and `ttyd`, which record the terminal, and `ffmpeg` with `ffprobe`.
- Google Chrome, which draws the cards and takes the screenshot, at the macOS path by default. Set `CHROME` to another Chrome or Chromium.
- A checkout that has the commit of the run, since the terminal shows the workflow file as it was at that commit.

## Rebuilding

1. Pick a successful run of a `Demo` workflow, such as `gh run list --workflow "Demo Socket" --status success --limit 5`.
2. Run `docs/media/demo/build.sh <run-id>` from the checkout.
3. Look at the video and the frames in `docs/media/demo/out`, and check that nothing private is on screen.

The script fails with a sentence when a tool is missing or the run did not succeed. `REPO` names another repository, `OUT` another output directory, `LOG_PATTERN` what the log scene greps for, and `CROP_Y` where the crop of the run page starts.

## Output

The script writes `actions-tunnel-demo.mp4` and `actions-tunnel-demo.gif` to `docs/media/demo/out`, which Git ignores, and the pieces it made on the way to `out/work`.

## Files

- `build.sh` renders the cards, the captions, the diagram and the screenshot, records the two tapes, and joins the scenes with `ffmpeg`.
- `demo.tape` and `logs.tape` are the [VHS](https://github.com/charmbracelet/vhs) scripts of the two terminal scenes, and `common.tape` is their shared theme, size, font and typing speed of 45 ms per character. `build.sh` fills in the run through environment variables.
- `scenes` holds the HTML of the cards and the caption bar, and the text of each caption.

## Why There Is No Video Here

A video is a binary that changes with every run, and Git keeps every version of a file forever. The video is uploaded to GitHub and embedded in the README, and this directory only holds what makes it again.
