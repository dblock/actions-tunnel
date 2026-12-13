# Scene 3: the real workflow file at the commit of the run, and the real jobs of the run.
# build.sh fills in the variables from the run and writes the recording to ${OUT}/work/terminal-workflow.mp4.
Output "${OUT}/work/terminal-workflow.mp4"
Source "${COMMON_TAPE}"

Type "git show ${SHA}:${WORKFLOW_PATH} | sed -n '${HOST_LINES}p;${WORK_LINES}p'"
Sleep 700ms
Enter
Sleep 4s
Ctrl+L
Sleep 300ms

Type "gh run view ${RUN_ID} -R ${REPO}"
Sleep 700ms
Enter
Sleep 4500ms
