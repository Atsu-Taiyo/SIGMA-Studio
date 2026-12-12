// Only expose the descriptor-owned advisory locking API used by the store and portable documents.
declare module "fs-native-extensions" {
  export function tryLock(fd: number, offset?: number, length?: number, options?: { shared?: boolean }): boolean;
  export function unlock(fd: number): void;
}
