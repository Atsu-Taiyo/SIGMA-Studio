import { constants, type BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, rmdir, unlink, type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicRename } from "../electron/atomic-rename";
import { tryLockFileDescriptor } from "../electron/file-lock-native";
import { AgentCliError } from "./agent-client";

export const LOCAL_ORGANIZE_ACTIONS = ["mkdir", "rename", "move", "copy", "delete"] as const;
export type LocalOrganizeAction = (typeof LOCAL_ORGANIZE_ACTIONS)[number];
export type LocalOrganizeKind = "file" | "directory";

export interface LocalOrganizeEntry {
  action: LocalOrganizeAction;
  kind: LocalOrganizeKind;
  before: string | null;
  after: string | null;
}

export interface LocalOrganizeCounts {
  files: number;
  directories: number;
  total: number;
}

export type LocalOrganizeResult = {
  action: LocalOrganizeAction;
  dryRun: boolean;
  applied: boolean;
  entries: LocalOrganizeEntry[];
  collisions: string[];
  counts: LocalOrganizeCounts;
  requiresYes?: true;
};

interface FileIdentity {
  dev: bigint;
  ino: bigint;
}

interface RelativeTarget {
  root: string;
  relative: string;
  segments: string[];
  absolute: string;
}

interface RootState {
  root: string;
  identity: FileIdentity;
}

interface ScannedEntry {
  relative: string;
  path: string;
  kind: LocalOrganizeKind;
  info: BigIntStats;
}

interface CreatedFile {
  path: string;
  identity: FileIdentity;
}

interface CreatedDirectory {
  path: string;
  identity: FileIdentity;
}

const noFollow = constants.O_NOFOLLOW ?? 0;
const nonBlock = constants.O_NONBLOCK ?? 0;
const linkFallbackCodes = new Set(["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK", "EINVAL"]);
const unsupportedLockCodes = new Set(["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL", "ENOLCK"]);

const identityOf = (info: { dev: bigint; ino: bigint }): FileIdentity => ({ dev: info.dev, ino: info.ino });
const sameIdentity = (left: FileIdentity, right: FileIdentity) => left.dev === right.dev && left.ino === right.ino;
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code ?? "";
const invalid = (message: string, nextAction?: string) => new AgentCliError("INVALID_INPUT", message, nextAction);
const conflict = (message: string) => new AgentCliError("LOCAL_CONFLICT", message, "変更が終わってから再実行してください。");
const alreadyExists = (relative: string) => new AgentCliError(
  "ALREADY_EXISTS", `移動先またはコピー先に既に項目があります: ${relative}`, "別の名前を指定するか、既存の項目を確認してください。", { path: relative },
);

function fsFailure(error: unknown, message: string, target = ""): AgentCliError {
  if (error instanceof AgentCliError) return error;
  const code = errorCode(error);
  const suffix = target ? `: ${target}` : "";
  if (code === "ENOENT") return new AgentCliError("NOT_FOUND", `${message}${suffix}`, "対象のパスを確認してください。");
  if (code === "EEXIST") return new AgentCliError("ALREADY_EXISTS", `${message}${suffix}`, "別の名前を指定してください。");
  if (code === "EBUSY" || code === "EAGAIN" || code === "EWOULDBLOCK") {
    return new AgentCliError("LOCAL_CONFLICT", `${message}${suffix}`, "使用中のアプリや処理を閉じてから再実行してください。");
  }
  if (code === "ELOOP") return new AgentCliError("INVALID_INPUT", `${message}${suffix}`, "リンクではなく通常のファイルまたはフォルダを指定してください。");
  if (code === "ENOTDIR") return new AgentCliError("INVALID_INPUT", `${message}${suffix}`, "途中の要素がフォルダか確認してください。");
  return new AgentCliError("INVALID_OUTPUT", `${message}${suffix}（${code || "UNKNOWN"}）`, "パスと権限を確認してください。");
}

function parseRelativePath(value: string, label: string, root: RootState): RelativeTarget {
  if (typeof value !== "string" || !value || value.includes("\0")) {
    throw invalid(`${label}を指定してください。`);
  }
  if (path.isAbsolute(value)) {
    throw invalid(`${label}はルートからの相対パスで指定してください: ${value}`, "ルートの外や絶対パスは扱えません。");
  }
  if (value.split(/[\\/]/u).includes("..")) {
    throw invalid(`${label}に .. は使えません: ${value}`, "ルートの中の相対パスを指定してください。");
  }
  const normalized = path.normalize(value);
  if (path.isAbsolute(normalized)) {
    throw invalid(`${label}はルートからの相対パスで指定してください: ${value}`);
  }
  const segments = normalized.split(path.sep).filter((segment) => segment !== "" && segment !== ".");
  if (!segments.length) {
    throw invalid(`${label}にルート自身は指定できません。`, "ルートの中の項目を指定してください。");
  }
  const absolute = path.resolve(root.root, ...segments);
  const relativeNative = path.relative(root.root, absolute);
  if (!relativeNative || relativeNative === ".." || relativeNative.startsWith(`..${path.sep}`) || path.isAbsolute(relativeNative)) {
    throw invalid(`${label}がルートの外を指しています: ${value}`, "ルートの中の相対パスを指定してください。");
  }
  return { root: root.root, relative: relativeNative.split(path.sep).join("/"), segments, absolute };
}

function directoryMode(info: BigIntStats) {
  return (Number(info.mode) & 0o777) | 0o700;
}

function fileMode(info: BigIntStats) {
  return (Number(info.mode) & 0o777) || 0o600;
}

function countEntries(entries: LocalOrganizeEntry[]): LocalOrganizeCounts {
  const files = entries.filter((entry) => entry.kind === "file").length;
  const directories = entries.filter((entry) => entry.kind === "directory").length;
  return { files, directories, total: entries.length };
}

function resultOf(
  action: LocalOrganizeAction,
  entries: LocalOrganizeEntry[],
  collisions: string[],
  dryRun: boolean,
  applied: boolean,
  requiresYes = false,
): LocalOrganizeResult {
  return {
    action,
    dryRun,
    applied,
    entries,
    collisions: [...collisions],
    counts: countEntries(entries),
    ...(requiresYes ? { requiresYes: true as const } : {}),
  };
}

async function resolveRoot(root: string): Promise<RootState> {
  if (typeof root !== "string" || !root || root.includes("\0")) {
    throw invalid("整理するルートフォルダを指定してください。");
  }
  const absolute = path.resolve(root);
  let info: BigIntStats;
  try {
    info = await lstat(absolute, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new AgentCliError("NOT_FOUND", `整理するルートフォルダがありません: ${root}`, "存在するフォルダを指定してください。");
    }
    throw fsFailure(error, "ルートフォルダを確認できませんでした", root);
  }
  if (info.isSymbolicLink()) {
    throw invalid("ルートにはリンクではなく通常のフォルダを指定してください。", "リンク先ではなく実体のフォルダを指定してください。");
  }
  if (!info.isDirectory()) {
    throw invalid(`ルートがフォルダではありません: ${root}`, "フォルダを指定してください。");
  }
  let resolved: string;
  try {
    resolved = await realpath(absolute);
  } catch (error) {
    throw fsFailure(error, "ルートフォルダを確認できませんでした", root);
  }
  const resolvedInfo = await lstat(resolved, { bigint: true }).catch((error: unknown) => {
    throw fsFailure(error, "ルートフォルダを確認できませんでした", root);
  });
  if (!resolvedInfo.isDirectory() || resolvedInfo.isSymbolicLink() || !sameIdentity(identityOf(info), identityOf(resolvedInfo))) {
    throw conflict("ルートフォルダが変わりました。");
  }
  return { root: resolved, identity: identityOf(resolvedInfo) };
}

async function assertRootUnchanged(root: RootState): Promise<void> {
  let info: BigIntStats;
  try {
    info = await lstat(root.root, { bigint: true });
  } catch (error) {
    throw fsFailure(error, "ルートフォルダを確認できませんでした", root.root);
  }
  if (!info.isDirectory() || info.isSymbolicLink() || !sameIdentity(identityOf(info), root.identity)) {
    throw conflict("ルートフォルダが変わりました。");
  }
}

async function pathInfo(target: RelativeTarget): Promise<BigIntStats> {
  let walked = target.root;
  let info: BigIntStats | undefined;
  for (let index = 0; index < target.segments.length; index += 1) {
    walked = path.join(walked, target.segments[index]!);
    try {
      info = await lstat(walked, { bigint: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        throw new AgentCliError("NOT_FOUND", `対象が見つかりません: ${target.relative}`, "ルートからの相対パスを確認してください。");
      }
      if (errorCode(error) === "ENOTDIR") throw invalid(`途中の要素がフォルダではありません: ${target.relative}`);
      throw fsFailure(error, "パスを確認できませんでした", target.relative);
    }
    if (info.isSymbolicLink()) {
      throw invalid(`リンクは扱えません: ${target.relative}`, "通常のファイルまたはフォルダを指定してください。");
    }
    if (index < target.segments.length - 1 && !info.isDirectory()) {
      throw invalid(`途中の要素がフォルダではありません: ${target.relative}`);
    }
  }
  return info!;
}

async function destinationInfo(target: RelativeTarget): Promise<{ existing: BigIntStats | null }> {
  const parentSegments = target.segments.slice(0, -1);
  let parent = target.root;
  for (const segment of parentSegments) {
    parent = path.join(parent, segment);
    let info: BigIntStats;
    try {
      info = await lstat(parent, { bigint: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        throw new AgentCliError("NOT_FOUND", `移動先またはコピー先のフォルダがありません: ${target.relative}`, "親フォルダを作ってから再実行してください。");
      }
      throw fsFailure(error, "移動先またはコピー先を確認できませんでした", target.relative);
    }
    if (info.isSymbolicLink()) {
      throw invalid(`リンクは扱えません: ${target.relative}`, "通常のフォルダを指定してください。");
    }
    if (!info.isDirectory()) {
      throw invalid(`移動先またはコピー先の途中がフォルダではありません: ${target.relative}`);
    }
  }
  let existing: BigIntStats | null = null;
  try {
    existing = await lstat(target.absolute, { bigint: true });
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      throw fsFailure(error, "移動先またはコピー先を確認できませんでした", target.relative);
    }
  }
  if (existing?.isSymbolicLink()) {
    throw invalid(`リンクは扱えません: ${target.relative}`, "通常のファイルまたはフォルダを指定してください。");
  }
  return { existing };
}

async function scanSourceTree(source: RelativeTarget): Promise<ScannedEntry[]> {
  const sourceInfo = await pathInfo(source);
  if (sourceInfo.isFile()) {
    if (!/\.sigma$/iu.test(source.relative)) {
      throw invalid(`.sigma ファイル以外は扱えません: ${source.relative}`, ".sigma ファイルまたはフォルダを指定してください。");
    }
    return [{ relative: source.relative, path: source.absolute, kind: "file", info: sourceInfo }];
  }
  if (!sourceInfo.isDirectory()) {
    throw invalid(`.sigma ファイルまたはフォルダを指定してください: ${source.relative}`);
  }
  const entries: ScannedEntry[] = [{ relative: source.relative, path: source.absolute, kind: "directory", info: sourceInfo }];
  async function walk(directory: string, relative: string): Promise<void> {
    let names: string[];
    try {
      names = (await readdir(directory)).sort();
    } catch (error) {
      throw fsFailure(error, "フォルダの内容を確認できませんでした", relative);
    }
    for (const name of names) {
      const childPath = path.join(directory, name);
      const childRelative = `${relative}/${name}`;
      let info: BigIntStats;
      try {
        info = await lstat(childPath, { bigint: true });
      } catch (error) {
        throw fsFailure(error, "フォルダの内容を確認できませんでした", childRelative);
      }
      if (info.isSymbolicLink()) {
        throw invalid(`リンクは扱えません: ${childRelative}`, "リンクを含むフォルダは整理できません。");
      }
      if (info.isDirectory()) {
        entries.push({ relative: childRelative, path: childPath, kind: "directory", info });
        await walk(childPath, childRelative);
      } else if (info.isFile()) {
        if (!/\.sigma$/iu.test(name)) {
          throw invalid(`.sigma 以外のファイルを含むため整理できません: ${childRelative}`, "フォルダ内を .sigma ファイルとフォルダだけにしてください。");
        }
        entries.push({ relative: childRelative, path: childPath, kind: "file", info });
      } else {
        throw invalid(`通常のファイルまたはフォルダではない項目があります: ${childRelative}`);
      }
    }
  }
  await walk(source.absolute, source.relative);
  return entries;
}

function mapDestinationEntries(action: LocalOrganizeAction, entries: ScannedEntry[], sourceRelative: string, destinationRelative: string): LocalOrganizeEntry[] {
  return entries.map((entry) => {
    const suffix = entry.relative === sourceRelative ? "" : entry.relative.slice(sourceRelative.length + 1);
    return {
      action,
      kind: entry.kind,
      before: entry.relative,
      after: suffix ? `${destinationRelative}/${suffix}` : destinationRelative,
    };
  });
}

async function assertNotOpenInDesktop(entry: ScannedEntry): Promise<void> {
  const directory = path.join(os.tmpdir(), "sigma-open-" + process.getuid?.());
  // Same marker that portable-document.ts checks before replacing a document.
  const prefix = `${entry.info.dev}-${entry.info.ino}-`;
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (!Number.isSafeInteger(pid) || pid < 1) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (errorCode(error) === "ESRCH") continue;
    }
    throw new AgentCliError(
      "LOCAL_CONFLICT",
      `教材がアプリで開かれています: ${entry.relative}`,
      "アプリのウィンドウを閉じてから再実行してください。",
    );
  }
}

async function openLockedFile(entry: ScannedEntry, mode: "shared" | "exclusive"): Promise<FileHandle> {
  let handle: FileHandle | undefined;
  let shared = mode === "shared";
  if (mode === "exclusive") {
    try {
      handle = await open(entry.path, constants.O_RDWR | noFollow | nonBlock);
    } catch (error) {
      const code = errorCode(error);
      if (!["EACCES", "EPERM", "EROFS"].includes(code)) {
        throw fsFailure(error, "ファイルを開けませんでした", entry.relative);
      }
      shared = true;
    }
  }
  if (!handle) {
    try {
      handle = await open(entry.path, constants.O_RDONLY | noFollow | nonBlock);
    } catch (error) {
      throw fsFailure(error, "ファイルを開けませんでした", entry.relative);
    }
  }
  try {
    const opened = await handle.stat({ bigint: true });
    const current = await lstat(entry.path, { bigint: true });
    if (!opened.isFile() || !sameIdentity(identityOf(opened), identityOf(entry.info)) || !sameIdentity(identityOf(current), identityOf(entry.info))) {
      throw conflict(`ファイルが変わりました: ${entry.relative}`);
    }
    let granted: boolean;
    try {
      granted = tryLockFileDescriptor(handle.fd, shared);
    } catch (error) {
      if (unsupportedLockCodes.has(errorCode(error))) {
        throw new AgentCliError(
          "LOCAL_CONFLICT",
          `この保存先ではファイルの排他ロックを使えないため中止しました: ${entry.relative}`,
          "ロックを使える保存先で再実行してください。",
        );
      }
      throw error;
    }
    if (!granted) throw conflict(`ファイルが使用中です: ${entry.relative}`);
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    if (error instanceof AgentCliError) throw error;
    throw fsFailure(error, "ファイルを使用中か確認できませんでした", entry.relative);
  }
}

async function closeHandles(handles: FileHandle[]): Promise<void> {
  await Promise.all(handles.map((handle) => handle.close().catch(() => {})));
}

async function assertPathIdentity(entry: ScannedEntry): Promise<BigIntStats> {
  let info: BigIntStats;
  try {
    info = await lstat(entry.path, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw conflict(`整理中に対象が無くなりました: ${entry.relative}`);
    throw fsFailure(error, "対象を確認できませんでした", entry.relative);
  }
  if (info.isSymbolicLink() || !sameIdentity(identityOf(info), identityOf(entry.info))
      || (entry.kind === "file" ? !info.isFile() : !info.isDirectory())) {
    throw conflict(`整理中に対象が変わりました: ${entry.relative}`);
  }
  return info;
}

async function assertDestinationAbsent(target: RelativeTarget): Promise<void> {
  let parent = target.root;
  for (const segment of target.segments.slice(0, -1)) {
    parent = path.join(parent, segment);
    let info: BigIntStats;
    try {
      info = await lstat(parent, { bigint: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        throw new AgentCliError("NOT_FOUND", `移動先またはコピー先のフォルダがありません: ${target.relative}`, "親フォルダを作ってから再実行してください。");
      }
      throw fsFailure(error, "移動先またはコピー先を確認できませんでした", target.relative);
    }
    if (info.isSymbolicLink()) throw invalid(`リンクは扱えません: ${target.relative}`, "通常のフォルダを指定してください。");
    if (!info.isDirectory()) throw invalid(`移動先またはコピー先の途中がフォルダではありません: ${target.relative}`);
  }
  try {
    await lstat(target.absolute, { bigint: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw fsFailure(error, "移動先またはコピー先を確認できませんでした", target.relative);
  }
  throw alreadyExists(target.relative);
}

async function removeCreatedFile(file: string, expected: FileIdentity): Promise<void> {
  try {
    const current = await lstat(file, { bigint: true });
    if (current.isFile() && sameIdentity(identityOf(current), expected)) await unlink(file);
  } catch {
    // Best effort: only remove the exact file this run created.
  }
}

async function removeCreatedDirectory(directory: string, expected: FileIdentity): Promise<void> {
  try {
    const current = await lstat(directory, { bigint: true });
    if (current.isDirectory() && sameIdentity(identityOf(current), expected)) await rmdir(directory);
  } catch {
    // rmdir only removes an empty directory we created; anything else is preserved.
  }
}

async function rollbackCreated(files: CreatedFile[], directories: CreatedDirectory[]): Promise<void> {
  for (const file of [...files].reverse()) await removeCreatedFile(file.path, file.identity);
  for (const directory of [...directories].reverse()) await removeCreatedDirectory(directory.path, directory.identity);
}

async function openExclusiveFile(file: string, mode: number, targetRelative: string): Promise<FileHandle> {
  try {
    return await open(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, mode);
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw alreadyExists(targetRelative);
    throw fsFailure(error, "コピー先を作成できませんでした", targetRelative);
  }
}

async function writeExclusiveFile(file: string, bytes: Buffer, mode: number, targetRelative: string): Promise<FileIdentity> {
  const handle = await openExclusiveFile(file, mode, targetRelative);
  let created: FileIdentity | undefined;
  let failed = false;
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw new AgentCliError("INVALID_OUTPUT", `コピー先が通常のファイルではありません: ${targetRelative}`);
    created = identityOf(opened);
    await handle.writeFile(bytes);
    await handle.sync();
    const written = await handle.stat({ bigint: true });
    if (written.size !== BigInt(bytes.length)) {
      throw new AgentCliError("INVALID_OUTPUT", `書き込んだファイルの大きさが一致しません: ${targetRelative}`);
    }
    return created;
  } catch (error) {
    failed = true;
    throw error instanceof AgentCliError ? error : fsFailure(error, "ファイルを書き込めませんでした", targetRelative);
  } finally {
    await handle.close().catch(() => {});
    if (failed && created) await removeCreatedFile(file, created);
  }
}

async function copyLockedFile(handle: FileHandle, entry: ScannedEntry, destination: string, destinationRelative: string): Promise<FileIdentity> {
  const before = await handle.stat({ bigint: true });
  if (!sameIdentity(identityOf(before), identityOf(entry.info))) throw conflict(`ファイルが変わりました: ${entry.relative}`);
  const bytes = await handle.readFile();
  const after = await handle.stat({ bigint: true });
  if (!sameIdentity(identityOf(after), identityOf(entry.info)) || after.size !== before.size
      || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
    throw conflict(`コピー中にファイルが変わりました: ${entry.relative}`);
  }
  await assertPathIdentity(entry);
  return writeExclusiveFile(destination, bytes, fileMode(entry.info), destinationRelative);
}

async function copyFileWithLock(entry: ScannedEntry, destination: string, destinationRelative: string): Promise<FileIdentity> {
  const handle = await openLockedFile(entry, "shared");
  try {
    return await copyLockedFile(handle, entry, destination, destinationRelative);
  } finally {
    await handle.close().catch(() => {});
  }
}

function childTarget(destination: RelativeTarget, sourceRelative: string, entry: ScannedEntry): RelativeTarget {
  const inner = entry.relative === sourceRelative ? "" : entry.relative.slice(sourceRelative.length + 1);
  if (!inner) return destination;
  return {
    root: destination.root,
    relative: `${destination.relative}/${inner}`,
    segments: [...destination.segments, ...inner.split("/")],
    absolute: path.resolve(destination.absolute, ...inner.split("/")),
  };
}

async function copyChildren(
  entries: ScannedEntry[],
  sourceRelative: string,
  destination: RelativeTarget,
  locked: Map<string, FileHandle> | undefined,
  createdFiles: CreatedFile[],
  createdDirs: CreatedDirectory[],
): Promise<void> {
  for (const entry of entries.slice(1)) {
    const target = childTarget(destination, sourceRelative, entry);
    if (entry.kind === "directory") {
      try {
        await mkdir(target.absolute, { mode: directoryMode(entry.info) });
      } catch (error) {
        if (errorCode(error) === "EEXIST") throw alreadyExists(target.relative);
        throw fsFailure(error, "コピー先のフォルダを作成できませんでした", target.relative);
      }
      let info: BigIntStats;
      try {
        info = await lstat(target.absolute, { bigint: true });
      } catch (error) {
        await rmdir(target.absolute).catch(() => {});
        throw fsFailure(error, "コピー先のフォルダを確認できませんでした", target.relative);
      }
      if (!info.isDirectory() || info.isSymbolicLink()) throw conflict(`コピー先のフォルダが変わりました: ${target.relative}`);
      createdDirs.push({ path: target.absolute, identity: identityOf(info) });
    } else {
      const handle = locked?.get(entry.path);
      const created = handle
        ? await copyLockedFile(handle, entry, target.absolute, target.relative)
        : await copyFileWithLock(entry, target.absolute, target.relative);
      createdFiles.push({ path: target.absolute, identity: created });
    }
  }
}

async function createDirectoryExclusive(target: RelativeTarget, mode: number): Promise<CreatedDirectory> {
  try {
    await mkdir(target.absolute, { mode });
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw alreadyExists(target.relative);
    throw fsFailure(error, "フォルダを作成できませんでした", target.relative);
  }
  let info: BigIntStats;
  try {
    info = await lstat(target.absolute, { bigint: true });
  } catch (error) {
    await rmdir(target.absolute).catch(() => {});
    throw fsFailure(error, "作成したフォルダを確認できませんでした", target.relative);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw conflict(`作成したフォルダが変わりました: ${target.relative}`);
  }
  return { path: target.absolute, identity: identityOf(info) };
}

async function executeCopy(entries: ScannedEntry[], sourceRelative: string, destination: RelativeTarget): Promise<void> {
  const top = entries[0]!;
  if (top.kind === "file") {
    const handle = await openLockedFile(top, "shared");
    try {
      await assertDestinationAbsent(destination);
      await copyLockedFile(handle, top, destination.absolute, destination.relative);
    } finally {
      await handle.close().catch(() => {});
    }
    return;
  }
  const createdFiles: CreatedFile[] = [];
  const createdDirs: CreatedDirectory[] = [];
  try {
    await assertDestinationAbsent(destination);
    createdDirs.push(await createDirectoryExclusive(destination, directoryMode(top.info)));
    await copyChildren(entries, sourceRelative, destination, undefined, createdFiles, createdDirs);
  } catch (error) {
    await rollbackCreated(createdFiles, createdDirs);
    throw error instanceof AgentCliError ? error : fsFailure(error, "フォルダをコピーできませんでした", destination.relative);
  }
}

async function executeMoveFile(entry: ScannedEntry, destination: RelativeTarget): Promise<void> {
  await assertNotOpenInDesktop(entry);
  const handle = await openLockedFile(entry, "exclusive");
  try {
    await assertDestinationAbsent(destination);
    await assertPathIdentity(entry);
    let linked = false;
    try {
      await link(entry.path, destination.absolute);
      linked = true;
    } catch (error) {
      const code = errorCode(error);
      if (code === "EEXIST") throw alreadyExists(destination.relative);
      if (!linkFallbackCodes.has(code)) throw fsFailure(error, "ファイルを移動できませんでした", destination.relative);
    }
    if (linked) {
      try {
        await unlink(entry.path);
      } catch (error) {
        await removeCreatedFile(destination.absolute, identityOf(entry.info));
        throw fsFailure(error, "元のファイルを削除できませんでした", entry.relative);
      }
      return;
    }
    const created = await copyLockedFile(handle, entry, destination.absolute, destination.relative);
    try {
      await assertPathIdentity(entry);
      await unlink(entry.path);
    } catch (error) {
      await removeCreatedFile(destination.absolute, created);
      if (error instanceof AgentCliError) throw error;
      throw fsFailure(error, "元のファイルを削除できませんでした", entry.relative);
    }
  } finally {
    await handle.close().catch(() => {});
  }
}

async function deleteEntries(entries: ScannedEntry[]): Promise<void> {
  const files = entries.filter((entry) => entry.kind === "file")
    .sort((left, right) => right.relative.length - left.relative.length);
  const directories = entries.filter((entry) => entry.kind === "directory")
    .sort((left, right) => right.relative.split("/").length - left.relative.split("/").length || right.relative.localeCompare(left.relative));
  for (const entry of files) {
    await assertPathIdentity(entry);
    try {
      await unlink(entry.path);
    } catch (error) {
      throw fsFailure(error, "ファイルを削除できませんでした", entry.relative);
    }
  }
  for (const entry of directories) {
    await assertPathIdentity(entry);
    try {
      await rmdir(entry.path);
    } catch (error) {
      if (errorCode(error) === "ENOTEMPTY") {
        throw new AgentCliError(
          "LOCAL_CONFLICT",
          `フォルダに新しい項目が追加されたため削除を中止しました: ${entry.relative}`,
          "内容を確認してから再実行してください。",
        );
      }
      throw fsFailure(error, "フォルダを削除できませんでした", entry.relative);
    }
  }
}

async function executeMoveDirectory(entries: ScannedEntry[], sourceRelative: string, destination: RelativeTarget): Promise<void> {
  const top = entries[0]!;
  const handles = new Map<string, FileHandle>();
  const allHandles: FileHandle[] = [];
  try {
    for (const entry of entries) {
      if (entry.kind !== "file") continue;
      await assertNotOpenInDesktop(entry);
      const handle = await openLockedFile(entry, "exclusive");
      handles.set(entry.path, handle);
      allHandles.push(handle);
    }
    await assertDestinationAbsent(destination);
    const placeholder = await createDirectoryExclusive(destination, directoryMode(top.info));
    try {
      const current = await lstat(destination.absolute, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || !sameIdentity(identityOf(current), placeholder.identity)) {
        throw conflict(`移動先が変わりました: ${destination.relative}`);
      }
      await atomicRename(top.path, destination.absolute, process.platform);
      return;
    } catch (error) {
      if (error instanceof AgentCliError) {
        await removeCreatedDirectory(destination.absolute, placeholder.identity);
        throw error;
      }
      if (errorCode(error) !== "EXDEV") {
        await removeCreatedDirectory(destination.absolute, placeholder.identity);
        if (errorCode(error) === "EEXIST" || errorCode(error) === "ENOTEMPTY") throw alreadyExists(destination.relative);
        throw fsFailure(error, "フォルダを移動できませんでした", destination.relative);
      }
      const createdFiles: CreatedFile[] = [];
      const createdDirs: CreatedDirectory[] = [];
      try {
        await copyChildren(entries, sourceRelative, destination, handles, createdFiles, createdDirs);
      } catch (copyError) {
        await rollbackCreated(createdFiles, createdDirs);
        await removeCreatedDirectory(destination.absolute, placeholder.identity);
        throw copyError instanceof AgentCliError ? copyError : fsFailure(copyError, "フォルダを移動できませんでした", destination.relative);
      }
      await deleteEntries(entries);
      return;
    }
  } finally {
    await closeHandles(allHandles);
  }
}

async function executeDelete(entries: ScannedEntry[]): Promise<void> {
  const handles: FileHandle[] = [];
  try {
    for (const entry of entries) {
      if (entry.kind !== "file") continue;
      await assertNotOpenInDesktop(entry);
      handles.push(await openLockedFile(entry, "exclusive"));
    }
    await deleteEntries(entries);
  } finally {
    await closeHandles(handles);
  }
}

export async function organizeLocal(
  root: string,
  action: string,
  source: string,
  destination: string | undefined,
  options: { yes?: boolean; "dry-run"?: boolean } = {},
): Promise<LocalOrganizeResult> {
  try {
    if (!(LOCAL_ORGANIZE_ACTIONS as readonly string[]).includes(action)) {
      throw invalid(`不明な整理操作です: ${action}`, `操作は ${LOCAL_ORGANIZE_ACTIONS.join(" / ")} のいずれかを指定してください。`);
    }
    const organizeAction = action as LocalOrganizeAction;
    const dryRun = options?.["dry-run"] === true;
    const rootState = await resolveRoot(root);
    if (organizeAction === "mkdir" || organizeAction === "delete") {
      if (destination !== undefined) throw invalid(`${organizeAction} では destination を指定しません。`);
      const target = parseRelativePath(source, "source", rootState);
      if (organizeAction === "mkdir") {
        const { existing } = await destinationInfo(target);
        const entries: LocalOrganizeEntry[] = [{ action: "mkdir", kind: "directory", before: null, after: target.relative }];
        const collisions = existing ? [target.relative] : [];
        if (dryRun) return resultOf(organizeAction, entries, collisions, true, false);
        if (collisions.length) throw alreadyExists(target.relative);
        await assertRootUnchanged(rootState);
        await assertDestinationAbsent(target);
        await createDirectoryExclusive(target, 0o755);
        return resultOf(organizeAction, entries, [], false, true);
      }
      const scanned = await scanSourceTree(target);
      const entries: LocalOrganizeEntry[] = scanned.map((entry) => ({
        action: "delete", kind: entry.kind, before: entry.relative, after: null,
      }));
      const requiresYes = options?.yes !== true;
      if (dryRun || requiresYes) {
        return resultOf(organizeAction, entries, [], true, false, requiresYes);
      }
      await assertRootUnchanged(rootState);
      await executeDelete(scanned);
      return resultOf(organizeAction, entries, [], false, true);
    }

    if (destination === undefined) {
      throw invalid(`${organizeAction} には destination を指定してください。`);
    }
    const sourceTarget = parseRelativePath(source, "source", rootState);
    const destinationTarget = parseRelativePath(destination, "destination", rootState);
    if (sourceTarget.relative === destinationTarget.relative) {
      throw invalid(`移動元と移動先が同じです: ${sourceTarget.relative}`, "別の名前または場所を指定してください。");
    }
    if (destinationTarget.relative.startsWith(`${sourceTarget.relative}/`)) {
      throw invalid(
        `自分自身の内側へは移動またはコピーできません: ${sourceTarget.relative} → ${destinationTarget.relative}`,
        "別の場所を指定してください。",
      );
    }
    const scanned = await scanSourceTree(sourceTarget);
    const sourceKind = scanned[0]!.kind;
    if (sourceKind === "file" && !/\.sigma$/iu.test(destinationTarget.relative)) {
      throw invalid(`.sigma ファイルの移動先またはコピー先は .sigma で終わる名前にしてください: ${destinationTarget.relative}`);
    }
    const { existing } = await destinationInfo(destinationTarget);
    const entries = mapDestinationEntries(organizeAction, scanned, sourceTarget.relative, destinationTarget.relative);
    const collisions = existing ? [destinationTarget.relative] : [];
    if (dryRun) return resultOf(organizeAction, entries, collisions, true, false);
    if (collisions.length) throw alreadyExists(destinationTarget.relative);
    await assertRootUnchanged(rootState);
    if (organizeAction === "copy") {
      await executeCopy(scanned, sourceTarget.relative, destinationTarget);
    } else if (sourceKind === "file") {
      await executeMoveFile(scanned[0]!, destinationTarget);
    } else {
      await executeMoveDirectory(scanned, sourceTarget.relative, destinationTarget);
    }
    return resultOf(organizeAction, entries, [], false, true);
  } catch (error) {
    if (error instanceof AgentCliError) throw error;
    throw fsFailure(error, "フォルダの整理に失敗しました", source);
  }
}
