// Descriptor-owned APIs used by the store and portable documents.
declare module "fs-native-extensions" {
  export function tryLock(fd: number, offset?: number, length?: number, options?: { shared?: boolean }): boolean;
  export function unlock(fd: number): void;
  export function listAttrs(fd: number): Promise<string[]>;
  export function getAttr(fd: number, name: string): Promise<Uint8Array | null>;
  export function setAttr(fd: number, name: string, value: Uint8Array): Promise<void>;
  export function removeAttr(fd: number, name: string): Promise<void>;
}
