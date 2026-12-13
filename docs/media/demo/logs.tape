# Scene 5: a few real lines of the log of the same run, read through the GitHub API. The sort drops the lines that a rerun repeats.
# build.sh fills in the variables from the run and writes the recording to ${OUT}/work/terminal-logs.mp4.
Output "${OUT}/work/terminal-logs.mp4"
Source "${COMMON_TAPE}"

Type "gh api repos/${REPO}/actions/runs/${RUN_ID}/logs | tar -xOf - \"
Enter
Type "  | grep -E '${LOG_PATTERN}' | cut -c30- | sort -u"
Sleep 700ms
Enter
Sleep 8s
