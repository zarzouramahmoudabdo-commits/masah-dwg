#!/data/data/com.termux/files/usr/bin/bash
# إعداد أول مرة: bash setup.sh [اسم-المستخدم] [اسم-الريبو]
cd "$(dirname "$0")"
REPO="${2:-masah-dwg}"
OLD=""
for d in $(find ~ -maxdepth 3 -name push.sh -not -path "*/masah-dwg/*" 2>/dev/null); do
  u=$(git -C "$(dirname "$d")" remote get-url origin 2>/dev/null) && [ -n "$u" ] && OLD="$u" && break
done
OWNER="$1"
if [ -z "$OWNER" ] && [ -n "$OLD" ]; then OWNER=$(echo "$OLD" | sed -E 's#.*github.com[:/]([^/]+)/.*#\1#'); fi
if [ -z "$OWNER" ]; then read -p "اسم المستخدم على GitHub: " OWNER; fi
LOW=$(echo "$OWNER" | tr 'A-Z' 'a-z')
echo "▶ الحساب: $OWNER  • الريبو: $REPO"
sed -i "s#__OWNER__#$OWNER#g; s#__REPO__#$REPO#g" www/js/config.js
sed -i "s#__OWNER__#$LOW#g; s#__REPO__#$REPO#g" capacitor.config.json
# رابط الرفع بنفس طريقة مشاريعك القديمة
if [ -n "$OLD" ]; then NEWURL=$(echo "$OLD" | sed -E "s#(github.com[:/])[^/]+/[^/ ]+#\1$OWNER/$REPO.git#"); else NEWURL="https://github.com/$OWNER/$REPO.git"; fi
TOKEN=$(echo "$OLD" | sed -nE 's#https://([^:@]+:)?([^@]+)@github.com.*#\2#p')
if [ -n "$TOKEN" ]; then
  curl -s -o /dev/null -w "إنشاء الريبو: %{http_code}\n" -H "Authorization: token $TOKEN" https://api.github.com/user/repos -d "{\"name\":\"$REPO\",\"private\":false}"
else
  echo "⚠️ لو الريبو مش موجود، اعمله من المتصفح (Public وفاضي): https://github.com/new  باسم $REPO"; read -p "اضغط Enter بعد ما تعمله… "
fi
# مفتاح التوقيع (مرة واحدة فقط)
if [ ! -f ~/masah-release.p12 ]; then
  command -v openssl >/dev/null || pkg install -y openssl-tool
  PASS=$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)
  openssl req -x509 -newkey rsa:2048 -days 10000 -nodes -subj "/CN=Masah DWG/O=Mahmoud A Zarzoura" -keyout $PREFIX/tmp/mk.pem -out $PREFIX/tmp/mc.pem 2>/dev/null
  openssl pkcs12 -export -in $PREFIX/tmp/mc.pem -inkey $PREFIX/tmp/mk.pem -name masah -out ~/masah-release.p12 -passout pass:$PASS
  rm -f $PREFIX/tmp/mk.pem $PREFIX/tmp/mc.pem
  echo "$PASS" > ~/masah-key-pass.txt
  echo "✓ اتعمل مفتاح التوقيع: ~/masah-release.p12 (احتفظ بنسخة منه ومن ~/masah-key-pass.txt)"
fi
git init -q 2>/dev/null; git checkout -q -B main
git add -A && git commit -qm "Masah DWG: first version" || true
git remote remove origin 2>/dev/null; git remote add origin "$NEWURL"
bash ./push.sh "first version"
echo
echo "===== باقي 3 خطوات من المتصفح ====="
echo "1) Settings → Pages → Source = GitHub Actions:"
echo "   https://github.com/$OWNER/$REPO/settings/pages"
echo "2) ضيف سرّين هنا: https://github.com/$OWNER/$REPO/settings/secrets/actions/new"
echo "   MASAH_KEY_PASS  = محتوى:  cat ~/masah-key-pass.txt"
echo "   MASAH_KEYSTORE_B64 = محتوى:  base64 -w0 ~/masah-release.p12"
echo "3) شغّل بناء الـ APK: https://github.com/$OWNER/$REPO/actions/workflows/apk.yml → Run workflow"
