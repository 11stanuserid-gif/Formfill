#!/bin/bash
# FormFill Bot — Ubuntu/VPS one-command install (Docker)
#
# Default: HALKI (lite) image — Chromium download/install NAHI hota.
# Browser Mode API rehta hai: Chromium alag server se API key + base URL
# se chalta hai (admin panel Keys me dalo). Chhota VPS bhi chalega.
#
# Local Chromium chahiye to:  bash install-vps.sh --with-chromium
# (badi Playwright image aayegi, Chromium isi server par chalega,
#  admin panel me Browser Mode = Local karna hoga.)
set -e
WITH_CHROMIUM=0
for arg in "$@"; do
  [ "$arg" = "--with-chromium" ] && WITH_CHROMIUM=1
done
echo "FormFill Bot — VPS install shuru..."
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker install ho raha hai..."
  curl -fsSL https://get.docker.com | sh
fi
if ! command -v git >/dev/null 2>&1; then
  apt-get update -y && apt-get install -y git
fi
cd "$HOME"
if [ -d Formfill/.git ]; then
  echo "Purana folder mila, update kar raha hoon..."
  cd Formfill && git pull
else
  rm -rf Formfill
  git clone https://github.com/11stanuserid-gif/Formfill.git
  cd Formfill
fi
if [ "$WITH_CHROMIUM" = "1" ]; then
  echo "Full image (local Chromium ke saath) chalu ho rahi hai..."
  docker compose up -d --build
else
  echo "Halki lite image chalu ho rahi hai (Chromium download nahi hoga)..."
  docker compose -f docker-compose.lite.yml up -d --build
fi
echo ""
echo "Ho gaya! Neeche setup link dikhega."
echo "Browser me kholo: http://SERVER-IP:3101/setup/..."
if [ "$WITH_CHROMIUM" != "1" ]; then
  echo "Setup ke baad admin panel (Keys) me Chromium base URL + API key"
  echo "dal do — browser alag server se chalega, is VPS par install nahi hoga."
fi
echo ""
if [ "$WITH_CHROMIUM" = "1" ]; then
  docker compose logs -f
else
  docker compose -f docker-compose.lite.yml logs -f
fi
