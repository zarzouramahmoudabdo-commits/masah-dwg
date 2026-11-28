#!/data/data/com.termux/files/usr/bin/bash
# رفع التعديلات: bash ./push.sh "رسالة"
cd "$(dirname "$0")"
V=$(date +%Y.%m.%d-%H%M)
echo "window.APP_VERSION = \"$V\";" > www/version.js
echo "{\"v\":\"$V\"}" > www/version.json
git add -A
git commit -qm "${1:-update $V}" || true
git push -q origin HEAD:main && echo "✓ تم الرفع — الإصدار $V"
