#!/bin/sh
# Daily copy of the database; songs inside are encrypted just as in the original. Keeps 14 days.
set -eu
umask 077
cd "$(dirname "$HTN_DB")/backups"
file="daily-$(date +%F).db"
rm -f "$file.part"
/opt/hold-the-note/node /opt/hold-the-note/current/server.mjs backup "$PWD/$file.part"
mv -f "$file.part" "$file"
ls -1 daily-*.db | sort | head -n -14 | xargs -r rm -f
ls -1 before-*.db 2>/dev/null | sort | head -n -5 | xargs -r rm -f
