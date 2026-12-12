#!/bin/bash
# On a dedicated Ubuntu host, run "bash https-ip.sh <IPv4> challenge" first.
# "issue" registers with Let's Encrypt and requests a public IP certificate.
case "${2:-}" in
challenge)
set -euo pipefail
addr="$1"
[[ "$addr" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || exit 2
chown -R root:root /opt/ai-housekeeper/node-v22.24.0-linux-x64
install -d -m755 /var/www/ai-housekeeper/.well-known/acme-challenge
printf 'housekeeper-ready\n' >/var/www/ai-housekeeper/.well-known/acme-challenge/check
cat >/etc/nginx/conf.d/ai-housekeeper-http.conf <<EOF
server {
    listen 80;
    server_name $addr;
    server_tokens off;
    location ^~ /.well-known/acme-challenge/ { root /var/www/ai-housekeeper; }
    location / { return 308 https://$addr\$request_uri; }
}
EOF
nginx -t
systemctl reload nginx
;;
issue)
set -euo pipefail
addr="$1"
[[ "$addr" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || exit 2
bin=/opt/ai-housekeeper/certbot/bin/certbot
cert=ai-housekeeper
renewhook=/opt/ai-housekeeper/reload-https.sh
cat >"$renewhook" <<'HOOK'
#!/bin/sh
set -e
/usr/sbin/nginx -t
/usr/bin/systemctl reload nginx
HOOK
chmod 750 "$renewhook"
"$bin" certonly --non-interactive --agree-tos --register-unsafely-without-email --cert-name "$cert" --preferred-profile shortlived --webroot -w /var/www/ai-housekeeper --ip-address "$addr" --keep-until-expiring
cat >/etc/nginx/conf.d/ai-housekeeper-https.conf <<EOF
server {
    listen 443 ssl;
    server_name $addr;
    server_tokens off;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_certificate /etc/letsencrypt/live/$cert/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$cert/privkey.pem;
    if (\$host != "$addr") { return 421; }
    access_log off;
    client_max_body_size 13m;
    location / {
        proxy_http_version 1.1;
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Connection "";
        proxy_read_timeout 300s;
        proxy_buffering off;
        proxy_cache off;
    }
}
EOF
nginx -t
systemctl reload nginx
cat >/etc/systemd/system/ai-housekeeper-renew.service <<EOF
[Unit]
Description=Renew IP certificate for AI Housekeeper
After=network-online.target

[Service]
Type=oneshot
ExecStart=$bin renew --cert-name $cert --quiet --deploy-hook $renewhook
EOF
cat >/etc/systemd/system/ai-housekeeper-renew.timer <<'EOF'
[Unit]
Description=Check IP certificate twice a day

[Timer]
OnCalendar=*-*-* 01,13:42:00
RandomizedDelaySec=1800
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now ai-housekeeper-renew.timer
systemctl start ai-housekeeper-renew.service
systemctl is-active nginx ai-housekeeper ai-housekeeper-renew.timer ai-housekeeper-backup.timer
openssl x509 -in "/etc/letsencrypt/live/$cert/fullchain.pem" -noout -dates -issuer
curl --fail --silent --show-error --retry-connrefused --retry 2 --connect-to "$addr:443:127.0.0.1:443" "https://$addr/api/health"
;;
*) exit 2 ;;
esac
