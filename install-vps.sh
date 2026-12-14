#!/bin/bash
# FormFill Bot — Ubuntu/VPS one-command install (Docker)
set -e
echo "🖥️ FormFill Bot — VPS install shuru..."
if ! command -v docker >/dev/null 2>&1; then
  echo "🐳 Docker install ho raha hai..."
  curl -fsSL https://get.docker.com | sh
fi
if ! command -v git >/dev/null 2>&1; then
  apt-get update -y && apt-get install -y git
fi
cd "$HOME"
if [ -d Formfill/.git ]; then
  echo "🔄 Purana folder mila, update kar raha hoon..."
  cd Formfill && git pull
else
  rm -rf Formfill
  git clone https://github.com/11stanuserid-gif/Formfill.git
  cd Formfill
fi
echo "🚀 Bot chalu ho raha hai..."
docker compose up -d --build
echo ""
echo "✅ Ho gaya! Neeche setup link dikhega."
echo "📌 Browser me kholo: http://SERVER-IP:3101/setup/..."
echo ""
docker compose logs -f
