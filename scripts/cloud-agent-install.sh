#!/usr/bin/env bash
# cloud environment bootstrap only. Does not change FRIDAY UI, capabilities, or features.
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=cloud-agent-path.sh
source "$(dirname "$0")/cloud-agent-path.sh"

friday_sudo() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "[FRIDAY] root is required to run: $*" >&2
    return 1
  fi
}

friday_use_supported_node

# python_ok: python3 meets pythonMinimum and is not on a series newer than the python-fit answer.
python_ok() {
  friday_python_ok python3 "$python_min" "$python_series_max"
}

python_min="$(friday_toolchain pythonMinimum)"
# The newest series every kernel package installs on (PyPI, read now by scripts/python-fit.cjs; pythonFallback offline).
python_series_max="$(friday_python_series)"
python_candidates="$(friday_python_candidates "$python_series_max")"
if [[ -z "$python_candidates" ]]; then
  echo "[FRIDAY] pythonPrefer lists no series up to ${python_series_max}" >&2
  exit 1
fi

if ! python_ok; then
  echo "[FRIDAY] installing the newest allowed Python (order: ${python_candidates}; newest allowed: ${python_series_max}; at least ${python_min})"
  friday_sudo apt-get update
  friday_sudo apt-get install -y --no-install-recommends software-properties-common ca-certificates gnupg
  friday_sudo add-apt-repository -y ppa:deadsnakes/ppa
  friday_sudo apt-get update
  python_series=""
  for series in $python_candidates; do
    if friday_sudo apt-get install -y --no-install-recommends "python${series}" "python${series}-venv" "python${series}-dev" build-essential; then
      python_series="$series"
      break
    fi
  done
  if [[ -z "$python_series" ]]; then
    echo "[FRIDAY] no Python from the order ${python_candidates} could be installed" >&2
    exit 1
  fi
  friday_sudo ln -sfn "/usr/bin/python${python_series}" /usr/local/bin/python3
  friday_sudo ln -sfn "/usr/bin/python${python_series}" /usr/local/bin/python
  hash -r || true
fi

export PATH="/usr/local/bin:${PATH}"
hash -r || true
if ! python_ok; then
  echo "[FRIDAY] Python $(python3 --version 2>/dev/null || echo unknown) is below ${python_min} or newer than the series ${python_series_max} the kernel packages install on" >&2
  exit 1
fi
echo "[FRIDAY] using Python $(python3 --version) from $(command -v python3)"

# SQLite: the newest autoconf release sqlite.org lists today, verified against the SHA3-256 it publishes.
sqlite_min="$(friday_toolchain sqliteMinimum)"
sqlite_now="$(python3 -c 'import sqlite3; print(sqlite3.sqlite_version)' 2>/dev/null || echo 0)"
if ! friday_version_ge "$sqlite_now" "$sqlite_min"; then
  echo "[FRIDAY] building the newest SQLite (python reports ${sqlite_now}, need ${sqlite_min})"
  friday_sudo apt-get update
  friday_sudo apt-get install -y --no-install-recommends build-essential
  sqlite_tmp="$(mktemp -d)"
  curl -fsSL --proto '=https' --proto-redir '=https' -o "${sqlite_tmp}/download.html" "https://sqlite.org/download.html"
  sqlite_row="$(grep -E '^PRODUCT,[0-9.]+,[0-9]{4}/sqlite-autoconf-[0-9]+\.tar\.gz,' "${sqlite_tmp}/download.html" | head -n1)"
  if [[ -z "$sqlite_row" ]]; then
    echo "[FRIDAY] sqlite.org lists no autoconf release" >&2
    exit 1
  fi
  sqlite_path="$(printf '%s' "$sqlite_row" | cut -d, -f3)"
  sqlite_sha3="$(printf '%s' "$sqlite_row" | cut -d, -f5)"
  sqlite_dir="$(basename "$sqlite_path" .tar.gz)"
  curl -fsSL --proto '=https' --proto-redir '=https' -o "${sqlite_tmp}/sqlite.tar.gz" "https://sqlite.org/${sqlite_path}"
  sqlite_got="$(python3 -c 'import hashlib,sys; print(hashlib.sha3_256(open(sys.argv[1],"rb").read()).hexdigest())' "${sqlite_tmp}/sqlite.tar.gz")"
  if [[ "$sqlite_got" != "$sqlite_sha3" ]]; then
    echo "[FRIDAY] SQLite download failed its SHA3-256 check" >&2
    exit 1
  fi
  tar -xzf "${sqlite_tmp}/sqlite.tar.gz" -C "$sqlite_tmp"
  (
    cd "${sqlite_tmp}/${sqlite_dir}"
    ./configure --prefix=/usr/local
    make -j"$(nproc)"
    friday_sudo make install
  )
  friday_sudo ldconfig
  rm -rf "$sqlite_tmp"
  sqlite_now="$(python3 -c 'import sqlite3; print(sqlite3.sqlite_version)' 2>/dev/null || echo 0)"
  if ! friday_version_ge "$sqlite_now" "$sqlite_min"; then
    echo "[FRIDAY] SQLite still ${sqlite_now} after install (need ${sqlite_min})" >&2
    exit 1
  fi
fi
echo "[FRIDAY] SQLite ${sqlite_now}"

git_min="$(friday_toolchain gitMinimum)"
git_now="$(git --version | awk '{print $3}')"
if ! friday_version_ge "$git_now" "$git_min"; then
  echo "[FRIDAY] installing the newest Git (found ${git_now}, need ${git_min})"
  friday_sudo apt-get update
  friday_sudo apt-get install -y --no-install-recommends software-properties-common ca-certificates gnupg
  friday_sudo add-apt-repository -y ppa:git-core/ppa
  friday_sudo apt-get update
  friday_sudo apt-get install -y git
  git_now="$(git --version | awk '{print $3}')"
  if ! friday_version_ge "$git_now" "$git_min"; then
    echo "[FRIDAY] Git still ${git_now} (need ${git_min})" >&2
    exit 1
  fi
fi
echo "[FRIDAY] Git ${git_now}"

npm ci
npm run setup:python
npm run setup:electron
npm run init:runtime

# `npm run test:kernel` is `python -m pytest`. The venv interpreter is a
# symlink to /usr/local/bin/python3, so that path stays the real Python.
# `python` is a wrapper that executes the venv without that loop.
echo "[FRIDAY] installing kernel test runner"
.venv/bin/python -m pip install -r kernel/requirements-dev.txt
python_wrapper="$(mktemp)"
cat > "$python_wrapper" << EOF
#!/bin/sh
exec "${PWD}/.venv/bin/python" "\$@"
EOF
friday_sudo install -m 0755 "$python_wrapper" /usr/local/bin/python
rm -f "$python_wrapper"
hash -r || true
echo "[FRIDAY] python for tests: $(command -v python)"
