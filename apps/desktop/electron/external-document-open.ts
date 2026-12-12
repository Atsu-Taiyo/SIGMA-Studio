import fs from "node:fs/promises";
import path from "node:path";
import { SHARE_LINK_SCHEME } from "@/features/collaboration/model/share-link";
import type { LinkedMaterial } from "@/lib/material-link-document";
import type { DesktopExternalDocument } from "../src/types/desktop";
import type { ReceivedMaterial } from "./material-link";

/** Generic JSON is deliberately excluded from OS/command-line activation. */
export function isSigmaDocumentPath(filePath: string): boolean {
  return /\.(?:sigma|sigma\.json|sigmadoc\.json)$/i.test(filePath);
}

/** This app's own links: shared items (`sigma-studio://share/…`) and public materials (`sigma-studio://open?url=…`). */
export function isAppLinkArgument(argument: string): boolean {
  return argument.toLowerCase().startsWith(`${SHARE_LINK_SCHEME}:`);
}

/**
 * An argument that is clearly a URI rather than a file: this app's own links (`sigma-studio:` in any form) and
 * `scheme://…` (`https://`, `file://` …). A public material link ends in `.sigma` too, and must never be read as a
 * file relative to the working directory. Anything else stays a path: macOS and Linux allow `:` in a file name
 * (`Unit: review.sigma`), and a Windows drive (`C:`) is a single letter.
 */
const URI_ARGUMENT = /^[a-z][a-z0-9+.-]+:\/\//i;
const isUriArgument = (argument: string) => isAppLinkArgument(argument) || URI_ARGUMENT.test(argument);

export function documentPathsFromArgv(
  argv: readonly string[],
  workingDirectory: string,
  defaultApp: boolean,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const paths = platform === "win32" ? path.win32 : path.posix;
  return [...new Set(argv.slice(defaultApp ? 2 : 1)
    .filter((argument) => !argument.startsWith("-") && !isUriArgument(argument) && isSigmaDocumentPath(argument))
    .map((argument) => paths.resolve(workingDirectory, argument)))];
}

/** What a launch asks for: links go to the link queues, documents to the file queue. Never both. */
export interface LaunchRequests {
  documentPaths: string[];
  appLinks: string[];
}

/**
 * Windows and Linux deliver links and files in argv (macOS uses open-url and open-file). Links are taken
 * out before anything is resolved as a path.
 */
export function launchRequestsFromArgv(
  argv: readonly string[],
  workingDirectory: string,
  defaultApp: boolean,
  platform: NodeJS.Platform = process.platform,
): LaunchRequests {
  return {
    documentPaths: documentPathsFromArgv(argv, workingDirectory, defaultApp, platform),
    appLinks: argv.filter(isAppLinkArgument),
  };
}

/**
 * What a second launch forwarded to this one (`second-instance`). Its own split arrives as additional data;
 * argv is the fallback (an older secondary, or data Chromium dropped), split the same way.
 */
export function forwardedLaunchRequests(
  argv: readonly string[],
  workingDirectory: string,
  additionalData: unknown,
  defaultApp: boolean,
  platform: NodeJS.Platform = process.platform,
): LaunchRequests {
  const data = typeof additionalData === "object" && additionalData !== null ? additionalData as Partial<Record<keyof LaunchRequests, unknown>> : {};
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : null;
  const fromArgv = launchRequestsFromArgv(argv, workingDirectory, defaultApp, platform);
  const documentPaths = strings(data.documentPaths);
  const appLinks = strings(data.appLinks);
  return {
    documentPaths: documentPaths === null ? fromArgv.documentPaths : documentPaths.filter((value) => !isUriArgument(value)),
    appLinks: appLinks === null ? fromArgv.appLinks : appLinks.filter(isAppLinkArgument),
  };
}

type PendingDocument =
  | { id: number; filePath: string; received?: never }
  /** A material link main received. Its material stays here; the renderer asks main to create it (`createReceived`). */
  | { id: number; filePath: string; received: ReceivedMaterial; created?: Promise<unknown> };

/** Paths stay in main until the ready editor has finished handling each request. */
export class ExternalDocumentOpenQueue {
  private pending: PendingDocument[] = [];
  private nextId = 1;

  constructor(private readonly notify: () => void) {}

  enqueue(filePaths: readonly string[]): void {
    for (const filePath of filePaths) {
      if (!path.isAbsolute(filePath) || !isSigmaDocumentPath(filePath)) continue;
      if (this.pending.some((entry) => !entry.received && entry.filePath === filePath)) continue;
      this.pending.push({ id: this.nextId++, filePath });
    }
    if (this.pending.length) this.notify();
  }

  /** A material that is not a local file. Each one becomes its own new local document. */
  enqueueReceived(material: ReceivedMaterial): void {
    this.pending.push({ id: this.nextId++, filePath: material.filePath, received: material });
    this.notify();
  }

  /**
   * Creates the received material once, with `create` (main decides where: `createLinkedMaterialFile`). The renderer
   * asks for it only after saving the open document, so a save that fails creates nothing. Asking again returns the
   * same result instead of a second copy; a failed attempt may be retried.
   */
  createReceived<T>(id: number, create: (material: LinkedMaterial) => Promise<T>): Promise<T> {
    const entry = this.pending.find((item) => item.id === id);
    const material = entry?.received?.material;
    if (!entry?.received || !material) return Promise.reject(new Error("MATERIAL_UNAVAILABLE"));
    if (!entry.created) {
      const created = create(material);
      entry.created = created;
      created.catch(() => { if (entry.created === created) entry.created = undefined; });
    }
    return entry.created as Promise<T>;
  }

  async readNext(readSource?: (file: string) => Promise<Buffer>): Promise<DesktopExternalDocument | null> {
    const entry = this.pending[0];
    if (!entry) return null;
    if (entry.received) {
      // The material itself stays in main: the renderer only learns that it is ready, or why it is not.
      const { filePath, source } = entry.received;
      return entry.received.error !== undefined
        ? { id: entry.id, filePath, source, error: entry.received.error }
        : { id: entry.id, filePath, source, ready: true };
    }
    try {
      // Avoid reading directories, pipes or devices delivered by a file activation.
      if (!(await fs.stat(entry.filePath)).isFile()) throw new Error("Not a regular file");
      const data = readSource ? (await readSource(entry.filePath)).toString("utf8") : await fs.readFile(entry.filePath, "utf8");
      return { ...entry, data };
    } catch (error) {
      return { ...entry, error: error instanceof Error ? error.message : String(error) };
    }
  }

  acknowledge(id: number): void {
    if (this.pending[0]?.id === id) this.pending.shift();
  }
}
