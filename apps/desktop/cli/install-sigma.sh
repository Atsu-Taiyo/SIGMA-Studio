#!/bin/sh
set -eu

usage() {
    cat >&2 <<'EOF'
Usage:
  install-sigma.sh [--skip-chromium] [--with-deps | --without-deps] --latest [<destination/sigma.cjs>]
  install-sigma.sh [--skip-chromium] [--with-deps | --without-deps] --tag <tag> [<destination/sigma.cjs>]
  install-sigma.sh [--skip-chromium] [--with-deps | --without-deps] <https-asset-url> <sha256> <destination/sigma.cjs>
EOF
}

skip_chromium=${SIGMA_SKIP_CHROMIUM_INSTALL:-0}
with_deps=0
without_deps=0
mode=""
tag=""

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
        --latest)
            if [ -n "$mode" ]; then
                echo 'Cannot specify both --latest and --tag (or repeat them).' >&2
                usage
                exit 2
            fi
            mode="latest"
            shift
            ;;
        --tag)
            if [ -n "$mode" ]; then
                echo 'Cannot specify both --latest and --tag (or repeat them).' >&2
                usage
                exit 2
            fi
            if [ "$#" -lt 2 ] || [ -z "$2" ]; then
                echo '--tag requires a release tag (e.g. v0.2026.1267 or cli-v0.2026.941).' >&2
                usage
                exit 2
            fi
            mode="tag"
            tag=$2
            shift 2
            ;;
        --tag=*)
            if [ -n "$mode" ]; then
                echo 'Cannot specify both --latest and --tag (or repeat them).' >&2
                usage
                exit 2
            fi
            tag=${1#--tag=}
            if [ -z "$tag" ]; then
                echo '--tag requires a release tag (e.g. v0.2026.1267 or cli-v0.2026.941).' >&2
                usage
                exit 2
            fi
            mode="tag"
            shift
            ;;
        --)
            shift
            break
            ;;
        -*)
            echo "Unknown option: $1" >&2
            usage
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

if ! command -v node >/dev/null 2>&1; then
    echo 'Node.js 24 or newer is required, but `node` was not found in PATH.' >&2
    exit 2
fi

node -e 'const major = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(major) || major < 24) {
  console.error(`Node.js 24 or newer is required (found ${process.versions.node}).`);
  process.exit(2);
}'

if [ -n "${SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX:-}" ]; then
    node -e 'const prefix = process.argv[1];
let parsed;
try { parsed = new URL(prefix); } catch { parsed = null; }
if (!parsed || parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port || parsed.username || parsed.password || !prefix.endsWith("/")) {
  console.error("SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX must be a loopback http://127.0.0.1:<port>/ prefix.");
  process.exit(2);
}' "$SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX"
fi

if [ "$mode" = "latest" ] || [ "$mode" = "tag" ]; then
    if [ "$#" -gt 1 ]; then
        echo 'Too many positional arguments for --latest / --tag.' >&2
        usage
        exit 2
    fi
    if [ "$#" -eq 1 ]; then
        destination=$1
        if [ -z "$destination" ]; then
            echo 'Destination path must not be empty.' >&2
            usage
            exit 2
        fi
    else
        destination="./sigma.cjs"
    fi

    resolved=$(node -e '
const TAG_RE = /^(?:cli-)?v(\d+)\.(\d+)\.(\d+)$/;
const DIGEST_RE = /^sha256:([0-9a-f]{64})$/i;
const DEFAULT_API_BASE = "https://api.github.com/repos/Atsu-Taiyo/SIGMA-Studio";
const DEFAULT_DOWNLOAD_PREFIX = "https://github.com/Atsu-Taiyo/SIGMA-Studio/releases/download/";
const MAX_REDIRECTS = 5;
const MAX_PAGES = 50;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const [mode, requestedTag] = process.argv.slice(1);
const testApi = process.env.SIGMA_INSTALL_TEST_API_BASE || "";
const testDl = process.env.SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX || "";

let testApiOrigin = "";
if (testApi) {
  let parsed;
  try { parsed = new URL(testApi); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port || parsed.username || parsed.password) {
    console.error("SIGMA_INSTALL_TEST_API_BASE must be a loopback http://127.0.0.1:<port> URL.");
    process.exit(2);
  }
  testApiOrigin = parsed.origin;
}
if (testDl) {
  let parsed;
  try { parsed = new URL(testDl); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port || parsed.username || parsed.password || !testDl.endsWith("/")) {
    console.error("SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX must be a loopback http://127.0.0.1:<port>/ prefix.");
    process.exit(2);
  }
}

const apiBase = (testApi || DEFAULT_API_BASE).replace(/\/+$/, "");
const downloadPrefix = testDl || DEFAULT_DOWNLOAD_PREFIX;
const downloadOrigin = new URL(downloadPrefix).origin;

function parseTagVersion(tagName) {
  if (typeof tagName !== "string") return null;
  const match = TAG_RE.exec(tagName);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareCandidates(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.version[i] !== b.version[i]) return b.version[i] - a.version[i];
  }
  return b.publishedMs - a.publishedMs;
}

function validateApiUrl(rawUrl, baseUrl, label) {
  if (typeof rawUrl !== "string" || !rawUrl || /[\s\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new Error(`${label} URL is invalid.`);
  }
  let parsed;
  try {
    parsed = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
  } catch {
    throw new Error(`${label} URL could not be parsed: ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} URL must not contain credentials: ${parsed.origin}`);
  }
  if (testApi) {
    if (parsed.origin !== testApiOrigin) {
      throw new Error(`${label} points to disallowed host ${parsed.origin} (expected ${testApiOrigin}).`);
    }
    return parsed.href;
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "api.github.com" || parsed.port !== "") {
    throw new Error(`${label} points to disallowed host ${parsed.origin} (only https://api.github.com is allowed).`);
  }
  return parsed.href;
}

function parseNextLink(linkHeader) {
  if (!linkHeader || typeof linkHeader !== "string") return null;
  const re = /<([^>]*)>((?:[^,"]|"[^"]*")*)/g;
  let match;
  while ((match = re.exec(linkHeader)) !== null) {
    const rawUrl = match[1].trim();
    const params = match[2] || "";
    const relMatch = /(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|([^\s;]+))/i.exec(params);
    if (!relMatch) continue;
    const relValue = (relMatch[1] !== undefined ? relMatch[1] : relMatch[2] || "").trim();
    const relTokens = relValue.toLowerCase().split(/\s+/).filter(Boolean);
    if (relTokens.includes("next")) {
      return rawUrl;
    }
  }
  return null;
}

async function fetchApiWithRedirects(startUrl) {
  let currentUrl = validateApiUrl(startUrl, null, "GitHub Releases API");
  for (let hop = 0; ; hop += 1) {
    let response;
    try {
      response = await fetch(currentUrl, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "sigma-cli-installer",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new Error(`Failed to query GitHub Releases (${currentUrl}): ${error && error.message ? error.message : error}`);
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      if (response.body) await response.body.cancel().catch(() => {});
      if (!location) {
        throw new Error(`GitHub Releases API redirect (HTTP ${response.status}) did not include a Location header.`);
      }
      if (hop >= MAX_REDIRECTS) {
        throw new Error(`GitHub Releases API exceeded maximum redirect limit (${MAX_REDIRECTS}).`);
      }
      currentUrl = validateApiUrl(location, currentUrl, "GitHub Releases API redirect");
      continue;
    }

    if (response.url) {
      validateApiUrl(response.url, null, "GitHub Releases API response");
    }
    return { response, finalUrl: currentUrl };
  }
}

function extractCandidate(release) {
  if (!release || typeof release !== "object") return null;
  if (release.draft === true || release.prerelease === true) return null;
  const version = parseTagVersion(release.tag_name);
  if (!version) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  for (const asset of assets) {
    if (!asset || typeof asset !== "object") continue;
    if (asset.name !== "sigma.cjs") continue;
    if (asset.state !== undefined && asset.state !== "uploaded") continue;
    if (typeof asset.digest !== "string") continue;
    const digestMatch = DIGEST_RE.exec(asset.digest.trim());
    if (!digestMatch) continue;
    const url = typeof asset.browser_download_url === "string" ? asset.browser_download_url : "";
    if (!url.startsWith(downloadPrefix) || /[\r\n\t]/.test(url)) continue;
    let parsedUrl;
    try { parsedUrl = new URL(url); } catch { continue; }
    if (parsedUrl.origin !== downloadOrigin || parsedUrl.username || parsedUrl.password) continue;
    const publishedMs = Date.parse(release.published_at || release.created_at || "") || 0;
    return {
      tag: release.tag_name,
      version,
      publishedMs,
      url,
      sha256: digestMatch[1].toLowerCase(),
    };
  }
  return null;
}

async function main() {
  let chosen = null;
  if (mode === "tag") {
    if (!parseTagVersion(requestedTag)) {
      console.error(`Invalid release tag: ${requestedTag} (expected v<major>.<minor>.<patch> or cli-v<major>.<minor>.<patch>).`);
      process.exit(2);
    }
    const endpoint = `${apiBase}/releases/tags/${encodeURIComponent(requestedTag)}`;
    const { response, finalUrl } = await fetchApiWithRedirects(endpoint);
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => {});
      console.error(`GitHub Releases API returned HTTP ${response.status} for ${finalUrl}.`);
      process.exit(1);
    }

    let body;
    try {
      body = await response.json();
    } catch (error) {
      console.error(`Failed to parse GitHub Releases response: ${error && error.message ? error.message : error}`);
      process.exit(1);
    }

    if (!body || typeof body !== "object" || Array.isArray(body) || body.tag_name !== requestedTag) {
      const actualTag = body && typeof body === "object" && !Array.isArray(body) && typeof body.tag_name === "string"
        ? body.tag_name
        : "<missing>";
      console.error(`GitHub Releases API returned tag ${actualTag}, which does not match requested tag ${requestedTag}.`);
      process.exit(1);
    }

    chosen = extractCandidate(body);
    if (!chosen || chosen.tag !== requestedTag) {
      console.error(`Release ${requestedTag} does not have a verified uploaded sigma.cjs asset with a SHA-256 digest (or is draft/prerelease).`);
      process.exit(1);
    }
  } else {
    let currentUrl = validateApiUrl(`${apiBase}/releases?per_page=100`, null, "GitHub Releases API");
    const visitedUrls = new Set([currentUrl]);
    const candidates = [];

    for (let page = 1; ; page += 1) {
      const { response, finalUrl } = await fetchApiWithRedirects(currentUrl);
      visitedUrls.add(finalUrl);
      if (!response.ok) {
        if (response.body) await response.body.cancel().catch(() => {});
        console.error(`GitHub Releases API returned HTTP ${response.status} for ${finalUrl}.`);
        process.exit(1);
      }

      let body;
      try {
        body = await response.json();
      } catch (error) {
        console.error(`Failed to parse GitHub Releases response: ${error && error.message ? error.message : error}`);
        process.exit(1);
      }

      if (!Array.isArray(body)) {
        console.error("GitHub Releases API did not return a release list.");
        process.exit(1);
      }

      for (const release of body) {
        const candidate = extractCandidate(release);
        if (candidate) candidates.push(candidate);
      }

      const rawNext = parseNextLink(response.headers.get("link"));
      if (rawNext === null) break;

      const nextUrl = validateApiUrl(rawNext, finalUrl, "GitHub Releases pagination Link");
      if (visitedUrls.has(nextUrl)) {
        console.error(`GitHub Releases pagination loop detected: ${nextUrl}`);
        process.exit(1);
      }
      if (page >= MAX_PAGES) {
        console.error(`GitHub Releases pagination exceeded the maximum of ${MAX_PAGES} pages.`);
        process.exit(1);
      }
      visitedUrls.add(nextUrl);
      currentUrl = nextUrl;
    }

    candidates.sort(compareCandidates);
    chosen = candidates[0] || null;
    if (!chosen) {
      console.error("No published Sigma Studio release with a verified sigma.cjs asset and SHA-256 digest was found.");
      process.exit(1);
    }
  }

  console.error(`Sigma CLI リリース ${chosen.tag} を選択しました (SHA-256: ${chosen.sha256})`);
  process.stdout.write(`${chosen.url}\n${chosen.sha256}\n`);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exit(1);
});
' "$mode" "$tag")

    url=$(printf '%s\n' "$resolved" | sed -n '1p')
    checksum=$(printf '%s\n' "$resolved" | sed -n '2p')
else
    if [ "$#" -ne 3 ]; then
        usage
        exit 2
    fi

    url=$1
    checksum=$2
    destination=$3
    if [ -z "$destination" ]; then
        echo 'Destination path must not be empty.' >&2
        usage
        exit 2
    fi
    if [ -n "${SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX:-}" ]; then
        case "$url" in
            "$SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX"*|https://*) ;;
            *) echo 'Use the HTTPS URL for the sigma.cjs asset.' >&2; exit 2 ;;
        esac
    else
        case "$url" in
            https://*) ;;
            *) echo 'Use the HTTPS URL for the sigma.cjs asset.' >&2; exit 2 ;;
        esac
    fi
fi

node -e 'const digest = process.argv[1];
if (!/^[a-fA-F0-9]{64}$/.test(digest)) {
  console.error("The published SHA-256 digest (64 hex characters) is required.");
  process.exit(2);
}' "$checksum"

directory=$(dirname -- "$destination")
mkdir -p -- "$directory"
temporary=""
setup_out=""
cleanup() {
    if [ -n "$temporary" ]; then
        rm -f -- "$temporary"
    fi
    if [ -n "$setup_out" ]; then
        rm -f -- "$setup_out"
    fi
}
trap 'cleanup' EXIT
trap 'cleanup; exit 129' HUP
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

temporary=$(mktemp "$directory/.sigma.XXXXXXXX")
setup_out=$(mktemp "$directory/.sigma-setup.XXXXXXXX")

run_with_download_ca() {
    if [ -z "${NODE_EXTRA_CA_CERTS:-}" ] && [ -n "${CURL_CA_BUNDLE:-}" ]; then
        NODE_EXTRA_CA_CERTS=$CURL_CA_BUNDLE "$@"
    else
        "$@"
    fi
}

run_with_download_ca node -e '
const { writeFileSync } = require("node:fs");

const [assetUrl, outputPath, installMode] = process.argv.slice(1);
const testDl = process.env.SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX || "";
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GITHUB_USERCONTENT_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+githubusercontent\.com$/i;

function isAllowedGithubAssetUrl(parsed) {
  if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === "github.com" || GITHUB_USERCONTENT_RE.test(host);
}

let testDlOrigin = "";
if (testDl) {
  let parsedTestDl;
  try { parsedTestDl = new URL(testDl); } catch { parsedTestDl = null; }
  if (!parsedTestDl || parsedTestDl.protocol !== "http:" || parsedTestDl.hostname !== "127.0.0.1" || !parsedTestDl.port || parsedTestDl.username || parsedTestDl.password || !testDl.endsWith("/")) {
    console.error("SIGMA_INSTALL_TEST_DOWNLOAD_PREFIX must be a loopback http://127.0.0.1:<port>/ prefix.");
    process.exit(2);
  }
  testDlOrigin = parsedTestDl.origin;
}

let initialParsed;
try {
  if (/[\s\x00-\x1f\x7f]/.test(assetUrl)) throw new Error("invalid chars");
  initialParsed = new URL(assetUrl);
} catch {
  console.error(`Invalid asset URL: ${assetUrl}`);
  process.exit(2);
}

const useTestLoopback = Boolean(testDl) && (installMode === "latest" || installMode === "tag" || assetUrl.startsWith(testDl));
const enforceGithubHosts = !useTestLoopback && (installMode === "latest" || installMode === "tag" || isAllowedGithubAssetUrl(initialParsed));

function validateDownloadUrl(rawUrl, baseUrl, label) {
  if (typeof rawUrl !== "string" || !rawUrl || /[\s\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new Error(`${label} URL is invalid.`);
  }
  let parsed;
  try {
    parsed = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
  } catch {
    throw new Error(`${label} URL could not be parsed: ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} URL must not contain credentials: ${parsed.origin}`);
  }
  if (useTestLoopback) {
    if (parsed.origin !== testDlOrigin) {
      throw new Error(`${label} redirected to disallowed host ${parsed.origin} (expected ${testDlOrigin}).`);
    }
    return parsed.href;
  }
  if (enforceGithubHosts) {
    if (!isAllowedGithubAssetUrl(parsed)) {
      throw new Error(`${label} redirected to disallowed host ${parsed.origin} (only https://github.com and https://*.githubusercontent.com are allowed).`);
    }
    return parsed.href;
  }
  if (parsed.protocol !== "https:" || parsed.origin !== initialParsed.origin) {
    throw new Error(`${label} redirected to disallowed origin ${parsed.origin} (expected ${initialParsed.origin}).`);
  }
  return parsed.href;
}

async function main() {
  let currentUrl = validateDownloadUrl(assetUrl, null, "Asset download");
  let response;
  for (let hop = 0; ; hop += 1) {
    try {
      response = await fetch(currentUrl, {
        headers: { "User-Agent": "sigma-cli-installer" },
        redirect: "manual",
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new Error(`Failed to download sigma.cjs (${currentUrl}): ${error && error.message ? error.message : error}`);
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location");
      if (response.body) await response.body.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Asset download redirect (HTTP ${response.status}) did not include a Location header.`);
      }
      if (hop >= MAX_REDIRECTS) {
        throw new Error(`Asset download exceeded maximum redirect limit (${MAX_REDIRECTS}).`);
      }
      currentUrl = validateDownloadUrl(location, currentUrl, "Asset download");
      continue;
    }

    if (response.url) {
      validateDownloadUrl(response.url, null, "Asset download");
    }
    break;
  }

  if (!response.ok) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new Error(`Failed to download sigma.cjs: HTTP ${response.status} from ${currentUrl}.`);
  }

  const data = Buffer.from(await response.arrayBuffer());
  writeFileSync(outputPath, data);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : String(error));
  process.exit(1);
});
' "$url" "$temporary" "$mode"
node -e 'const {readFileSync} = require("node:fs");
const {createHash} = require("node:crypto");
const actual = createHash("sha256").update(readFileSync(process.argv[1])).digest("hex");
if (actual !== process.argv[2].toLowerCase()) {
  console.error("The sigma.cjs asset checksum does not match.");
  process.exit(1);
}' "$temporary" "$checksum"

# Atomically place the verified file, replacing only an existing regular file (never a symlink or directory).
# If the destination already has the requested SHA-256, keep it untouched so Chromium setup can be retried.
node -e 'const {createHash} = require("node:crypto");
const {lstatSync, readFileSync, renameSync} = require("node:fs");
const [src, dst, expected] = process.argv.slice(1);
try {
  try {
    const info = lstatSync(dst);
    if (!info.isFile() || info.isSymbolicLink()) {
      console.error(`Failed to place sigma.cjs at ${dst}: existing path is not a regular file`);
      process.exit(1);
    }
    const existingDigest = createHash("sha256").update(readFileSync(dst)).digest("hex");
    if (existingDigest === expected.toLowerCase()) {
      console.error(`検証済みの同一 sigma.cjs が配置済みのため、上書きせずに続行します: ${dst}`);
      process.exit(0);
    }
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
  }
  renameSync(src, dst);
} catch (error) {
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
