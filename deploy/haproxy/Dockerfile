# syntax=docker/dockerfile:1
# The edge: HAProxy (TLS with OpenSSL 3.5) and lego, which gets and renews the certificate.
FROM goacme/lego:v5 AS lego

FROM haproxy:3.4-alpine
USER root
RUN apk add --no-cache openssl curl
COPY --from=lego /lego /usr/local/bin/lego
COPY haproxy.cfg cloudflare-ips.lst /usr/local/etc/haproxy/
COPY edge.sh /usr/local/bin/edge.sh
RUN chmod 0755 /usr/local/bin/edge.sh \
 && mkdir -p /data /run/edge \
 && chown haproxy:haproxy /data /run/edge
USER haproxy
VOLUME ["/data"]
EXPOSE 80 443
ENTRYPOINT ["/usr/local/bin/edge.sh"]
