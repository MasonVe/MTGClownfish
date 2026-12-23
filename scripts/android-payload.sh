#!/usr/bin/env bash
# Puts everything the Android app carries into android/app: the engine (libs/engine.jar), Forge's card data
# (assets/engine.zip) and the web page (assets/www). Run after scripts/build-engine.sh; then build with Gradle.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/android/app"
RES="$ROOT/engine/forge/forge-gui/res"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
rm -rf "$APP/libs" "$APP/src/main/assets"
mkdir -p "$APP/libs" "$APP/src/main/assets" "$STAGE/res/cardsfolder"

cp "$ROOT/bridge/target/forge-bridge-0.1.0.jar" "$APP/libs/engine.jar"

(cd "$ROOT/client" && npm ci --silent && npm run build --silent)
cp -R "$ROOT/client/dist" "$APP/src/main/assets/www"
rm -f "$APP/src/main/assets/www/clownfishlog.png"

# without what this game never shows (Adventure, Forge's own music, sounds and skins) or other languages
rsync -a --exclude '/adventure/' --exclude '/music/' --exclude '/sound/' --exclude '/skins/' --exclude '/cardsfolder/' "$RES/" "$STAGE/res/"
find "$STAGE/res/languages" -type f ! -name 'en-US*' -delete
# the 34,000 card scripts as one file, which Forge reads directly: unpacking them one by one takes a phone minutes
(cd "$RES/cardsfolder" && zip -q -r -X "$STAGE/res/cardsfolder/cardsfolder.zip" .)
(cd "$STAGE" && zip -q -r -X -n .zip "$APP/src/main/assets/engine.zip" res)
du -sh "$APP/src/main/assets/"* "$APP/libs/engine.jar"
