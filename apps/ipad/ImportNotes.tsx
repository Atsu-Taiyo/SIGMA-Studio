import { useState } from "react";
import { ImportDialog } from "@/components/transfer/ImportDialog";
import { listImportKinds } from "@/components/transfer/import-kinds";
import { useT } from "@/lib/i18n/react";
import { imports } from "./imports";

/** 「取り込む」 where no note is open. Whatever comes in becomes a note of its own, in the `folder` of the library. */
export function ImportNotes({ kind, folder, close }: { kind?: string; folder?: string; close(): void }) {
  const t = useT("chrome");
  const [kinds] = useState(() => listImportKinds({ readsPdf: true, drawPdf: imports.drawPdf, notebook: imports }, t));
  return <ImportDialog kinds={kinds} wanted={{ kind }} pickFile={imports.pickFile} onImport={imports.importFresh} onClose={close}
    placeLabels={{ fresh: folder ? t("transfer.import.note.freshIn", { name: folder }) : t("transfer.import.note.fresh") }}/>;
}
