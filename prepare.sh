#!/usr/bin/env bash
set -e
[ -f app/index.html ] || { echo "Put your HTML file at app/index.html"; exit 1; }
rm -rf www && mkdir www
cp app/index.html www/index.html
cp native.js www/native.js
grep -q 'native.js' www/index.html || sed -i 's#</body>#<script src="native.js"></script>\n</body>#' www/index.html
[ -d android ] || npx cap add android
python3 - <<'PY'
p='android/app/src/main/AndroidManifest.xml'; s=open(p).read()
add=''
for x in ['RECORD_AUDIO','MODIFY_AUDIO_SETTINGS','CAMERA','ACCESS_COARSE_LOCATION','ACCESS_FINE_LOCATION']:
    if x not in s: add+=f'    <uses-permission android:name="android.permission.{x}" />\n'
if 'android.hardware.camera' not in s: add+='    <uses-feature android:name="android.hardware.camera" android:required="false" />\n'
if 'TTS_SERVICE' not in s: add+='    <queries><intent><action android:name="android.intent.action.TTS_SERVICE" /></intent></queries>\n'
open(p,'w').write(s.replace('</manifest>',add+'</manifest>'))
PY
npx cap sync android
echo "Ready. Build with: cd android && ./gradlew assembleDebug"
