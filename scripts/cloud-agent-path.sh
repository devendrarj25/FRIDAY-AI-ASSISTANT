#!/usr/bin/env bash
# Shared toolchain helpers for cloud environment install and start.
# Does not change FRIDAY UI, capabilities, or features.
# No tool version is typed in these scripts: the Node line, the minimums and the Python order are read at run time
# from config/toolchain-versions.json, and the installs below take the newest stable release of those lines.
# The Python series is not listed here either: friday_python_series asks scripts/python-fit.cjs (PyPI, read at run time).
# The cloud environment PATH often prefers /exec-daemon/node, which can be too old.

FRIDAY_TOOLCHAIN_CONFIG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/config/toolchain-versions.json"

# friday_toolchain KEY: prints a scalar value of the config ("26.14.0"), or the words of a list ("3.14 3.13 3.12").
# Only lines whose value starts with a digit or a list match, so the prose under "reasons" never does.
friday_toolchain() {
  local key="$1" line
  line="$(grep -E "^[[:space:]]*\"${key}\":[[:space:]]*(\"[0-9]|\[)" "$FRIDAY_TOOLCHAIN_CONFIG" | head -n1)"
  if [[ -z "$line" ]]; then
    echo "[FRIDAY] ${key} is missing from ${FRIDAY_TOOLCHAIN_CONFIG}" >&2
    return 1
  fi
  printf '%s\n' "$line" | sed -e 's/^[^:]*:[[:space:]]*//' -e 's/,[[:space:]]*$//' -e 's/[]["]//g' -e 's/,/ /g' -e 's/  */ /g'
}

# friday_version_ge FOUND WANTED: true when FOUND >= WANTED.
friday_version_ge() {
  [[ "$(printf '%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

# friday_python_series: the newest Python series every kernel package installs on, from `node scripts/python-fit.cjs --json`
# (.minor), else `pythonFallback` of the config (node or python-fit missing, offline, a timeout, an answer that is not
# `3.N`). Prints only the series; the reason for a fallback goes to stderr.
friday_python_series() {
  local root series="" fit
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  fit="${root}/scripts/python-fit.cjs"
  if command -v node >/dev/null 2>&1 && [[ -f "$fit" ]]; then
    series="$(timeout 150 node "$fit" --json 2>/dev/null | node -e '
      let text = "";
      process.stdin.on("data", (chunk) => { text += chunk; }).on("end", () => {
        try {
          const minor = JSON.parse(text).minor;
          if (/^3\.[0-9]+$/.test(String(minor))) console.log(minor);
        } catch { /* no usable answer */ }
      });
    ' 2>/dev/null || true)"
  fi
  if [[ ! "$series" =~ ^3\.[0-9]+$ ]]; then
    series="$(friday_toolchain pythonFallback)" || return 1
    echo "[FRIDAY] python-fit gave no answer; using pythonFallback ${series}" >&2
  fi
  printf '%s\n' "$series"
}

# friday_python_candidates SERIES: the `pythonPrefer` series at or below SERIES, newest first, as words. Never a newer one.
friday_python_candidates() {
  local series="$1" candidate out=""
  for candidate in $(friday_toolchain pythonPrefer); do
    if friday_version_ge "$series" "$candidate"; then out="${out}${candidate} "; fi
  done
  printf '%s\n' "${out% }"
}

# friday_python_ok BIN MINIMUM SERIES: BIN runs, is at least MINIMUM, and its series is not newer than SERIES.
friday_python_ok() {
  command -v "$1" >/dev/null 2>&1 || return 1
  "$1" -c '
import sys
need = tuple(int(part) for part in sys.argv[1].split("."))
top = tuple(int(part) for part in sys.argv[2].split("."))
raise SystemExit(0 if sys.version_info[:3] >= need and sys.version_info[:2] <= top else 1)
' "$2" "$3" 2>/dev/null
}

# friday_node_fetch BASE ARGS...: curl that follows only its own scheme: https (also on a redirect) for nodejs.org, file for
# a test folder. A redirect to http or any other scheme is refused, so a downgrade cannot slip an archive past the check.
friday_node_fetch() {
  local base="$1"
  shift
  case "$base" in
    file://*) curl -fsSL --proto '=file' "$@" ;;
    *) curl -fsSL --proto '=https' --proto-redir '=https' "$@" ;;
  esac
}

# friday_node_fetch_rc CURLEXIT: the return code for a failed fetch. The server answered with an error status (22), the
# URL or scheme was refused (1, 3, 4) or a redirect left https: those are real answers, never "unreachable" (2).
friday_node_fetch_rc() {
  case "$1" in
    1 | 3 | 4 | 22) return 1 ;;
    *) return 2 ;;
  esac
}

# friday_node_dist_install LINE: the newest Node of LINE from the nodejs.org archive, never a script piped into a shell.
# Return codes: 0 installed; 2 nodejs.org could not be reached at all (the only case that may fall back to nvm); 3 the archive
# failed its SHA-256 check (never falls back); 1 any other failure (bad input, no build, an HTTP error, a refused redirect).
# The SHA-256 comes from SHASUMS256.txt of the same release folder (as .github/actions/friday-node does) and the archive
# must match it before it is extracted, to a user-owned folder, and put on PATH. FRIDAY_NODE_DIST_BASE may name another
# folder of the same layout, only under https://nodejs.org/ or file:// (a test folder); FRIDAY_NODE_HOME is the target.
friday_node_dist_install() {
  local line="$1" base arch sums file want got home tmp rc
  if [[ ! "$line" =~ ^[0-9]+$ ]]; then
    echo "[FRIDAY] the Node line '${line}' is not a number" >&2
    return 1
  fi
  base="${FRIDAY_NODE_DIST_BASE:-https://nodejs.org/dist}"
  case "$base" in
    https://nodejs.org/* | file://*) ;;
    *)
      echo "[FRIDAY] the Node archive must come from https://nodejs.org, not ${base}" >&2
      return 1
      ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *)
      echo "[FRIDAY] no Node archive for $(uname -m)" >&2
      return 1
      ;;
  esac
  base="${base}/latest-v${line}.x"
  rc=0
  sums="$(friday_node_fetch "$base" "${base}/SHASUMS256.txt")" || rc=$?
  if [[ "$rc" -ne 0 ]]; then
    echo "[FRIDAY] cannot read ${base}/SHASUMS256.txt (curl exit ${rc})" >&2
    friday_node_fetch_rc "$rc"
    return $?
  fi
  file="$(printf '%s\n' "$sums" | awk -v arch="$arch" '$2 ~ ("-linux-" arch "\\.tar\\.gz$") { print $2; exit }')"
  if [[ -z "$file" ]]; then
    echo "[FRIDAY] no Node ${line} build for linux-${arch} in SHASUMS256.txt" >&2
    return 1
  fi
  want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2 == f { print $1; exit }')"
  home="${FRIDAY_NODE_HOME:-${HOME}/.friday/toolchain}"
  tmp="$(mktemp -d)"
  rc=0
  friday_node_fetch "$base" -o "${tmp}/${file}" "${base}/${file}" || rc=$?
  if [[ "$rc" -ne 0 ]]; then
    rm -rf "$tmp"
    echo "[FRIDAY] cannot download ${base}/${file} (curl exit ${rc})" >&2
    friday_node_fetch_rc "$rc"
    return $?
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    got="$(sha256sum "${tmp}/${file}" | awk '{ print $1 }')"
  else
    got="$(openssl dgst -sha256 "${tmp}/${file}" | awk '{ print $NF }')"
  fi
  if [[ -z "$want" || "$got" != "$want" ]]; then
    rm -rf "$tmp"
    echo "[FRIDAY] Node archive failed its SHA-256 checksum check (SHASUMS256.txt)" >&2
    return 3
  fi
  mkdir -p "$home"
  if ! tar -xzf "${tmp}/${file}" -C "$home"; then
    rm -rf "$tmp"
    echo "[FRIDAY] cannot extract ${file}" >&2
    return 1
  fi
  rm -rf "$tmp"
  export PATH="${home}/${file%.tar.gz}/bin:${PATH}"
  hash -r || true
}

# friday_node_nvm_install LINE: the documented fallback when the checked archive cannot be had: nvm, when this machine has it.
friday_node_nvm_install() {
  local nvm_sh="${NVM_DIR:-${HOME}/.nvm}/nvm.sh"
  [[ -s "$nvm_sh" ]] || return 1
  # shellcheck source=/dev/null
  source "$nvm_sh"
  nvm install "$1" && nvm use "$1"
}

friday_need_node() {
  local bin="${1:-node}" min now
  command -v "$bin" >/dev/null 2>&1 || return 1
  min="$(friday_toolchain nodeMinimum)" || return 1
  now="$("$bin" -p 'process.versions.node' 2>/dev/null)" || return 1
  friday_version_ge "$now" "$min"
}

friday_use_supported_node() {
  local line min
  line="$(friday_toolchain nodeLine)" || return 1
  min="$(friday_toolchain nodeMinimum)" || return 1

  if [[ -x /usr/bin/node ]] && friday_need_node /usr/bin/node; then
    export PATH="/usr/bin:${PATH}"
  elif [[ -d "${HOME}/.nvm/versions/node" ]]; then
    local newest
    newest="$(printf '%s\n' "${HOME}/.nvm/versions/node/v${line}."*/bin | sort -V | tail -n1)"
    if [[ -n "${newest}" ]] && friday_need_node "${newest}/node"; then
      export PATH="${newest}:${PATH}"
    fi
  fi
  hash -r || true

  if ! friday_need_node node; then
    echo "[FRIDAY] installing Node.js ${line} (newest ${line}.x, at least ${min})"
    local rc=0
    friday_node_dist_install "$line" || rc=$?
    case "$rc" in
      0) ;;
      2)
        echo "[FRIDAY] nodejs.org cannot be reached; trying nvm, the documented fallback" >&2
        friday_node_nvm_install "$line" || true
        ;;
      3)
        echo "[FRIDAY] the Node ${line} archive failed its checksum check; not falling back to nvm" >&2
        return 1
        ;;
      *)
        echo "[FRIDAY] Node ${line} could not be installed from nodejs.org (code ${rc}); not falling back to nvm" >&2
        return 1
        ;;
    esac
    hash -r || true
  fi

  if ! friday_need_node node; then
    echo "[FRIDAY] Node $(node -v 2>/dev/null || echo unknown) is too old; need >=${min}" >&2
    return 1
  fi

  local bin dir dest
  bin="$(command -v node)"
  dir="$(dirname "$bin")"
  # Agent shells prepend /usr/local/cargo/bin and /exec-daemon after rc files.
  # Linking the supported Node into those directories makes later commands
  # resolve node/npm to the supported version without another PATH edit.
  for dest in /usr/local/bin /usr/local/cargo/bin; do
    [[ -d "$dest" ]] || continue
    if [[ -w "$dest" ]]; then
      ln -sfn "$bin" "${dest}/node"
      [[ -x "${dir}/npm" ]] && ln -sfn "${dir}/npm" "${dest}/npm"
      [[ -x "${dir}/npx" ]] && ln -sfn "${dir}/npx" "${dest}/npx"
    elif command -v sudo >/dev/null 2>&1; then
      sudo ln -sfn "$bin" "${dest}/node"
      [[ -x "${dir}/npm" ]] && sudo ln -sfn "${dir}/npm" "${dest}/npm"
      [[ -x "${dir}/npx" ]] && sudo ln -sfn "${dir}/npx" "${dest}/npx"
    fi
  done
  export PATH="/usr/local/bin:${PATH}"
  hash -r || true

  echo "[FRIDAY] using Node $(node -v) from ${bin}"
}
