#!/data/data/com.termux/files/usr/bin/bash
# FormFill Bot — Android (Termux) one-command install
#
# Default: HALKA install — Chromium download/install NAHI hota.
# Browser Mode API rehta hai: Chromium alag server se API key + base URL
# se chalta hai (admin panel Keys me dalo), isliye phone par bhi browser
# route chal sakta hai. Bina Chromium API ke sirf Arkose proxy route
# chalega (result card ke saath).
#
# Local Chromium chahiye to:  bash install-android.sh --with-chromium
# (Termux par Chromium aksar x11-repo/tur-repo mangta hai aur bhaari
#  padta hai — chhote phone ke liye API mode hi sahi hai.)
set -e
WITH_CHROMIUM=0
for arg in "$@"; do
  [ "$arg" = "--with-chromium" ] && WITH_CHROMIUM=1
done
echo "FormFill Bot — Android install shuru..."
pkg update -y >/dev/null 2>&1 || true
pkg install -y nodejs git >/dev/null 2>&1 || true
cd "$HOME"
if [ -d Formfill/.git ]; then
  echo "Purana folder mila, update kar raha hoon..."
  cd Formfill && git pull
else
  rm -rf Formfill
  git clone https://github.com/11stanuserid-gif/Formfill.git
  cd Formfill
fi
echo "Packages install ho rahe hain (Chromium download nahi hoga)..."
# --ignore-scripts: Playwright ka browser download wala hissa band.
npm install --omit=dev --ignore-scripts
if [ "$WITH_CHROMIUM" = "1" ]; then
  echo "Local Chromium install try kar raha hoon (--with-chromium)..."
  if pkg install -y chromium; then
    echo "Chromium mil gaya. Admin panel me Browser Mode = Local kar do."
  else
    echo "Termux par Chromium install nahi hua (x11-repo/tur-repo lag sakta hai)."
    echo "Koi baat nahi — Browser Mode API rakho, Chromium alag server se chalega."
  fi
fi
echo ""
echo "Install ho gaya! Bot chalu ho raha hai..."
echo "Neeche setup link aayega, phone ke browser me kholo."
echo "Setup ke baad admin panel (Keys) me Chromium base URL + API key"
echo "dal do — browser alag server se chalega, phone par install nahi hoga."
echo "Bina uske sirf Arkose proxy route chalega."
echo ""
exec node index.js
