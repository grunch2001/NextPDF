#!/usr/bin/env bash
# Builds the signed Android APK using the Android SDK and JDK installed on the Windows host.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
# Windows user with Android Studio (SDK in the default location); override with WIN_USER=...
WIN_USER=${WIN_USER:-$(cmd.exe /c 'echo %USERNAME%' 2>/dev/null | tr -d '\r')}
WINBUILD=/mnt/c/Users/$WIN_USER/AppData/Local/NextPDFBuild
JAVA_HOME_WIN='C:\Program Files\Android\Android Studio\jbr'
SDK_WIN='C\:\\Users\\'"$WIN_USER"'\\AppData\\Local\\Android\\Sdk'

mkdir -p "$WINBUILD"
npm run build
npx cap sync android

rsync -a --delete --exclude '/app/build' --exclude '/build' --exclude '/.gradle' --exclude '/capacitor-cordova-android-plugins/build' android/ "$WINBUILD/android/"
# every Gradle module that capacitor.settings.gradle pulls from node_modules (Capacitor itself and all plugins)
for pkg in $(grep -o "node_modules/[^']*" android/capacitor.settings.gradle | sed -E 's#^node_modules/##; s#/[^/]*$##' | sort -u); do
  mkdir -p "$WINBUILD/node_modules/$pkg"
  rsync -a --delete --exclude 'build/' "node_modules/$pkg/" "$WINBUILD/node_modules/$pkg/"
done
echo "sdk.dir=$SDK_WIN" > "$WINBUILD/android/local.properties"

cd "$WINBUILD/android"
# start the Gradle wrapper directly (gradlew.bat loses an empty argument when called through WSL interop)
env -u ELECTRON_RUN_AS_NODE JAVA_HOME="$JAVA_HOME_WIN" WSLENV=JAVA_HOME \
  "/mnt/c/Program Files/Android/Android Studio/jbr/bin/java.exe" -Xmx64m -Xms64m -Dorg.gradle.appname=gradlew \
  -jar gradle/wrapper/gradle-wrapper.jar assembleRelease --console=plain
cd - > /dev/null
mkdir -p release
cp "$WINBUILD/android/app/build/outputs/apk/release/app-release.apk" "release/NextPDF-$VERSION.apk"
echo "APK: release/NextPDF-$VERSION.apk"
