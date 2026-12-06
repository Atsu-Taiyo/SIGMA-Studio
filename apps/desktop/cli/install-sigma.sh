#!/bin/sh
set -eu

if [ "$#" -ne 3 ]; then
    echo 'Usage: install-sigma.sh <https-asset-url> <sha256> <destination/sigma.cjs>' >&2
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
trap 'rm -- "$temporary"' EXIT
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
ln -T -- "$temporary" "$destination"
