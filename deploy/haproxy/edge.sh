#!/bin/sh
# Starts HAProxy with the site's certificate and keeps that certificate current:
#   - a real domain: lego gets a P-384 certificate from the ACME CA over HTTP-01 (port 80, which
#     HAProxy passes to lego on 127.0.0.1:8402), checks it twice a day, and HAProxy reloads without
#     dropping connections when it changes. Until the first one arrives, a self-signed one stands in.
#   - localhost (trying it out): a self-signed P-384 certificate, kept across restarts.
# Behind Cloudflare (BYTELOG_CLOUDFLARE=on, or only to refuse everyone else) it keeps Cloudflare's
# address ranges current too: fetched at start and daily, the copy in the image when that fails.
set -eu

SITE="${BYTELOG_SITE:?BYTELOG_SITE is not set}"
export BYTELOG_PUBLIC_HTTPS_PORT="${BYTELOG_PUBLIC_HTTPS_PORT:-443}" # where http:// redirects to

# The config tests whether BYTELOG_CLOUDFLARE is defined at all: empty means off.
case "${BYTELOG_CLOUDFLARE:-}" in
  "" | off | no | false | 0) unset BYTELOG_CLOUDFLARE ;;
  on | yes | true | 1) export BYTELOG_CLOUDFLARE=on ;;
  only) export BYTELOG_CLOUDFLARE=only ;;
  *) echo "edge: BYTELOG_CLOUDFLARE must be on, only or empty" >&2; exit 1 ;;
esac
CF_LIST=/run/edge/cloudflare.lst

# Cloudflare's ranges into $CF_LIST: the published lists when they can be read and look right.
cloudflare_ranges() {
  tmp=$CF_LIST.new
  if { curl -sf --max-time 15 https://www.cloudflare.com/ips-v4 && echo && curl -sf --max-time 15 https://www.cloudflare.com/ips-v6 && echo; } 2>/dev/null \
       | grep -E '^[0-9a-fA-F:.]+/[0-9]{1,3}$' > "$tmp" && [ "$(wc -l < "$tmp")" -ge 10 ]; then
    :
  else
    grep -v '^#' /usr/local/etc/haproxy/cloudflare-ips.lst > "$tmp"
    echo "edge: using the Cloudflare ranges in the image" >&2
  fi
  if cmp -s "$tmp" "$CF_LIST" 2>/dev/null; then rm -f "$tmp"; return 1; fi
  mv "$tmp" "$CF_LIST"
}
if [ -n "${BYTELOG_CLOUDFLARE:-}" ]; then cloudflare_ranges || true; fi
PEM=/run/edge/site.pem
LEGO_DIR=/data/lego
CERT="$LEGO_DIR/certificates/$SITE.crt"
KEY="$LEGO_DIR/certificates/$SITE.key"

self_signed() { # $1: where to keep it
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes -days 397 \
    -subj "/CN=$SITE" -addext "subjectAltName=DNS:$SITE" \
    -keyout /run/edge/self.key -out /run/edge/self.crt 2>/dev/null
  cat /run/edge/self.crt /run/edge/self.key > "$1"
  rm -f /run/edge/self.crt /run/edge/self.key
}

bundle() { cat "$CERT" "$KEY" > "$PEM.tmp" && mv "$PEM.tmp" "$PEM"; }

acme() {
  lego --path "$LEGO_DIR" run --accept-tos --key-type EC384 --domains "$SITE" \
    --http --http.address 127.0.0.1:8402 --renew-days 30 --no-random-sleep \
    ${BYTELOG_ACME_EMAIL:+--email "$BYTELOG_ACME_EMAIL"} \
    ${BYTELOG_ACME_SERVER:+--server "$BYTELOG_ACME_SERVER"}
}

case "$SITE" in
  localhost | *.localhost)
    [ -s /data/self-signed.pem ] || self_signed /data/self-signed.pem
    cp /data/self-signed.pem "$PEM"
    ACME=no ;;
  *)
    # Browsers remember HSTS per host name; a real domain gets it, localhost never does.
    export BYTELOG_HSTS=1
    if [ -s "$CERT" ] && [ -s "$KEY" ]; then bundle; else self_signed "$PEM"; fi
    ACME=yes ;;
esac

haproxy -W -db -f /usr/local/etc/haproxy/haproxy.cfg &
HAPROXY=$!
trap 'kill -TERM "$HAPROXY" 2>/dev/null; [ -n "${LOOP:-}" ] && kill "$LOOP" 2>/dev/null; [ -n "${CF_LOOP:-}" ] && kill "$CF_LOOP" 2>/dev/null' TERM INT

if [ -n "${BYTELOG_CLOUDFLARE:-}" ]; then
  ( while sleep 86400; do
      if cloudflare_ranges; then kill -USR2 "$HAPROXY" && echo "edge: Cloudflare's ranges changed; reloaded"; fi
    done ) &
  CF_LOOP=$!
fi

if [ "$ACME" = yes ]; then
  (
    sleep 2
    while :; do
      before=$(cat "$CERT" 2>/dev/null | sha256sum)
      if acme; then
        after=$(cat "$CERT" 2>/dev/null | sha256sum)
        if [ "$before" != "$after" ]; then bundle && kill -USR2 "$HAPROXY" && echo "edge: certificate for $SITE loaded"; fi
        sleep 43200
      else
        echo "edge: could not get a certificate for $SITE; trying again in 10 minutes" >&2
        sleep 600
      fi
    done
  ) &
  LOOP=$!
fi

wait "$HAPROXY"
