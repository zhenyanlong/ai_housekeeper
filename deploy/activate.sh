#!/bin/bash
set -euo pipefail
base=/opt/ai-housekeeper
export PATH="$base/node/bin:$base/tools/bin:$PATH"
cd "$base"
name=${1:?release identifier}
[[ "$name" =~ ^[a-f0-9]{16}$ ]] || exit 2
release="$base/releases/$name"
if ! test -f "$release/.installed"; then
  install -d -m 755 "$release"
  tar --no-same-owner -xzf "$base/$name.tar.gz" -C "$release"
  cd "$release"
  chown -R housekeeper:housekeeper "$release"
  runuser -u housekeeper -- env PATH="$PATH" HOME=/var/lib/ai-housekeeper pnpm --filter @housekeeper/server... install --prod --frozen-lockfile --ignore-scripts --reporter=append-only
  chown -R root:root "$release"
  touch .installed
fi
cd "$base"
for unit in ai-housekeeper.service ai-housekeeper-backup.service ai-housekeeper-backup.timer; do
  install -m644 "$release/deploy/$unit" "/etc/systemd/system/$unit"
done
old=$(readlink current || true)
ln -sfn "$release" current.new
mv -Tf current.new current
systemctl daemon-reload
systemctl enable ai-housekeeper.service
systemctl restart ai-housekeeper.service
for i in $(seq 1 20); do
  if curl -fs http://127.0.0.1:3100/api/health | grep -q '"ok":true'; then
    curl -fsS http://127.0.0.1:3100/api/bootstrap
    echo
    systemctl enable --now ai-housekeeper-backup.timer
    systemctl start ai-housekeeper-backup.service
    systemctl is-active ai-housekeeper.service ai-housekeeper-backup.timer
    exit 0
  fi
  sleep 1
done
if [ -n "$old" ]; then
  ln -sfn "$old" current
  systemctl restart ai-housekeeper.service
fi
echo 'Health check failed' >&2
exit 1
