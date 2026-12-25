#!/usr/bin/env bash
# Package Entropy frontend + backend + bundled plugin manifests into a Linux AppImage.
# Prerequisites: npm, python3, pyinstaller (optional), appimagetool
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
APPDIR="$DIST/Entropy.AppDir"

echo "[1/4] Building React frontend..."
(cd "$ROOT/frontend" && npm run build)

echo "[2/4] Staging AppDir..."
rm -rf "$APPDIR"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/share/entropy/frontend"

cp -r "$ROOT/backend" "$APPDIR/usr/share/entropy/backend"
rm -rf "$APPDIR/usr/share/entropy/backend/tests" "$APPDIR/usr/share/entropy/backend/.pytest_cache"
cp -r "$ROOT/plugins" "$APPDIR/usr/share/entropy/plugins"
cp -r "$ROOT/frontend/dist" "$APPDIR/usr/share/entropy/frontend/dist"
cp "$ROOT/scripts/run.py" "$APPDIR/usr/bin/entropy"
chmod +x "$APPDIR/usr/bin/entropy"

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "$0")")"
export ENTROPY_APP_ROOT="$HERE/usr/share/entropy"
export ENTROPY_SKIP_DEFAULT_APP=1
exec python3 "$HERE/usr/bin/entropy" "$@"
EOF
chmod +x "$APPDIR/AppRun"

cat > "$APPDIR/entropy.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Entropy
Comment=Standalone FOSS Linux Bioinformatics Workbench
Exec=AppRun
Categories=Science;Biology;
Terminal=false
EOF

if command -v appimagetool >/dev/null 2>&1; then
  echo "[3/4] Building AppImage..."
  appimagetool "$APPDIR" "$DIST/Entropy-x86_64.AppImage"
  echo "[4/4] Done: $DIST/Entropy-x86_64.AppImage"
else
  echo "[3/4] appimagetool not found; creating portable tarball instead..."
  tar -czf "$DIST/Entropy-linux.tar.gz" -C "$DIST" "Entropy.AppDir"
  echo "[4/4] Done: $DIST/Entropy-linux.tar.gz"
fi
