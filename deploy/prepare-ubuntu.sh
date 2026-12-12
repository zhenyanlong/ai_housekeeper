#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
install -d -m 755 /opt/ai-housekeeper /opt/ai-housekeeper/releases
cd /opt/ai-housekeeper
if ! id housekeeper >/dev/null 2>&1; then useradd --system --home-dir /var/lib/ai-housekeeper --shell /usr/sbin/nologin housekeeper; fi
install -d -m 700 -o housekeeper -g housekeeper /var/lib/ai-housekeeper
install -d -m 700 /etc/ai-housekeeper
if ! test -e /etc/ai-housekeeper/server.env; then
  (umask 077; printf 'ENCRYPTION_SECRET=%s\nSETUP_CODE=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 12)" > /etc/ai-housekeeper/server.env)
fi
echo prepared
if ! test -x node-v22.24.0-linux-x64/bin/node; then
  archive=node-v22.24.0-linux-x64.tar.xz
  curl -fLsS --retry 2 --max-time 100 "https://nodejs.org/dist/v22.24.0/$archive" -o "$archive"
  echo "d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2  $archive" | sha256sum -c -
  tar --no-same-owner -xf "$archive"
fi
ln -sfn node-v22.24.0-linux-x64 node
export PATH="/opt/ai-housekeeper/node/bin:$PATH"
node -v
if ! test -e /opt/ai-housekeeper/tools/bin/pnpm; then npm install --no-audit --no-fund --ignore-scripts --prefix /opt/ai-housekeeper/tools -g pnpm@10.34.4; fi
/opt/ai-housekeeper/tools/bin/pnpm --version
apt-get -qq update >/var/log/ai-housekeeper-install.log 2>&1
apt-get install -qqy --no-install-recommends nginx python3-venv >>/var/log/ai-housekeeper-install.log 2>&1
nginx -v
python3 -m venv /opt/ai-housekeeper/certbot
/opt/ai-housekeeper/certbot/bin/pip --disable-pip-version-check install --quiet --timeout 25 'certbot>=5.4,<7'
/opt/ai-housekeeper/certbot/bin/certbot --version
echo prepared-all
