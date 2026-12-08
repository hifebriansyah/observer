#!/bin/bash
# Run inside WSL by the Windows agent. Prints one line per item:
#   svc|<name>|<state>
#   site|<folder>|<url>|<commit>|<http status>
for u in apache2 nginx mysql mariadb postgresql avahi-daemon mdns-folders ssh docker; do
  systemctl list-unit-files "$u.service" --no-legend 2>/dev/null | grep -q . || continue
  echo "svc|$u|$(systemctl is-active "$u" 2>/dev/null)"
done
[ -d /var/www ] || exit 0
DOMAIN=$( . /etc/default/mdns-folders 2>/dev/null; echo "${DOMAIN:-$(hostname -s | tr 'A-Z' 'a-z')}" )
for d in /var/www/*/; do
  [ -d "$d" ] || continue
  n=$(basename "$d")
  [ "$n" = html ] && continue
  c=$(git -C "$d" rev-parse --short HEAD 2>/dev/null)
  s=$(curl -s -o /dev/null -m 3 -w '%{http_code}' -H "Host: $n.$DOMAIN.local" http://127.0.0.1/ 2>/dev/null)
  echo "site|$n|$n.$DOMAIN.local|$c|$s"
done
