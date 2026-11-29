#!/usr/bin/env python3
# تعديل مشروع أندرويد بعد `npx cap add android` (آمن للتكرار)
import os, re, shutil, sys
A = 'android/app/src/main'
PKG = 'com/mzarzoura/masah'

def rd(p): return open(p, encoding='utf-8').read()
def wr(p, s):
    os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'w', encoding='utf-8').write(s)

# 1) الـ plugin + MainActivity
jdir = f'{A}/java/{PKG}'
shutil.copy('tools/SurveyFilesPlugin.java', f'{jdir}/SurveyFilesPlugin.java')
wr(f'{jdir}/MainActivity.java', '''package com.mzarzoura.masah;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SurveyFilesPlugin.class);
        super.onCreate(savedInstanceState);
        // زرار الرجوع: التطبيق يقفل النافذة المفتوحة أو يرجع للمشاريع، وإلا يخرج
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv == null) { moveTaskToBack(true); return; }
                wv.evaluateJavascript("(window.__masahBack&&window.__masahBack())?'1':'0'", v -> {
                    if (!"\\"1\\"".equals(v)) moveTaskToBack(true);
                });
            }
        });
    }
}
''')

# 2) Manifest
mp = f'{A}/AndroidManifest.xml'; m = rd(mp)
for perm in ['android.permission.REQUEST_INSTALL_PACKAGES', 'android.permission.INTERNET', 'android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_COARSE_LOCATION']:
    if perm not in m:
        m = m.replace('</manifest>', f'    <uses-permission android:name="{perm}" />\n</manifest>')
MIMES = ['image/vnd.dwg', 'image/x-dwg', 'application/acad', 'application/x-acad', 'application/autocad_dwg',
         'application/dwg', 'application/x-dwg', 'application/x-autocad', 'drawing/dwg', 'image/vnd.dxf', 'image/x-dxf',
         'application/dxf', 'application/x-dxf', 'application/octet-stream', 'text/plain', 'text/csv',
         'text/comma-separated-values', 'application/csv', 'application/vnd.sokkia.sdr', 'application/x-sdr']
EXTS = ['dwg', 'DWG', 'Dwg', 'dxf', 'DXF', 'sdr', 'SDR', 'gsi', 'GSI']
if 'MASAH_FILES' not in m:
    mimes = '\n'.join(f'                <data android:mimeType="{x}" />' for x in MIMES)
    pats = []
    for e in EXTS:
        for pre in ['.*\\\\.', '.*\\\\..*\\\\.', '.*\\\\..*\\\\..*\\\\.']:
            pats.append(f'                <data android:pathPattern="{pre}{e}" />')
    pats = '\n'.join(pats)
    filt = f'''
            <!-- MASAH_FILES -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" />
                <data android:scheme="file" />
{mimes}
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" />
                <data android:scheme="file" />
                <data android:host="*" />
                <data android:mimeType="*/*" />
{pats}
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
{mimes}
            </intent-filter>
'''
    i = m.find('</activity>')
    if i < 0: sys.exit('!! activity not found in manifest')
    m = m[:i] + filt + '        ' + m[i:]
wr(mp, m)

# 3) FileProvider paths (cache + external)
wr(f'{A}/res/xml/file_paths.xml', '''<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-path name="my_images" path="." />
    <cache-path name="my_cache_images" path="." />
</paths>
''')

# 4) لون الخلفية عند الإقلاع
cp = f'{A}/res/values/colors.xml'
if os.path.exists(cp):
    c = rd(cp)
    if 'masah_bg' not in c: c = c.replace('</resources>', '    <color name="masah_bg">#14181E</color>\n</resources>')
else:
    c = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="masah_bg">#14181E</color>\n</resources>\n'
wr(cp, c)
sp = f'{A}/res/values/styles.xml'
if os.path.exists(sp):
    s = rd(sp)
    s = s.replace('@drawable/splash', '@color/masah_bg')
    wr(sp, s)

# 5) التوقيع
gp = 'android/app/build.gradle'; g = rd(gp)
if 'MASAH_SIGN' not in g:
    sign = '''    // MASAH_SIGN
    signingConfigs {
        release {
            if (System.getenv("KS_FILE")) {
                storeFile file(System.getenv("KS_FILE"))
                storePassword System.getenv("KS_PASS")
                keyAlias System.getenv("KS_ALIAS")
                keyPassword System.getenv("KS_PASS")
                storeType System.getenv("KS_TYPE") ?: "pkcs12"
            }
        }
    }
'''
    g, n = re.subn(r'(\n\s*buildTypes\s*\{)', '\n' + sign + r'\1', g, count=1)
    if n == 0: sys.exit('!! buildTypes not found')
    g, n = re.subn(r'(buildTypes\s*\{\s*release\s*\{)', r'\1\n            signingConfig System.getenv("KS_FILE") ? signingConfigs.release : signingConfigs.debug', g, count=1)
    if n == 0: sys.exit('!! release buildType not found')
wr(gp, g)
print('android patched OK')
