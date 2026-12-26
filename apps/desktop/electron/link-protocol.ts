import { once } from "node:events";
import { stat } from "node:fs/promises";
import path from "node:path";
import { text } from "node:stream/consumers";
import { SHARE_LINK_SCHEME } from "@/features/collaboration/model/share-link";
import { buildCliChildEnv } from "./cli-child-env";
import { spawnCliProcess } from "./cli-spawn";

type Commands = { machine: string | null; user: string | null };
type Registry = {
  read(): Promise<Commands>;
  removeUserIfUnchanged(expected: Commands): Promise<void>;
};

// Read the two hives separately. Electron's isDefaultProtocolClient only looks at HKCU.
// Use .NET strings instead of parsing localized reg.exe output in the system code page.
const registryScript = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $key = 'Software\Classes\' + $env:SIGMA_SCHEME
  function Read-Command($root) {
    $protocol = $root.OpenSubKey($key)
    if ($null -eq $protocol -or $null -eq $protocol.GetValue('URL Protocol')) { return $null }
    if ($root -eq [Microsoft.Win32.Registry]::CurrentUser -and $protocol.GetValue('') -ne ('URL:' + $env:SIGMA_SCHEME)) { return $null }
    $command = $protocol.OpenSubKey('shell\open\command')
    if ($null -ne $command) { return $command.GetValue('') }
  }
  $machine = Read-Command ([Microsoft.Win32.Registry]::LocalMachine)
  $user = Read-Command ([Microsoft.Win32.Registry]::CurrentUser)
  if ($env:SIGMA_EXPECTED_USER) {
    if ($machine -ceq $env:SIGMA_EXPECTED_MACHINE -and $user -ceq $env:SIGMA_EXPECTED_USER) {
      [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($key, $false)
    }
  } else {
    @{ machine = $machine; user = $user } | ConvertTo-Json -Compress
  }
`;

async function runRegistryScript(expected?: Commands) {
  const powershell = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawnCliProcess(powershell, ["-NoProfile", "-NonInteractive", "-Command", registryScript], {
    windowsHide: true, timeout: 5000, stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...buildCliChildEnv([], ["SystemRoot", "TEMP", "TMP", "USERPROFILE"], []),
      SIGMA_SCHEME: SHARE_LINK_SCHEME,
      SIGMA_EXPECTED_MACHINE: expected?.machine ?? "",
      SIGMA_EXPECTED_USER: expected?.user ?? "",
    },
  });
  const [[code], output] = await Promise.all([once(child, "close"), text(child.stdout)]);
  if (code !== 0) throw new Error("Windows protocol registry operation failed");
  return output;
}

const windowsRegistry: Registry = {
  async read() { return JSON.parse(await runRegistryScript()); },
  async removeUserIfUnchanged(expected) { await runRegistryScript(expected); },
};

async function isMissing(file: string) {
  try {
    await stat(file);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export async function registerLinkProtocol(
  app: Pick<Electron.App, "isPackaged" | "setAsDefaultProtocolClient">,
  { platform = process.platform, execPath = process.execPath, registry = windowsRegistry, missing = isMissing } = {},
) {
  // A development launch must never take over the installed application's links.
  if (!app.isPackaged) return;
  if (platform === "win32") {
    const commands = await registry.read();
    const current = `"${execPath}" "%1"`.toLowerCase();
    if (commands.machine?.toLowerCase() === current) {
      // Only migrate our exact quoted command. Keep another live installation or a custom handler.
      const previous = commands.user?.match(/^"([a-z]:\\[^"]+)" "%1"$/i)?.[1];
      const duplicate = commands.user?.toLowerCase() === current;
      const sameName = previous && path.win32.basename(previous).toLowerCase() === path.win32.basename(execPath).toLowerCase();
      if (duplicate || (sameName && await missing(previous))) {
        await registry.removeUserIfUnchanged(commands);
      }
      return;
    }
  }
  app.setAsDefaultProtocolClient(SHARE_LINK_SCHEME);
}
