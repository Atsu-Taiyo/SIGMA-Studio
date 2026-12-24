import { createCurrentLocaleTranslator } from "@/lib/i18n";

const te = createCurrentLocaleTranslator("error");

/**
 * What to tell the user when a material could not be saved: why, and what to do next (MISS R30).
 * What the system said (`EACCES: permission denied, open '…'`) belongs in the log only.
 */
export function saveFailureMessage(error: unknown): string {
  switch ((error as NodeJS.ErrnoException | null | undefined)?.code) {
    case "ENOSPC":
      return te("electron.storage.saveDiskFull");
    case "EACCES":
    case "EPERM":
    case "EROFS":
    case "EBUSY":
      return te("electron.storage.saveRefused");
    default:
      return te("electron.storage.saveFailed");
  }
}
