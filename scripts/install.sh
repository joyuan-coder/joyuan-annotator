#!/usr/bin/env bash
set -euo pipefail

REPO="joyuan-coder/joyuan-annotator"
PLUGIN_ROOT="${HOME}/.gemini/config/plugins/joyuan-annotator"

echo "==> Installing / updating JOYUAN Annotator from GitHub Releases..."

PY_CMD=""
if command -v python3 >/dev/null 2>&1; then
  PY_CMD="python3"
elif command -v python >/dev/null 2>&1; then
  PY_CMD="python"
else
  echo "[ERROR] Python 3.9+ is required." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "${TMP_DIR}"; }
trap cleanup EXIT

RELEASE_JSON="${TMP_DIR}/release.json"
curl -fsSL -H "User-Agent: joyuan-annotator-installer" -H "Accept: application/vnd.github+json" \
  "https://api.github.com/repos/${REPO}/releases/latest" -o "${RELEASE_JSON}"

META="$("${PY_CMD}" - "${RELEASE_JSON}" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
tag = str(data.get("tag_name") or "").strip()
url = ""
for a in data.get("assets") or []:
    u = str(a.get("browser_download_url") or "").strip()
    if u.endswith(".zip") and "joyuan-annotator-" in u:
        url = u
        break
if not url:
    sys.exit(2)
print(tag)
print(url)
PY
)"

TAG="$(printf '%s\n' "${META}" | sed -n '1p')"
ZIP_URL="$(printf '%s\n' "${META}" | sed -n '2p')"

ZIP_PATH="${TMP_DIR}/release.zip"
curl -fsSL -H "User-Agent: joyuan-annotator-installer" "${ZIP_URL}" -o "${ZIP_PATH}"

"${PY_CMD}" - "${ZIP_PATH}" "${TMP_DIR}" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "r") as zf:
    zf.extractall(sys.argv[2])
PY

mkdir -p "${PLUGIN_ROOT}"
cp -R "${TMP_DIR}/joyuan-annotator/." "${PLUGIN_ROOT}/"
rm -rf "${PLUGIN_ROOT}/dist/__pycache__"

echo "[OK] JOYUAN Annotator ${TAG} installed to: ${PLUGIN_ROOT}"
echo "     (Your local config in ~/.gemini/plugin_data/joyuan-annotator/config.json is preserved.)"

if ! "${PY_CMD}" -c "import PIL" >/dev/null 2>&1; then
  echo "[WARN] Python Pillow not found. Run: ${PY_CMD} -m pip install pillow"
fi

echo "Done! Restart Antigravity to load the updated plugin."
