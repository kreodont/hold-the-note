#!/bin/bash
# Runs on the owner's computer and talks to the server.
#   deploy/install.sh check          look only, change nothing
#   deploy/install.sh install        build, upload, start, certificate, nginx; run again to update
#   deploy/install.sh rollback       back to the previous version of the app
#   deploy/install.sh remove         take the site and the service away, keep the database
#   deploy/install.sh invite-owner   print a one-time link for the owner
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f deploy/config.sh ] || { echo "Copy deploy/config.example.sh to deploy/config.sh first"; exit 1; }
. deploy/config.sh
ACTION="${1:-}"
case "$ACTION" in check|install|rollback|remove|invite-owner) ;; *) sed -n '3,7p' "$0"; exit 2;; esac

neighbours() { for u in "${NEIGHBOURS[@]}"; do printf '%s %s\n' "$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$u" || true)" "$u"; done; }
BEFORE="$(neighbours)"; echo "Neighbours before:"; echo "$BEFORE"

if [ "$ACTION" = install ]; then npm run check; npm test; npm run build; fi
PACK="$(mktemp -d)"; trap 'rm -rf "$PACK"' EXIT
FILES=(deploy); [ "$ACTION" = install ] && FILES+=(dist)
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$PACK/htn.tar.gz" "${FILES[@]}"
gcloud compute scp "${GCLOUD_FLAGS[@]}" "$PACK/htn.tar.gz" "$INSTANCE:/tmp/htn.tar.gz"
gcloud compute ssh "$INSTANCE" "${GCLOUD_FLAGS[@]}" --command "set -e; D=\$(mktemp -d); trap 'rm -rf \$D' EXIT; tar -xzf /tmp/htn.tar.gz -C \$D; rm /tmp/htn.tar.gz; sudo bash \$D/deploy/server.sh $ACTION"

AFTER="$(neighbours)"; echo "Neighbours after:"; echo "$AFTER"
[ "$BEFORE" = "$AFTER" ] || { echo "ATTENTION: a neighbour answers differently than before."; [ "$ACTION" = install ] && echo "To undo: deploy/install.sh remove"; exit 1; }
if [ "$ACTION" = install ]; then curl -fsS -m 15 "https://$DOMAIN/health"; echo; curl -s -o /dev/null -w "MCP without a key (401 expected): %{http_code}\n" -X POST "https://$DOMAIN/mcp"; fi
