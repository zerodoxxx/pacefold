#!/bin/zsh

cd -- "${0:A:h}" || exit 1

args=(--port 0 --open)

choice=$(osascript <<'APPLESCRIPT'
set answer to display dialog "Choose which exports to use for this session." buttons {"Cancel", "Apple Health", "More options"} default button "Apple Health" cancel button "Cancel"
if button returned of answer is "More options" then
  set answer to display dialog "Choose which exports to use for this session." buttons {"Cancel", "Strong", "Both"} default button "Both" cancel button "Cancel"
end if
return button returned of answer
APPLESCRIPT
) || exit 0

case "$choice" in
  'Apple Health'|'Strong'|'Both') ;;
  *) print -u2 'No supported export choice was selected. Pacefold was not started.'; exit 1 ;;
esac

if [[ "$choice" == 'Apple Health' || "$choice" == 'Both' ]]; then
  apple_path=$(osascript <<'APPLESCRIPT'
set selectedFile to choose file with prompt "Choose the Apple Health export.xml file."
return POSIX path of selectedFile
APPLESCRIPT
  ) || exit 0
  args+=(--apple "$apple_path")
fi
if [[ "$choice" == 'Strong' || "$choice" == 'Both' ]]; then
  strong_path=$(osascript <<'APPLESCRIPT'
set selectedFile to choose file with prompt "Choose the Strong workout export CSV file."
return POSIX path of selectedFile
APPLESCRIPT
  ) || exit 0
  args+=(--strong "$strong_path")
fi

print 'Checking the selected exports. This can take a moment.'
print 'Starting Pacefold. Press Control-C to stop Pacefold.'
exec python3 -B -c 'import sys; sys.path.insert(0, "product"); import serve; raise SystemExit(serve.main(selected_only=True))' "${args[@]}"
