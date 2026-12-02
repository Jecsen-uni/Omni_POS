#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
suffix=${work##*.}
suffix=${suffix,,}
export COMPOSE_PROJECT_NAME="omni-drill-$suffix"
registry_container="$COMPOSE_PROJECT_NAME-registry"
export APP_IMAGE=omni-drill:placeholder
compose=(docker compose --env-file "$work/.env" -f "$work/compose.yaml")

cleanup() {
  "${compose[@]}" down --volumes >/dev/null 2>&1 || true
  docker rm -f "$registry_container" >/dev/null 2>&1 || true
  if [[ -n "${registry:-}" ]]; then
    docker image rm "$registry/omni:healthy" "$registry/omni:failed" >/dev/null 2>&1 || true
  fi
  rm -f -- "$work/compose.yaml" "$work/deploy.sh" "$work/.env" "$work/.active-image" "$work/.release.lock"
  rmdir -- "$work"
}
trap cleanup EXIT
cp "$root/deploy/compose.yaml" "$root/deploy/deploy.sh" "$work"
printf 'POSTGRES_PASSWORD=local-drill-pass-only\nPOS_PORT=0\n' > "$work/.env"

docker run -d --network host --name "$registry_container" \
  -e REGISTRY_HTTP_ADDR=127.0.0.1:0 registry:2 >/dev/null
for ((attempt = 0; attempt < 20; attempt++)); do
  registry=$(docker logs "$registry_container" 2>&1 | sed -nE 's/.*listening on (127\.0\.0\.1:[0-9]+).*/\1/p' | tail -n 1)
  [[ -n $registry ]] && break
  sleep 1
done
[[ -n $registry ]] || { docker logs "$registry_container"; exit 1; }

docker build -t "$registry/omni:healthy" "$root"
{
  sed '/^CMD /d' "$root/Dockerfile"
  printf '%s\n' 'CMD ["node", "-e", "require(\"node:http\").createServer((_, r) => r.writeHead(503).end(\"drill failure\")).listen(3000, \"0.0.0.0\")"]'
} | docker build -f - -t "$registry/omni:failed" "$root"
docker push "$registry/omni:healthy"
docker push "$registry/omni:failed"
healthy=$(docker image inspect --format '{{index .RepoDigests 0}}' "$registry/omni:healthy")
failed=$(docker image inspect --format '{{index .RepoDigests 0}}' "$registry/omni:failed")

bash "$work/deploy.sh" "$healthy"
export APP_IMAGE=$healthy
export OWNER_EMAIL=owner@rollback.test OWNER_NAME='Rollback Owner' OWNER_PASSWORD='LocalRollbackOnly2026!'
"${compose[@]}" run --rm --no-deps -e OWNER_EMAIL -e OWNER_NAME -e OWNER_PASSWORD app node src/bootstrap-owner.js

smoke() {
  "${compose[@]}" exec -T -e OWNER_PASSWORD -e OWNER_EMAIL -e RECEIPT_ID app node --input-type=module
}
export RECEIPT_ID=''
RECEIPT_ID=$(smoke <<'EOF'
const base = 'http://127.0.0.1:3000'
async function send(path, method, body, extra = {}) {
  const response = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body)
  })
  if (!response.ok) throw new Error(await response.text())
  return response
}
const login = await send('/api/session', 'POST', { email: process.env.OWNER_EMAIL, password: process.env.OWNER_PASSWORD })
const cookie = login.headers.get('set-cookie')
if (!cookie.includes('; Secure')) throw new Error('Production cookie must be secure.')
const auth = { Cookie: cookie.split(';')[0] }
const product = await (await send('/api/products', 'POST', { name: 'Drill Item', sku: 'DRILL', priceCents: 500, stock: 3 }, auth)).json()
const receipt = await (await send('/api/sales', 'POST', { items: [{ productId: product.id, quantity: 1 }] },
  { ...auth, 'Idempotency-Key': crypto.randomUUID() })).json()
console.log(receipt.id)
EOF
)

failure=0
bash "$work/deploy.sh" "$failed" || failure=$?
[[ $failure == 1 && $(<"$work/.active-image") == "$healthy" ]]
container=$("${compose[@]}" ps -q app)
[[ $(docker inspect --format '{{.Config.Image}}' "$container") == "$healthy" ]]
smoke <<'EOF'
const base = 'http://127.0.0.1:3000'
const signup = await fetch(base + '/api/session', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: process.env.OWNER_EMAIL, password: process.env.OWNER_PASSWORD })
})
if (!signup.ok) throw new Error('Owner could not sign in after rollback.')
const headers = { Cookie: signup.headers.get('set-cookie').split(';')[0] }
const receipt = await fetch(base + '/api/sales/' + process.env.RECEIPT_ID, { headers })
const products = await fetch(base + '/api/products', { headers })
if (!receipt.ok || (await receipt.json()).totalCents !== 500 || (await products.json())[0]?.stock !== 2) {
  throw new Error('Sale or stock was inconsistent after rollback.')
}
console.log('Rollback verified. The previous image served the existing receipt and stock still matched.')
EOF
