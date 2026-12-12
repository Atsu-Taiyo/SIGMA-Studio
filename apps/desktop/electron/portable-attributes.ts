import { getAttr, listAttrs, removeAttr, setAttr } from "fs-native-extensions";
import { constants, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { buildCliChildEnv } from "./cli-child-env";
import { spawnCliProcess } from "./cli-spawn";

export class PortableAttributeError extends Error {}

function execute(bin: string, args: string[], options: { env: NodeJS.ProcessEnv; windowsHide?: boolean; signal?: AbortSignal }) {
  options.signal?.throwIfAborted();
  return new Promise<{ stdout: string }>((resolve, reject) => {
    const child = spawnCliProcess(bin, args, { ...options, stdio: "pipe" });
    let stdout = "";
    // Aborting a spawn emits an error before the child and its streams close.
    // Do not clean up its staging directory until the child has actually stopped.
    let failure: Error | undefined;
    child.on("error", error => { failure = error; });
    child.once("close", code => {
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`${bin} exited with code ${code}`));
      else resolve({ stdout });
    });
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    child.stderr.resume();
    child.stdin.end();
  });
}

async function macAcl(file: string, signal?: AbortSignal) {
  // -b escapes newlines in the filename, -n prints ACL principals as UUIDs.
  const result = await execute("/bin/ls", ["-ldneb", file], { signal, env: { NODE_ENV: "production", LC_ALL: "C" } });
  return result.stdout.slice(result.stdout.indexOf("\n") + 1);
}

async function copyWindowsSecurity(file: string, staged: string, signal?: AbortSignal) {
  // NTFS stores the owner, group and DACL separately from alternate data streams.
  // Never interpolate a user path into a PowerShell command.
  const env = buildCliChildEnv([], ["SystemRoot", "TEMP", "TMP", "USERPROFILE"], []);
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await execute(powershell, ["-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    $source = Get-Acl -LiteralPath $env:SIGMA_ORIGINAL
    if ((Get-Acl -LiteralPath $env:SIGMA_STAGED).Sddl -ne $source.Sddl) {
      Set-Acl -LiteralPath $env:SIGMA_STAGED -AclObject $source
      if ((Get-Acl -LiteralPath $env:SIGMA_STAGED).Sddl -ne $source.Sddl) { throw 'ACL' }
    }
  `], { signal, windowsHide: true, env: { ...env, SIGMA_ORIGINAL: file, SIGMA_STAGED: staged } });
}

async function copyAttributes(source: FileHandle, dest: FileHandle) {
  // Includes system.posix_acl_access on Linux, Finder tags on macOS and ADS on NTFS.
  const names = new Set(await listAttrs(source.fd));
  const inherited = new Set(await listAttrs(dest.fd));
  for (const name of inherited) {
    if (!names.has(name)) await removeAttr(dest.fd, name);
  }
  for (const name of names) {
    const value = await getAttr(source.fd, name);
    if (!value) throw new Error("attribute disappeared");
    const matches = async () => {
      const current = await getAttr(dest.fd, name);
      return current && Buffer.from(value).equals(current);
    };
    if (inherited.has(name) && await matches()) continue;
    await setAttr(dest.fd, name, value);
    if (!await matches()) throw new Error("attribute changed");
  }
}

export async function stageReplacement(file: string, staged: string, data: string, source: FileHandle, info: BigIntStats, signal?: AbortSignal) {
  // Darwin ACLs are not xattrs. Seed the private copy with copyfile(3) via cp -p,
  // then verify the actual staged result because cp can skip ownership or ACLs.
  const mac = process.platform === "darwin";
  if (mac) {
    await execute("/bin/cp", ["-pP", file, staged], { signal, env: { NODE_ENV: "production", LC_ALL: "C" } })
      .catch(cause => { throw new PortableAttributeError("copy", { cause }); });
  }
  const pending = await open(staged, mac ? constants.O_RDWR | constants.O_NOFOLLOW | constants.O_TRUNC | constants.O_NONBLOCK : "wx+", 0o600);
  try {
    await pending.writeFile(data, { signal });
    try {
      const initial = await pending.stat({ bigint: true });
      if (initial.uid !== info.uid || initial.gid !== info.gid) await pending.chown(Number(info.uid), Number(info.gid));
      if (initial.mode !== info.mode) await pending.chmod(Number(info.mode) & 0o7777);
      await copyAttributes(source, pending);
      if (mac && await macAcl(file, signal) !== await macAcl(staged, signal)) throw new Error("ACL");
      if (process.platform === "win32") await copyWindowsSecurity(file, staged, signal);
      const result = await pending.stat({ bigint: true });
      if (result.uid !== info.uid || result.gid !== info.gid || result.mode !== info.mode) throw new Error("owner or mode");
    } catch (cause) {
      throw new PortableAttributeError("attributes", { cause });
    }
    await pending.sync();
  } finally {
    await pending.close();
  }
}
