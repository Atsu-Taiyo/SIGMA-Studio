import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const config = require('../apps/desktop/electron-builder.config.cjs');
// Initialize builder's public entry first; its target modules have a CommonJS cycle.
require('app-builder-lib');
const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget');
const { default: AppxTarget } = require('app-builder-lib/out/targets/AppxTarget');
const { LinuxTargetHelper } = require('app-builder-lib/out/targets/LinuxTargetHelper');
const { CancellationToken } = require('builder-util-runtime');

// Run the installed builder's real generators. Only resources and packager metadata are fixtures.
function packager() {
  return {
    config, fileAssociations: config.fileAssociations, platformSpecificBuildOptions: {},
    executableName: 'sigma-studio',
    appInfo: { productName: config.productName, sanitizedProductName: 'SigmaStudio', description: 'Sigma Studio' },
    info: { metadata: { dependencies: {} }, cancellationToken: new CancellationToken() },
    getResource: async () => null, resourceList: Promise.resolve([]),
  };
}

test('NSIS generates only the Sigma association and quotes the file argument', async () => {
  const target = new NsisTarget(packager(), '/unused', 'nsis', { refCount: 0 });
  const install = await target.computeFinalScript('', true, new Map());
  const uninstall = await target.computeFinalScript('', false, new Map());
  assert.match(install, /APP_ASSOCIATE "sigma"/);
  assert.ok(install.includes('$\\"%1$\\"'));
  assert.match(uninstall, /APP_UNASSOCIATE "sigma"/);
  assert.doesNotMatch(install + uninstall, /"(?:json|sigma\.json|sigmadoc\.json)"/);
});

test('AppX generates the dedicated file type without registering generic JSON', async () => {
  const xml = await AppxTarget.prototype.getExtensions.call({ packager: packager(), options: {} }, 'SigmaStudio.exe', 'Sigma Studio');
  assert.match(xml, /<uap:FileType>\.sigma<\/uap:FileType>/);
  assert.doesNotMatch(xml, /\.json/);
});

test('Linux generates a dedicated MIME glob and passes multiple local paths with %F', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sigma-file-associations-'));
  try {
    const metadata = packager();
    metadata.getTempFile = async () => path.join(root, 'sigma.xml');
    const helper = new LinuxTargetHelper(metadata);
    const desktop = await helper.computeDesktopEntry(config.linux);
    const mime = await readFile(await helper.mimeTypeFiles, 'utf8');
    assert.match(desktop, /Exec=.* %F\n/);
    assert.match(desktop, /MimeType=application\/x-sigma-studio;/);
    assert.match(mime, /<glob pattern="\*\.sigma"\/>/);
    assert.doesNotMatch(mime + desktop, /application\/json|\*\.json/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const INSTALLER_SCRIPT = path.resolve(import.meta.dirname, '../apps/desktop/build/installer.nsh');

test('NSIS includes the install script that registers sigma-studio: links, which NSIS does not do on its own', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sigma-installer-script-'));
  try {
    const metadata = packager();
    metadata.getResource = async (custom, ...names) => (custom == null && names.includes('installer.nsh') ? INSTALLER_SCRIPT : null);
    metadata.getTempFile = async (suffix) => path.join(root, `temp${suffix}`);
    metadata.info.buildResourcesDir = path.dirname(INSTALLER_SCRIPT);
    const target = new NsisTarget(metadata, '/unused', 'nsis', { refCount: 0 });
    const header = await target.computeCommonInstallerScriptHeader();
    assert.ok(header.includes(`!include "${INSTALLER_SCRIPT}"`));
    assert.doesNotMatch(await target.computeFinalScript('', true, new Map()), /sigma-studio/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** The commands an installer macro runs, with nested macros and their parameters filled in. */
function expandMacro(script, entry) {
  const macros = new Map();
  for (const match of script.matchAll(/^!macro (\S+)([^\n]*)\n([\s\S]*?)^!macroend/gm)) {
    macros.set(match[1], { params: match[2].trim().split(/\s+/).filter(Boolean), body: match[3] });
  }
  const expand = (name, args = []) => {
    const macro = macros.get(name);
    assert.ok(macro, `missing macro ${name}`);
    const body = macro.params.reduce((text, param, index) => text.replaceAll(`\${${param}}`, args[index]), macro.body);
    return body.replace(/^\s*!insertmacro (\S+)([^\n]*)$/gm, (_, inner, rest) => expand(inner, rest.trim().split(/\s+/).filter(Boolean)));
  };
  return expand(entry).split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith(';'));
}

test('NSIS registers sigma-studio: only in the selected scope and guards migration of legacy user links', async () => {
  const script = await readFile(INSTALLER_SCRIPT, 'utf8');
  // What Electron's app.setAsDefaultProtocolClient writes for this exe (HKCU only): "<exe>" "%1".
  const command = `'"$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" "%1"'`;
  const key = 'Software\\Classes\\sigma-studio';

  const install = expandMacro(script, 'customInstall');
  const writes = install.filter((line) => line.startsWith('WriteRegStr'));
  assert.ok(writes.every((line) => line.startsWith('WriteRegStr SHELL_CONTEXT ')));
  assert.ok(writes.includes(`WriteRegStr SHELL_CONTEXT "${key}\\shell\\open\\command" "" ${command}`));
  assert.ok(writes.includes(`WriteRegStr SHELL_CONTEXT "${key}" "URL Protocol" ""`));

  const removeUser = `DeleteRegKey HKCU "${key}"`;
  assert.deepEqual(install.filter((line) => line.startsWith('DeleteRegKey')), [removeUser]);
  for (const guard of [
    '${if} $installMode == "all"',
    '${if} $3 == "URL:sigma-studio"',
    '${andIf} $3 == "${APP_EXECUTABLE_FILENAME}"',
    '${if} $1 == "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
    '${orIf} $3 == 2',
    '${orIf} $3 == 3',
  ]) {
    assert.ok(install.includes(guard) && install.indexOf(guard) < install.indexOf(removeUser), guard);
  }

  // Uninstall and update: in both places, delete only a link to the exe being removed; leave other installs alone.
  const uninstall = expandMacro(script, 'customUnInstall');
  assert.equal(uninstall.filter((line) => line.startsWith('DeleteRegKey')).length, 2);
  for (const root of ['SHELL_CONTEXT', 'HKCU']) {
    const read = uninstall.indexOf(`ReadRegStr $0 ${root} "${key}\\shell\\open\\command" ""`);
    const remove = uninstall.indexOf(`DeleteRegKey ${root} "${key}"`);
    assert.ok(read >= 0 && remove > read);
    assert.equal(uninstall[remove - 1], `\${if} $0 == ${command}`);
  }
  // Not skipped on update: the old exe's link goes, and the new install writes its own afterwards.
  assert.ok(!uninstall.some((line) => line.includes('isUpdated')));
  const templates = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis');
  const section = await readFile(path.join(templates, 'installSection.nsh'), 'utf8');
  assert.ok(section.indexOf('!insertmacro uninstallOldVersion') < section.indexOf('!insertmacro customInstall'));
  assert.match(await readFile(path.join(templates, 'uninstaller.nsh'), 'utf8'), /Section "un\.\$\{UNINSTALL_SECTION_NAME\}"[\s\S]*?!insertmacro customUnInstall/);
});

test('AppX and macOS register sigma-studio: from the builder protocols', async () => {
  assert.deepEqual(config.protocols.flatMap((protocol) => protocol.schemes), ['sigma-studio']);
  const xml = await AppxTarget.prototype.getExtensions.call({ packager: packager(), options: {} }, 'SigmaStudio.exe', 'Sigma Studio');
  assert.match(xml, /<uap:Protocol Name="sigma-studio">/);
});
