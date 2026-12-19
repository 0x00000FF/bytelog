#!/bin/sh
# Starts HAProxy with the site's certificate and keeps that certificate current:
#   - a real domain: lego gets a P-384 certificate from the ACME CA over HTTP-01 (port 80, which
#     HAProxy passes to lego on 127.0.0.1:8402), checks it twice a day, and HAProxy reloads without
#     dropping connections when it changes. Until the first one arrives, a self-signed one stands in.
#   - localhost (trying it out): a self-signed P-384 certificate, kept across restarts.
set -eu

SITE="${BYTELOG_SITE:?BYTELOG_SITE is not set}"
export BYTELOG_PUBLIC_HTTPS_PORT="${BYTELOG_PUBLIC_HTTPS_PORT:-443}" # where http:// redirects to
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
trap 'kill -TERM "$HAPROXY" 2>/dev/null; [ -n "${LOOP:-}" ] && kill "$LOOP" 2>/dev/null' TERM INT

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
