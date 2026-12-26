/** Explicit acknowledgement of the SigmaDoc projection installed in a source DOM. */
interface ContentRevision {
  expected?: string;
  applied?: string;
}

const revisions = new WeakMap<HTMLElement, ContentRevision>();
export const TEXT_FLOW_MEASUREMENT_READY = "sigma-text-flow-measurement-ready";

export function expectTextFlowContent(root: HTMLElement, key: string): void {
  const revision = revisions.get(root) ?? {};
  revision.expected = key;
  revisions.set(root, revision);
}

export function acknowledgeTextFlowContent(root: HTMLElement, key: string, options?: { alreadyMeasured: boolean }): void {
  const revision = revisions.get(root) ?? {};
  if (revision.applied === key) return;
  // Exchanging a static paragraph for the same text on scroll does not change the page.
  // ResizeObserver still catches a size change. Later edits always announce their revision.
  const unchanged = options?.alreadyMeasured && revision.applied === undefined
    && (revision.expected === undefined || revision.expected === key);
  revision.applied = key;
  revisions.set(root, revision);
  if (!unchanged) root.dispatchEvent(new Event(TEXT_FLOW_MEASUREMENT_READY, { bubbles: true }));
}

/** The projection last installed in this source DOM (by input or by a document sync), if any. */
export function readAcknowledgedTextFlowContent(root: HTMLElement): string | undefined {
  return revisions.get(root)?.applied;
}

/** No retry count can turn an old editing document into a current measurement. */
export function isTextFlowMeasurementReady(flow: HTMLElement): boolean {
  return Array.from(flow.querySelectorAll<HTMLElement>(".ProseMirror")).every((root) => {
    const revision = revisions.get(root);
    return !revision || (revision.expected !== undefined && revision.expected === revision.applied);
  });
}
