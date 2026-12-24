#!/bin/bash
# Runs on the server as root; install.sh uploads and starts it. Touches only its own files:
# /opt/hold-the-note, /var/lib/hold-the-note, /etc/hold-the-note.env, its own units and nginx site.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/config.sh"; . "$HERE/fixed.sh"
STAMP="$(date +%Y%m%d%H%M%S)"
say() { echo "== $*"; }
stop() { echo "STOP: $*" >&2; exit 1; }
healthy() { for _ in $(seq 20); do curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && return 0; sleep 0.5; done; return 1; }

check() {
  [ "$(id -u)" = 0 ] || stop "root is needed"
  case "$(uname -m)" in x86_64) ARCH=x64;; aarch64) ARCH=arm64;; *) stop "unknown processor $(uname -m)";; esac
  nginx -t 2>/dev/null || stop "nginx configuration is already broken, not touching it"
  [ -x "$CERTBOT" ] || stop "no certbot at $CERTBOT"
  [ -d "$WEBROOT" ] || stop "no $WEBROOT"
  getent ahostsv4 "$DOMAIN" | grep -q "^$SERVER_IP " || stop "DNS: $DOMAIN does not point to $SERVER_IP yet"
  local free disk
  free=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo); disk=$(df -Pm /opt | awk 'NR==2 {print $4}')
  systemctl is-active -q hold-the-note || [ "$free" -ge "$NEED_FREE_MB" ] || stop "only $free MB of memory is free, $NEED_FREE_MB needed"
  [ "$disk" -ge 1000 ] || stop "only $disk MB of disk is free"
  systemctl is-active -q hold-the-note || ! ss -ltnH "sport = :$PORT" | grep -q . || stop "port $PORT is taken by another program"
  say "Checked: $DOMAIN, memory free $free MB, disk free $disk MB, $ARCH"
}

node_runtime() {
  NODE="$APP/node-$NODE_VERSION"
  [ -x "$NODE/bin/node" ] && return
  local sha="NODE_SHA_$ARCH" tmp; tmp="$(mktemp -d)"
  curl -fsS -m 300 -o "$tmp/node.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$ARCH.tar.xz"
  echo "${!sha}  $tmp/node.tar.xz" | sha256sum -c --quiet || stop "Node checksum does not match"
  mkdir -p "$tmp/out" "$NODE/bin"
  tar -xJf "$tmp/node.tar.xz" -C "$tmp/out" --strip-components=1
  install -m 755 "$tmp/out/bin/node" "$NODE/bin/node"; install -m 644 "$tmp/out/LICENSE" "$NODE/LICENSE"
  rm -rf "$tmp"
}

as_app() { runuser -u hold-the-note -- env -i $(cat /etc/hold-the-note.env) NODE_NO_WARNINGS=1 "$APP/node" "$APP/current/server.mjs" "$@"; }

nginx_site() { # $1 is a template; the old file comes back if nginx does not accept the new one
  local old=""; [ -f "$SITE" ] && { old="$SAVED/site-$STAMP"; cp -a "$SITE" "$old"; }
  sed -e "s/@DOMAIN@/$DOMAIN/g" -e "s/@PORT@/$PORT/g" "$HERE/$1" > "$SITE"; ln -sfn "$SITE" "$LINK"
  if nginx -t 2>"$SAVED/nginx-test.log"; then systemctl reload nginx; return; fi
  if [ -n "$old" ]; then cp -a "$old" "$SITE"; else rm -f "$LINK" "$SITE"; fi
  cat "$SAVED/nginx-test.log" >&2; stop "nginx did not accept the site, the previous configuration is back"
}

install_app() {
  check
  install -d -m 700 "$SAVED"; tar -czf "$SAVED/nginx-$STAMP.tar.gz" -C /etc nginx; say "nginx saved to $SAVED/nginx-$STAMP.tar.gz"
  id hold-the-note >/dev/null 2>&1 || useradd --system --home-dir "$STATE" --shell /usr/sbin/nologin hold-the-note
  install -d -m 755 "$APP" "$APP/releases"; install -d -m 700 -o hold-the-note -g hold-the-note "$STATE" "$STATE/backups"
  node_runtime; ln -sfn "node-$NODE_VERSION/bin/node" "$APP/node"

  printf 'HTN_DB=%s/hold-the-note.db\nHTN_PORT=%s\nHTN_ORIGIN=https://%s\n' "$STATE" "$PORT" "$DOMAIN" > /etc/hold-the-note.env; chmod 644 /etc/hold-the-note.env
  if [ -f "$STATE/hold-the-note.db" ]; then as_app backup "$STATE/backups/before-$STAMP.db"; fi

  cp -r "$HERE/../dist" "$APP/releases/$STAMP"; install -m 755 "$HERE/backup.sh" "$APP/releases/$STAMP/backup.sh"
  chown -R root:root "$APP/releases/$STAMP"; chmod -R u=rwX,go=rX "$APP/releases/$STAMP"
  local before; before="$(readlink "$APP/current" || true)"
  ln -sfn "releases/$STAMP" "$APP/current"
  install -m 644 "$HERE"/hold-the-note.service "$HERE"/hold-the-note-backup.service "$HERE"/hold-the-note-backup.timer /etc/systemd/system/
  systemctl daemon-reload; systemctl enable -q hold-the-note hold-the-note-backup.timer; systemctl restart hold-the-note; systemctl start hold-the-note-backup.timer
  if ! healthy; then
    journalctl -u hold-the-note -n 20 --no-pager >&2 || true
    if [ -n "$before" ]; then ln -sfn "$before" "$APP/current"; systemctl restart hold-the-note; healthy || true; else systemctl disable -q --now hold-the-note; fi
    stop "the new version did not start, the previous one is back"
  fi
  [ -z "$before" ] || ln -sfn "$before" "$APP/previous"
  ls -1d "$APP"/releases/* | sort | head -n -4 | xargs -r rm -rf

  if [ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
    nginx_site nginx-first.conf
    "$CERTBOT" certonly --webroot -w "$WEBROOT" -d "$DOMAIN" --non-interactive || { rm -f "$LINK" "$SITE"; systemctl reload nginx; stop "no certificate; the site is not published, the app waits on port $PORT"; }
  fi
  nginx_site nginx.conf
  say "Works: https://$DOMAIN, memory $(systemctl show -p MemoryCurrent --value hold-the-note | awk '{print int($1/1048576)}') MB"
  say "The owner's first link: deploy/install.sh invite-owner"
}

case "${1:-}" in
  check) check;;
  install) install_app;;
  rollback)
    [ -L "$APP/previous" ] || stop "there is no previous version"
    now="$(readlink "$APP/current")"; ln -sfn "$(readlink "$APP/previous")" "$APP/current"; ln -sfn "$now" "$APP/previous"
    systemctl restart hold-the-note; healthy || stop "the previous version does not answer"; say "Back to $(readlink "$APP/current")";;
  remove)
    rm -f "$LINK" "$SITE"; nginx -t 2>/dev/null && systemctl reload nginx
    systemctl disable -q --now hold-the-note hold-the-note-backup.timer || true
    rm -f /etc/systemd/system/hold-the-note{,-backup}.service /etc/systemd/system/hold-the-note-backup.timer; systemctl daemon-reload
    say "Removed. The database and its copies stay in $STATE, the certificate in /etc/letsencrypt";;
  invite-owner) as_app invite-owner;;
  *) stop "unknown command";;
esac
