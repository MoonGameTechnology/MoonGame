#!/bin/bash
# Build a new key directory offline. Never replace keys on a running host.
set -euo pipefail
umask 077
out=${1:?absolute path outside the repository}
[[ $out == /* && ! -e $out ]] || exit 1
mkdir -m 700 "$out"
cd "$out"
mkdir issuer gateway
openssl genpkey -algorithm Ed25519 -out issuer/session.pem
openssl pkey -in issuer/session.pem -pubout -out issuer/session.pub
cp issuer/session.pub gateway/
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout ca.key -out ca.crt -days 1825 -subj '/CN=Averion internal auth' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign'
for side in issuer gateway; do
  name=auth usage=serverAuth
  if [[ $side == gateway ]]; then name=game; usage=clientAuth; fi
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -keyout "$side/tls.key" -out "$side.csr" -subj "/CN=$name"
  printf 'basicConstraints=critical,CA:FALSE\nsubjectAltName=DNS:%s\nextendedKeyUsage=%s\n' "$name" "$usage" > "$side.ext"
  openssl x509 -req -in "$side.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -out "$side/tls.crt" -days 365 -extfile "$side.ext"
  cp ca.crt "$side/"
  rm "$side.csr" "$side.ext"
done
for key in AUTH_IDENTITY_PASSWORD AUTH_VAULT_PASSWORD AUTH_STATE_SECRET; do
  printf '%s=%s\n' "$key" "$(openssl rand -hex 32)" >> auth.env
done
if [[ $EUID -eq 0 ]]; then chown -R 65532:65532 issuer gateway; fi
