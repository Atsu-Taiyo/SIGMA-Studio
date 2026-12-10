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
trap 'rm -f -- "$temporary"' EXIT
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
node -e 'const {linkSync} = require("node:fs");
try {
  linkSync(process.argv[1], process.argv[2]);
} catch (error) {
  console.error(`Failed to place sigma.cjs at ${process.argv[2]}: ${error.code || error.message}`);
  process.exit(1);
}' "$temporary" "$destination"

if [ "$skip_chromium" = "1" ]; then
    exit 0
fi

if ! node "$destination" doctor --chromium-only >/dev/null 2>&1; then
    echo "Chromium が見つからないため、PDF 書き出し用のヘッドレス Chromium を導入します..." >&2
    if [ "$with_deps" = "1" ]; then
        node "$destination" setup-chromium --with-deps >/dev/null
    elif [ "$without_deps" = "1" ]; then
        node "$destination" setup-chromium --without-deps >/dev/null
    else
        node "$destination" setup-chromium >/dev/null
    fi
fi
