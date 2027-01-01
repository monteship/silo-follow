#!/bin/sh
# Run all tests, every part side by side on its own throw-away Silo (about a minute). Needs python3 and /opt/silo/silo.
# On this machine:  sh test/run.sh
# Somewhere else:   sh test/run.sh ssh myserver            (any command that runs "sh" there)
cd "$(dirname "$0")/.." || exit
{
    echo 'dir=$(mktemp -d) && cd "$dir" && base64 -d << "END" | tar xzf - --no-same-owner'
    tar czf - follow helper test | base64
    cat << 'SCRIPT'
END
user=""
if [ "$(id -u)" = 0 ]; then chown -R silo "$dir"; user="runuser -u silo --"; fi      # never as root
export PYTHONDONTWRITEBYTECODE=1
parts=$(python3 test/run.py)
for p in $parts; do $user timeout 150 python3 test/run.py "$p" > "$p.out" 2>&1 < /dev/null & done
wait
all=0 good=0
for p in $parts; do
    cat "$p.out"
    all=$((all + 1))
    if grep -q "^ALL PASSED" "$p.out"; then good=$((good + 1)); fi
done
cd / && rm -rf "$dir"
echo "$good of $all parts passed"
[ "$good" = "$all" ]
SCRIPT
} | "${@:-env}" sh
