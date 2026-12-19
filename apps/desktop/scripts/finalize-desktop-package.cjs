/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads this hook as CommonJS. */
const { Arch } = require("builder-util");
const checkNativeLockPackage = require("./check-native-lock-package.cjs");
const { packageDshRuntime } = require("./package-dsh-runtime.cjs");

module.exports = async function finalizeDesktopPackage(context) {
  const { electronPlatformName: platform, appOutDir, arch, packager } = context;
  if (platform === "darwin" || platform === "win32") {
    await packageDshRuntime(packager.getResourcesDir(appOutDir), platform, Arch[arch]);
  }
  await checkNativeLockPackage(context);
  // Windows の実行ファイル・DLL のデバッグ情報を Sentry へ送る。SENTRY_AUTH_TOKEN が無ければ何もしない。
  if (platform === "win32") {
    const { uploadDebugFiles } = await import("./sentry-release-artifacts.mjs");
    uploadDebugFiles(appOutDir);
  }
};
