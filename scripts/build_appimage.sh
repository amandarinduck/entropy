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
set -euo pipefail
HERE="$(dirname "$(readlink -f "$0")")"
export ENTROPY_APP_ROOT="$HERE/usr/share/entropy"
export ENTROPY_SKIP_DEFAULT_APP=1

VENV_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/entropy/runtime-venv"
REQ_FILE="$ENTROPY_APP_ROOT/backend/requirements.txt"

if [ -x "$VENV_DIR/bin/python" ]; then
  PY="$VENV_DIR/bin/python"
elif python3 -c "import fastapi, uvicorn, pydantic, yaml, httpx, multipart" 2>/dev/null; then
  PY="$(command -v python3)"
else
  echo "[Entropy] First-time setup: creating isolated runtime venv at $VENV_DIR..."
  mkdir -p "$(dirname "$VENV_DIR")"
  python3 -m venv "$VENV_DIR"
  "$VENV_DIR/bin/pip" install --quiet --upgrade pip
  "$VENV_DIR/bin/pip" install --quiet -r "$REQ_FILE"
  PY="$VENV_DIR/bin/python"
fi

exec "$PY" "$HERE/usr/bin/entropy" "$@"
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
