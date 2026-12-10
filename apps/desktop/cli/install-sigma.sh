#!/bin/sh
set -eu

skip_chromium=${SIGMA_SKIP_CHROMIUM_INSTALL:-0}
with_deps=0
without_deps=0

while [ "$#" -gt 0 ]; do
    case "$1" in
        --skip-chromium)
            skip_chromium=1
            shift
            ;;
        --with-deps)
            with_deps=1
            shift
            ;;
        --without-deps)
            without_deps=1
            shift
            ;;
        --)
            shift
            break
            ;;
        -*)
            echo "Unknown option: $1" >&2
            echo 'Usage: install-sigma.sh [--skip-chromium] [--with-deps | --without-deps] <https-asset-url> <sha256> <destination/sigma.cjs>' >&2
            exit 2
            ;;
        *)
            break
            ;;
    esac
done

if [ "$with_deps" = "1" ] && [ "$without_deps" = "1" ]; then
    echo 'Cannot specify both --with-deps and --without-deps.' >&2
    exit 2
fi

if [ "$#" -ne 3 ]; then
    echo 'Usage: install-sigma.sh [--skip-chromium] [--with-deps | --without-deps] <https-asset-url> <sha256> <destination/sigma.cjs>' >&2
    exit 2
fi

url=$1
checksum=$2
destination=$3
case "$url" in
    https://*) ;;
    *) echo 'Use the HTTPS URL for the sigma.cjs asset.' >&2; exit 2 ;;
esac

node -e 'const [version, digest] = [Number(process.versions.node.split(".")[0]), process.argv[1]];
if (version < 24 || !/^[a-fA-F0-9]{64}$/.test(digest)) {
  console.error("Node.js 24 or newer and the published SHA-256 digest are required.");
  process.exit(2);
}' "$checksum"

directory=$(dirname -- "$destination")
mkdir -p -- "$directory"
temporary=$(mktemp "$directory/.sigma.XXXXXXXX")
setup_out=$(mktemp "$directory/.sigma-setup.XXXXXXXX")
trap 'rm -f -- "$temporary" "$setup_out"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --output "$temporary" -- "$url"
node -e 'const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
const actual = createHash("sha256").update(readFileSync(process.argv[1])).digest("hex");
if (actual !== process.argv[2].toLowerCase()) {
  console.error("The sigma.cjs asset checksum does not match.");
  process.exit(1);
}' "$temporary" "$checksum"

# Atomic, non-overwriting placement portable across macOS (BSD) and Linux (GNU).
# If the destination already holds a regular file with the exact requested SHA-256, keep it untouched
# and resume from Chromium setup so a retry after a transient Chromium download failure succeeds.
node -e 'const {createHash} = require("node:crypto");
const {linkSync, lstatSync, readFileSync} = require("node:fs");
const [src, dst, expected] = process.argv.slice(1);
try {
  linkSync(src, dst);
} catch (error) {
  if (error && error.code === "EEXIST") {
    try {
      const info = lstatSync(dst);
      if (info.isFile() && !info.isSymbolicLink()) {
        const existingDigest = createHash("sha256").update(readFileSync(dst)).digest("hex");
        if (existingDigest === expected.toLowerCase()) {
          console.error(`検証済みの同一 sigma.cjs が配置済みのため、上書きせずに続行します: ${dst}`);
          process.exit(0);
        }
      }
    } catch {}
    console.error(`Failed to place sigma.cjs at ${dst}: EEXIST (existing path does not match the requested SHA-256)`);
    process.exit(1);
  }
  console.error(`Failed to place sigma.cjs at ${dst}: ${(error && error.code) || error}`);
  process.exit(1);
}' "$temporary" "$destination" "$checksum"

if [ "$skip_chromium" = "1" ]; then
    exit 0
fi

if ! node "$destination" doctor --chromium-only --verify-chromium >/dev/null 2>&1; then
    # A Chromium that is in place but cannot start goes to setup-chromium too: with --with-deps it installs the OS
    # libraries and launches it again; without, it stops with CHROMIUM_LAUNCH_FAILED and names the command.
    echo "起動できる Chromium が見つからないため、PDF 書き出し用のヘッドレス Chromium を導入・確認します..." >&2
    setup_status=0
    if [ "$with_deps" = "1" ]; then
        node "$destination" setup-chromium --with-deps --verify >"$setup_out" || setup_status=$?
    elif [ "$without_deps" = "1" ]; then
        node "$destination" setup-chromium --without-deps --verify >"$setup_out" || setup_status=$?
    else
        node "$destination" setup-chromium --verify >"$setup_out" || setup_status=$?
    fi
    if [ "$setup_status" -ne 0 ]; then
        node -e 'const {readFileSync} = require("node:fs");
const raw = readFileSync(process.argv[1], "utf8").trim();
try {
  const parsed = JSON.parse(raw);
  const err = parsed && parsed.error;
  if (err && (err.code || err.message || err.nextAction)) {
    if (err.code || err.message) console.error(`Chromium の導入に失敗しました (${err.code || "ERROR"}): ${err.message || ""}`);
    if (err.nextAction) console.error(`次の操作: ${err.nextAction}`);
  } else if (raw) {
    console.error(raw);
  }
} catch {
  if (raw) console.error(raw);
}
console.error("対処後に同じ install-sigma.sh コマンドを再実行すると、配置済みの sigma.cjs から Chromium の導入を再開できます。");' "$setup_out"
        exit "$setup_status"
    fi
fi
