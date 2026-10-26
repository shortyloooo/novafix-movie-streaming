#!/bin/zsh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  export NVM_DIR="$HOME/.nvm"
  if [ -s "$NVM_DIR/nvm.sh" ]; then . "$NVM_DIR/nvm.sh"; fi
fi
if ! command -v node >/dev/null 2>&1; then
  echo 'Node.js 22 or newer is required. Install Node.js, then try again.'
  read -r '?Press Return to close.'
  exit 1
fi
node server.mjs --lan
