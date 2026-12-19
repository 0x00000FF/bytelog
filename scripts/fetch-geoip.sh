#!/usr/bin/env sh
# Downloads the DB-IP Lite city and ASN databases (CC BY 4.0, monthly, no account needed) to where
# the API looks for them (GeoIP:CityPath / GeoIP:AsnPath). Run it again each month to stay current.
set -eu
dir="${1:-backend/Bytelog.Api/storage/geoip}"
mkdir -p "$dir"
for kind in city asn; do
  for month in "$(date -u +%Y-%m)" "$(date -u -v-1m +%Y-%m 2>/dev/null || date -u -d '1 month ago' +%Y-%m)"; do
    if curl -sfL -o "$dir/dbip-$kind-lite.mmdb.gz" "https://download.db-ip.com/free/dbip-$kind-lite-$month.mmdb.gz"; then
      gunzip -f "$dir/dbip-$kind-lite.mmdb.gz"
      echo "dbip-$kind-lite $month -> $dir"
      break
    fi
  done
done
