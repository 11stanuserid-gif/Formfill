#!/data/data/com.termux/files/usr/bin/bash
# FormFill Bot — Android (Termux) one-command install
set -e
echo "📱 FormFill Bot — Android install shuru..."
pkg update -y >/dev/null 2>&1 || true
pkg install -y nodejs git >/dev/null 2>&1 || true
cd "$HOME"
if [ -d Formfill/.git ]; then
  echo "🔄 Purana folder mila, update kar raha hoon..."
  cd Formfill && git pull
else
  rm -rf Formfill
  git clone https://github.com/11stanuserid-gif/Formfill.git
  cd Formfill
fi
echo "📦 Packages install ho rahe hain..."
npm install --omit=dev --ignore-scripts
echo ""
echo "✅ Install ho gaya! Bot chalu ho raha hai..."
echo "📌 Neeche setup link aayega, phone ke browser me kholo."
echo "   (Browser khud OFF rahega, form proxy se jayega)"
echo ""
exec node index.js
