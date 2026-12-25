#!/bin/zsh
set -eu
cd "${0:A:h}/../.."
export PATH="$HOME/.cache/openmausbot-company/node_modules/node-bin-darwin-arm64/bin:$HOME/.bun/bin:$PATH"
url="http://127.0.0.1:${OMB_DEMO_PORT:-4180}"
if curl -fs "$url/demo" | grep -q '"catalog"'; then
  open "$url"
  exit 0
fi
exec node examples/company/start.ts --open
