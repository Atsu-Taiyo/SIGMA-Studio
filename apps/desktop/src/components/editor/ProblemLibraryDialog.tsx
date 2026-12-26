"use client";

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CircleAlert, CircleCheck, CircleHelp, ExternalLink, FilePlus, Minus, SearchX, Tag } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Icon } from "@/components/ui/Icon";
import { Grid, Inline, Inset, Stack } from "@/components/ui/layout";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { Shimmer } from "@/components/ui/Shimmer";
import { Switch } from "@/components/ui/settings";
import { ModalBody, ModalFrame, ModalHeader } from "@/components/ui/Modal";
import { Segmented } from "@/components/ui/Segmented";
import { MathEnvironmentProvider } from "@/features/rendering/adapters/react";
import type { SigmaDocument } from "@/features/document";
import { PrintBlock } from "@/components/print/print-static-blocks";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import { useT } from "@/lib/i18n/react";
import { PROBLEM_LIBRARY_CATEGORIES, ProblemLibraryImportError, prepareLibraryProblemImport, problemSourceUrl, problemToSigmaDocument, readLibraryProblems, type LibraryProblem, type ProblemLibraryQuery } from "@/lib/problem-library";
import { withoutSolutions, type LibraryAccess, type LibraryProblemSummary, type LibrarySearchRequest } from "@/lib/problem-library-provider";
import type { ProblemInsertPosition } from "@/lib/problem-library-insert";
import { parseSigmaDocument } from "@/lib/sigma-doc-schema";
import { ProblemImportTargetDialog, type ProblemImportDestination, type ProblemImportTarget } from "./ProblemImportTargetDialog";
import { FacetChips, FacetPanel, MAX_SELECTED_FACETS, useFacetTree } from "./ProblemLibraryFacets";
import styles from "./ProblemLibraryDialog.module.css";

/** Why adding to the open material stopped. `figures`: the problem's figures could not be tied to its text. */
export type ProblemInsertResult = "inserted" | "failed" | "figures";

interface Props {
  /** Opens the problem as a new material. */
  onImport(file: File): Promise<boolean>;
  /**
   * The open material, when problems can be added to it. Without it (no body to add to, read-only,
   * an older host) every import opens a new material, as before.
   */
  destination?: ProblemImportDestination;
  /** Adds the problem to the open material. The document is the full problem; the solution is dropped here when not wanted. */
  onInsert?(document: SigmaDocument, position: ProblemInsertPosition, options: { includeSolution: boolean }): Promise<ProblemInsertResult>;
  onClose(): void;
}

interface PendingImport {
  key: string;
  title: string;
  includeSolution: boolean;
  /** The problem in full, solutions included when it has them and they are wanted. */
  prepare(): Promise<SigmaDocument>;
}

type RequestMode = "recommended" | "results";
/**
 * Where problems come from. 受験数学研究所 is open to everyone; the library is shown only when the
 * server says the signed-in user may use it, under the name the server gives. Do not confuse either
 * with `LibraryProblem.source_name` / `source_label`, which is a problem's own origin (an exam, a book).
 */
type Source = "all" | "jukenmath" | "library";

const RECOMMENDED_LIMIT = 6;
const RESULTS_LIMIT = 20;
/** A multiple of every column count (3, 2, 1), so a full page never leaves a ragged last row. */
const LIBRARY_PAGE = 24;
const RECOMMENDED_QUERY: ProblemLibraryQuery = { sort: "likes", limit: RECOMMENDED_LIMIT };

const PROBLEM_SOURCE = { id: "jukenmath", originalUrl: problemSourceUrl } as const;

interface JukenRequest { query: ProblemLibraryQuery; mode: RequestMode }
interface JukenState { for: JukenRequest; problems: LibraryProblem[]; error: string | null }
type LibraryRequest = LibrarySearchRequest & { facets: string[]; limit: number };
interface LibraryState { for: LibraryRequest; results: LibraryProblemSummary[]; hasMore: boolean; progressive: boolean; error: string | null }
type LibraryCounts = { status: "loading" } | { status: "failed" } | { status: "ready"; total: number; facetCounts: Record<string, number> };
type Item = { kind: "jukenmath"; problem: LibraryProblem } | { kind: "library"; problem: LibraryProblemSummary };

/** What is searched for, whatever the page size: the same condition has the same first results and the same counts. */
const libraryCondition = ({ q, facets }: LibraryRequest) => JSON.stringify([q ?? "", [...facets].sort()]);

export function ProblemLibraryDialog({ onImport, destination, onInsert, onClose }: Props) {
  const t = useT("editor");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [facets, setFacets] = useState<string[]>([]);
  const [source, setSource] = useState<Source>("all");
  const [access, setAccess] = useState<LibraryAccess | null>(null);
  const [includeSolution, setIncludeSolution] = useState(true);
  const [jukenRequest, setJukenRequest] = useState<JukenRequest>({ query: RECOMMENDED_QUERY, mode: "recommended" });
  const [juken, setJuken] = useState<JukenState | null>(null);
  const [libraryRequest, setLibraryRequest] = useState<LibraryRequest>({ facets: [], limit: RECOMMENDED_LIMIT });
  const [library, setLibrary] = useState<LibraryState | null>(null);
  /** Per condition, kept for the dialog's lifetime: aggregation is the slowest call and does not depend on the page size. */
  const [libraryCounts, setLibraryCounts] = useState<Record<string, LibraryCounts>>({});
  const countsRequested = useRef(new Set<string>());
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<PendingImport | null>(null);
  const canInsert = destination !== undefined && onInsert !== undefined;
  const importingRef = useRef(false);
  /** The library request on screen; null while no library results are shown or the dialog is closed. */
  const libraryRequestRef = useRef<LibraryRequest | null>(null);
  const libraryRef = useRef(library);
  useEffect(() => { libraryRef.current = library; }, [library]);

  // Members only: without a confirmed, named library nothing about it appears.
  const libraryLabel = access?.available ? access.label : undefined;
  const active: Source = libraryLabel ? source : "jukenmath";
  const showJuken = active !== "library";
  const showLibrary = active !== "jukenmath";
  useEffect(() => {
    libraryRequestRef.current = showLibrary ? libraryRequest : null;
    return () => { libraryRequestRef.current = null; };
  }, [libraryRequest, showLibrary]);
  // Read ahead as soon as the library is known to be available, so its tab opens with the classifications in place.
  const facetTree = useFacetTree(libraryLabel !== undefined);

  useEffect(() => {
    let live = true;
    const bridge = getDesktopBridge()?.problems?.library;
    void (bridge ? bridge.access() : Promise.resolve<LibraryAccess>({ available: false }))
      .catch((): LibraryAccess => ({ available: false }))
      .then(result => { if (live) setAccess(result); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!showJuken) return;
    let live = true;
    const request = jukenRequest;
    const search = async () => {
      const bridge = getDesktopBridge()?.problems;
      if (!bridge) return { ok: false as const, error: t("problemLibrary.unavailable") };
      return bridge.search(request.query);
    };
    void search().then(result => {
      if (!live) return;
      if (!result.ok) { setJuken({ for: request, problems: [], error: result.error }); return; }
      try { setJuken({ for: request, problems: readLibraryProblems(result.search), error: null }); }
      catch { setJuken({ for: request, problems: [], error: t("problemLibrary.loadFailed") }); }
    }).catch(() => {
      if (live) setJuken({ for: request, problems: [], error: t("problemLibrary.loadFailed") });
    });
    return () => { live = false; };
  }, [jukenRequest, showJuken, t]);

  const loadCounts = useCallback((request: LibraryRequest) => {
    const condition = libraryCondition(request);
    const bridge = getDesktopBridge()?.problems?.library;
    if (!bridge?.counts || countsRequested.current.has(condition)) return;
    countsRequested.current.add(condition);
    setLibraryCounts(current => ({ ...current, [condition]: { status: "loading" } }));
    void bridge.counts({ q: request.q, facets: request.facets })
      .catch(() => ({ ok: false as const }))
      .then(result => {
        if (!result.ok) countsRequested.current.delete(condition);
        setLibraryCounts(current => ({ ...current, [condition]: result.ok ? { status: "ready", ...result.counts } : { status: "failed" } }));
      });
  }, []);

  useEffect(() => {
    // Nothing to ask when the results on hand already answer this request (see selectSource).
    if (!showLibrary || libraryRef.current?.for === libraryRequest) return;
    let live = true;
    const request = libraryRequest;
    const bridge = getDesktopBridge()?.problems?.library;
    const answer = (state: Omit<LibraryState, "for">) => {
      if (live) {
        setMore("idle");
        setLibrary({ for: request, ...state });
        return true;
      }
      // Only the page size changed while this was loading: show these until the larger page arrives.
      const condition = libraryCondition(request);
      const wanted = libraryRequestRef.current;
      if (state.error !== null || !wanted || libraryCondition(wanted) !== condition) return false;
      setLibrary(current => current && !current.error && libraryCondition(current.for) === condition ? current : { for: request, ...state });
      return true;
    };
    const search = async () => {
      if (bridge?.searchPage && bridge.counts) {
        const result = await bridge.searchPage({ ...request, offset: 0 });
        if (!result.ok) { answer({ results: [], hasMore: false, progressive: true, error: result.error }); return; }
        // Start aggregation after the page arrives, so it cannot compete with the first results.
        if (answer({ results: result.page.results, hasMore: result.page.hasMore, progressive: true, error: null })) loadCounts(request);
        return;
      }
      const result = bridge ? await bridge.search({ ...request, offset: 0 })
        : { ok: false as const, error: t("problemLibrary.unavailable") };
      if (!result.ok) { answer({ results: [], hasMore: false, progressive: false, error: result.error }); return; }
      const { results, total, facetCounts } = result.search;
      if (answer({ results, hasMore: total > results.length, progressive: false, error: null })) {
        setLibraryCounts(current => ({ ...current, [libraryCondition(request)]: { status: "ready", total, facetCounts } }));
      }
    };
    void search().catch(() => { answer({ results: [], hasMore: false, progressive: false, error: t("problemLibrary.loadFailed") }); });
    return () => { live = false; };
  }, [libraryRequest, loadCounts, showLibrary, t]);

  const jukenLoading = showJuken && juken?.for !== jukenRequest;
  const libraryLoading = showLibrary && library?.for !== libraryRequest;
  const jukenReady = showJuken && !jukenLoading ? juken : null;
  // Results of the same condition stay on screen while only their number changes; another condition starts from placeholders.
  const condition = libraryCondition(libraryRequest);
  const libraryReady = showLibrary && library && libraryCondition(library.for) === condition && !(libraryLoading && library.error) ? library : null;
  const counts = libraryCounts[condition];
  const libraryTotal = counts?.status === "ready" ? counts.total : null;

  /**
   * Builds both providers' requests from the toolbar. The tag filter belongs to 受験数学研究所 and the
   * classification filters to the library, so each applies only when its own source is selected.
   */
  const run = (next: { keyword?: string; category?: string; facets?: string[]; source?: Source } = {}) => {
    const keyword = (next.keyword ?? query).trim() || undefined;
    const selectedSource = next.source ?? source;
    const jukenOnly = selectedSource === "jukenmath" || !libraryLabel;
    const tag = jukenOnly ? (next.category ?? category) || undefined : undefined;
    const classifications = selectedSource === "library" ? next.facets ?? facets : [];
    setImportError(null);
    const jukenNext: JukenRequest = !keyword && !tag ? { query: RECOMMENDED_QUERY, mode: "recommended" } : { query: { q: keyword, category: tag, sort: "likes", limit: RESULTS_LIMIT }, mode: "results" };
    // Changing only the source keeps an identical request, and with it the problems already on screen.
    setJukenRequest(current => next.source && JSON.stringify(current) === JSON.stringify(jukenNext) ? current : jukenNext);
    const request: LibraryRequest = {
      ...(keyword ? { q: keyword } : {}),
      facets: classifications,
      limit: selectedSource === "library" ? LIBRARY_PAGE : keyword ? RESULTS_LIMIT : RECOMMENDED_LIMIT,
    };
    setLibraryRequest(request);
    // Changing only the source asks again just for what is missing. Any other call is an explicit search and always asks.
    if (next.source && library && !library.error && libraryCondition(library.for) === libraryCondition(request)
      && (!library.hasMore || library.results.length >= request.limit)) {
      setLibrary({ ...library, for: request });
      setMore("idle");
    }
  };
  const showRecommended = () => {
    setQuery("");
    setCategory("");
    run({ keyword: "", category: "" });
  };
  const retryJuken = () => setJukenRequest(current => ({ ...current }));
  const retryLibrary = () => setLibraryRequest(current => ({ ...current }));
  const selectSource = (next: Source) => {
    if (next === source) return;
    setSource(next);
    // Does nothing unless reading the classifications ahead failed.
    if (next === "library") facetTree.load(null);
    run({ source: next });
  };
  const toggleFacet = (key: string) => {
    const next = facets.includes(key) ? facets.filter(item => item !== key) : [...facets, key].slice(0, MAX_SELECTED_FACETS);
    setFacets(next);
    run({ facets: next });
  };
  const clearFacets = () => {
    setFacets([]);
    run({ facets: [] });
  };
  const loadMore = async () => {
    const current = library;
    const bridge = getDesktopBridge()?.problems?.library;
    if (!current || !bridge || libraryLoading || more === "loading") return;
    setMore("loading");
    try {
      const result = current.progressive && bridge.searchPage
        ? await bridge.searchPage({ ...current.for, offset: current.results.length })
        : await bridge.search({ ...current.for, offset: current.results.length });
      // A newer search replaced the list while this page was loading; its rows belong to nothing on screen.
      if (libraryRequestRef.current !== current.for) return;
      if (!result.ok) { setMore("failed"); return; }
      setLibrary(state => {
        if (!state || state.for !== current.for) return state;
        const known = new Set(state.results.map(problem => problem.id));
        const page = "page" in result ? result.page : result.search;
        const hasMore = "hasMore" in page ? page.hasMore : "total" in page && page.total > current.results.length + page.results.length;
        return { ...state, hasMore, results: [...state.results, ...page.results.filter(problem => !known.has(problem.id))] };
      });
      setMore("idle");
    } catch {
      if (libraryRequestRef.current === current.for) setMore("failed");
    }
  };

  const dismiss = () => { if (!importingRef.current) onClose(); };
  const runImport = async ({ key, title, includeSolution: withSolution, prepare }: PendingImport, target: ProblemImportTarget) => {
    if (importingRef.current) return;
    importingRef.current = true;
    setImporting(key);
    setImportError(null);
    try {
      const document = await prepare();
      if (target.kind === "current" && onInsert) {
        const result = await onInsert(document, target.position, { includeSolution: withSolution });
        if (result === "inserted") onClose();
        else setImportError(t(result === "figures" ? "problemLibrary.figuresFailed" : "problemLibrary.insertFailed"));
        return;
      }
      const file = new File([JSON.stringify(withSolution ? document : withoutSolutions(document))], `${title}.sigma`, { type: "application/json" });
      if (await onImport(file)) onClose();
      else setImportError(t("problemLibrary.importFailed"));
    } catch (caught) {
      // Only the helpers' own errors carry a translated, safe message; anything else stays generic.
      setImportError(caught instanceof ProblemLibraryImportError ? caught.message : t("problemLibrary.importFailed"));
    } finally {
      importingRef.current = false;
      setImporting(null);
    }
  };
  /** With a material to add to, the user first says where the problem goes; otherwise it opens as a new material. */
  const importDocument = (key: string, title: string, prepare: () => Promise<SigmaDocument>) => {
    if (importingRef.current) return;
    const pending: PendingImport = { key, title, includeSolution, prepare };
    if (canInsert) {
      setImportError(null);
      setChoosing(pending);
    } else {
      void runImport(pending, { kind: "new" });
    }
  };
  const importJuken = (problem: LibraryProblem) => importDocument(`jukenmath:${problem.id}`, problem.title,
    // Fetches and verifies the solution when the problem has one and it is wanted; it throws instead of importing the body alone.
    () => prepareLibraryProblemImport(problem, getDesktopBridge()?.problems, { includeSolution }));
  const importLibrary = (problem: LibraryProblemSummary) => importDocument(`library:${problem.id}`, problem.title, async () => {
    const bridge = getDesktopBridge()?.problems?.library;
    if (!bridge) throw new ProblemLibraryImportError(t("problemLibrary.restartRequired"));
    let result: Awaited<ReturnType<typeof bridge.get>>;
    try { result = await bridge.get({ id: problem.id }); }
    catch { throw new ProblemLibraryImportError(t("problemLibrary.importFailed")); }
    // The main process words its failures for the screen and never includes response bodies.
    if (!result.ok) throw new ProblemLibraryImportError(result.error);
    return parseSigmaDocument(result.document);
  });

  const items = useMemo<Item[]>(() => {
    const jukenItems: Item[] = (jukenReady?.problems ?? []).map(problem => ({ kind: "jukenmath", problem }));
    // The library's own tab may have loaded more than the mixed list shows.
    const libraryItems: Item[] = (libraryReady?.results ?? []).slice(0, active === "all" ? libraryRequest.limit : undefined).map(problem => ({ kind: "library", problem }));
    // Alternate the two providers so neither is pushed below the fold by the other.
    const mixed: Item[] = [];
    for (let index = 0; index < Math.max(jukenItems.length, libraryItems.length); index++) {
      if (jukenItems[index]) mixed.push(jukenItems[index]);
      if (libraryItems[index]) mixed.push(libraryItems[index]);
    }
    return mixed;
  }, [active, jukenReady, libraryReady, libraryRequest.limit]);

  const sourceName = (kind: "jukenmath" | "library") => kind === "library" ? libraryLabel ?? "" : t(`problemLibrary.sources.${PROBLEM_SOURCE.id}`);
  const failures = [
    ...(jukenReady?.error ? [{ kind: "jukenmath" as const, message: jukenReady.error, retry: retryJuken }] : []),
    ...(libraryReady?.error ? [{ kind: "library" as const, message: libraryReady.error, retry: retryLibrary }] : []),
  ];
  const providers = (showJuken ? 1 : 0) + (showLibrary ? 1 : 0);
  const allFailed = failures.length === providers;
  const pending = jukenLoading || libraryLoading;
  const nothingYet = items.length === 0 && pending;
  const mode: RequestMode = active === "library"
    ? (libraryRequest.q || libraryRequest.facets.length > 0 ? "results" : "recommended")
    : jukenRequest.mode;
  const busy = importing !== null;
  const heading = active === "library" ? libraryLabel! : t(`problemLibrary.${mode}`);
  // The library alone reads problems in full, so it uses two wider columns of smaller text.
  const columns = active === "library" ? 2 : 3;
  const count = active === "library" ? libraryReady && !libraryReady.error ? libraryTotal : null
    : active === "jukenmath" && mode === "results" && jukenReady && !jukenReady.error ? jukenReady.problems.length : null;

  return (
    <>
    <ModalFrame open onDismiss={dismiss} size="xl" ariaLabel={t("problemLibrary.title")}>
      <ModalHeader title={t("problemLibrary.title")} onClose={dismiss} />
      <ModalBody className={styles.body} padding="none" scroll="hidden">
        <form className={styles.toolbar} role="search" onSubmit={event => {
          event.preventDefault();
          run();
        }}>
          <Inline gap="sm" wrap>
            {libraryLabel && <SourceSwitch value={source} libraryLabel={libraryLabel} disabled={busy} onChange={selectSource} />}
            <SearchField className={styles.search} data-modal-initial-focus value={query} onChange={setQuery} maxLength={active === "jukenmath" ? 500 : 200}
              placeholder={t("problemLibrary.placeholder")} aria-label={t("problemLibrary.keyword")} clearLabel={t("problemLibrary.clear")} enterKeyHint="search" disabled={busy} />
            {active === "jukenmath" && (
              // The shared Select keeps the keyboard and ARIA behaviour; the icon is a sibling because the trigger only renders its label.
              <div className={styles.tagFilter} data-active={category !== "" || undefined}>
                <Tag className={styles.tagIcon} size={14} aria-hidden="true" />
                <Select className={styles.tagTrigger} aria-label={t("problemLibrary.category")} value={category} disabled={busy}
                  onChange={value => { setCategory(value); run({ category: value }); }}
                  options={[
                    { value: "", label: t("problemLibrary.all"), content: <span className={styles.tagOptionAll}>{t("problemLibrary.all")}</span> },
                    ...PROBLEM_LIBRARY_CATEGORIES.map(({ value, key }) => {
                      const label = t(`problemLibrary.categories.${key}`);
                      return { value, label, content: <span className={styles.tagOption}><Tag size={14} aria-hidden="true" />{label}</span> };
                    }),
                  ]} />
              </div>
            )}
            <label className={styles.solutionToggle}>
              <Switch checked={includeSolution} label={t("problemLibrary.includeSolution")} disabled={busy} onCheckedChange={setIncludeSolution} />
              <span aria-hidden="true">{t("problemLibrary.includeSolution")}</span>
            </label>
          </Inline>
        </form>
        <div className={styles.main}>
          {active === "library" && <FacetPanel tree={facetTree} selected={facets} counts={counts?.status === "ready" ? counts.facetCounts : null} disabled={busy} onToggle={toggleFacet} />}
          <Inset className={styles.results} space="xl">
            <Stack gap="lg">
              <Inline className={styles.heading} gap="md" justify="between">
                <Inline gap="sm" align="baseline">
                  <h3>{heading}</h3>
                  {active === "library" && libraryReady && !libraryReady.error && libraryTotal === null && counts?.status !== "failed" &&
                    <span className={styles.count} role="status">{t("problemLibrary.counting")}</span>}
                  {count !== null && !pending && <span className={styles.count}>{t("problemLibrary.resultCount", { total: count })}</span>}
                </Inline>
                {active !== "library" && mode === "results" && <Button tone="ghost" size="sm" disabled={pending || busy} onClick={showRecommended}>{t("problemLibrary.recommend")}</Button>}
              </Inline>
              {active === "library" && <FacetChips selected={facets} disabled={busy} onRemove={toggleFacet} onClear={clearFacets} />}
              {importError && <Inset className={styles.notice} space="md" role="alert">
                <Inline gap="sm" align="start"><CircleAlert size={16} aria-hidden="true" /><span>{importError}</span></Inline>
              </Inset>}
              {/* With two providers, one that fails is reported here and the other's problems stay visible. */}
              {!allFailed && failures.map(failure => <Inset key={failure.kind} className={styles.notice} space="md" role="alert">
                <Inline gap="sm" align="center" justify="between">
                  <Inline gap="sm" align="start"><CircleAlert size={16} aria-hidden="true" />
                    <span>{t("problemLibrary.sourceFailed", { source: sourceName(failure.kind) })} {failure.message}</span></Inline>
                  <Button size="sm" tone="ghost" disabled={pending} onClick={failure.retry}><Icon name="retry" size={14} />{t("problemLibrary.retry")}</Button>
                </Inline>
              </Inset>)}
              {libraryReady && !libraryReady.error && counts?.status === "failed" && <Inline gap="sm" justify="between" role="status">
                <span className={styles.count}>{t("problemLibrary.countsFailed")}</span>
                <Button size="sm" tone="ghost" disabled={busy} onClick={() => loadCounts(libraryRequest)}>{t("problemLibrary.retry")}</Button>
              </Inline>}
              {pending && <span className="visually-hidden" role="status">{t("problemLibrary.loading")}</span>}
              {nothingYet ? (
                <Grid className={styles.grid} columns={columns} gap="md" responsive={false} aria-hidden="true">
                  {Array.from({ length: RECOMMENDED_LIMIT }, (_, index) => <ProblemCardSkeleton key={index} />)}
                </Grid>
              ) : !pending && allFailed ? (
                <EmptyState
                  className={styles.state}
                  icon={CircleAlert}
                  message={<span role="alert">{failures.map(failure => failure.message).filter((message, index, list) => list.indexOf(message) === index).join(" ")}</span>}
                  action={<Button onClick={() => failures.forEach(failure => failure.retry())}><Icon name="retry" size={14} />{t("problemLibrary.retry")}</Button>}
                />
              ) : items.length === 0 && !pending ? (
                <EmptyState
                  className={styles.state}
                  icon={SearchX}
                  message={<span role="status">{t("problemLibrary.empty")}</span>}
                  action={active === "library"
                    ? facets.length > 0 && <Button disabled={busy} onClick={clearFacets}>{t("problemLibrary.clearFilters")}</Button>
                    : <Button disabled={busy} onClick={showRecommended}>{t("problemLibrary.recommend")}</Button>}
                />
              ) : (
                <MathEnvironmentProvider>
                  <Grid className={styles.grid} columns={columns} gap="md" responsive={false}>
                    {items.map(item => item.kind === "jukenmath"
                      ? <ProblemCard key={`jukenmath:${item.problem.id}`} problem={item.problem} badge={libraryLabel ? sourceName("jukenmath") : undefined}
                        includeSolution={includeSolution} choosesTarget={canInsert} busy={busy} importing={importing === `jukenmath:${item.problem.id}`} onImport={() => importJuken(item.problem)} />
                      : <LibraryProblemCard key={`library:${item.problem.id}`} problem={item.problem} badge={active === "all" ? sourceName("library") : undefined}
                        includeSolution={includeSolution} choosesTarget={canInsert} busy={busy} importing={importing === `library:${item.problem.id}`} onImport={() => importLibrary(item.problem)} />)}
                    {/* The provider still answering keeps a few placeholders at the end instead of holding back the other. */}
                    {pending && Array.from({ length: 3 }, (_, index) => <ProblemCardSkeleton key={`pending-${index}`} />)}
                  </Grid>
                </MathEnvironmentProvider>
              )}
              {active === "library" && libraryReady && !libraryLoading && !libraryReady.error && libraryReady.results.length > 0 && (
                <Stack gap="sm" align="center">
                  <span className={styles.count}>{libraryTotal !== null ? t("problemLibrary.showing", { total: libraryTotal, shown: libraryReady.results.length }) : t("problemLibrary.showingPartial", { shown: libraryReady.results.length })}</span>
                  {more === "failed" && <span className={styles.stateMessage} role="alert">{t("problemLibrary.moreFailed")}</span>}
                  {libraryReady.hasMore && libraryReady.results.length < 10_000 && (
                    <Button size="sm" disabled={more === "loading" || busy} onClick={() => void loadMore()}>
                      {t(more === "loading" ? "problemLibrary.loadingMore" : "problemLibrary.more")}
                    </Button>
                  )}
                </Stack>
              )}
              {active === "all" && libraryReady && !libraryReady.error && libraryTotal !== null && libraryTotal > libraryRequest.limit && (
                <Inline justify="center">
                  <Button size="sm" tone="ghost" disabled={busy} onClick={() => selectSource("library")}>
                    {t("problemLibrary.showAllInSource", { source: libraryLabel, total: libraryTotal })}
                  </Button>
                </Inline>
              )}
            </Stack>
          </Inset>
        </div>
      </ModalBody>
    </ModalFrame>
    {choosing && destination && (
      <ProblemImportTargetDialog problemTitle={choosing.title} destination={destination}
        onCancel={() => setChoosing(null)}
        onConfirm={target => {
          const pending = choosing;
          setChoosing(null);
          void runImport(pending, target);
        }} />
    )}
    </>
  );
}

/** すべて / 受験数学研究所 / the library. A radio group, so arrow keys move between the sources. */
function SourceSwitch({ value, libraryLabel, disabled, onChange }: { value: Source; libraryLabel: string; disabled: boolean; onChange(source: Source): void }) {
  const t = useT("editor");
  const options: Array<{ value: Source; label: string }> = [
    { value: "all", label: t("problemLibrary.allSources") },
    { value: "jukenmath", label: t(`problemLibrary.sources.${PROBLEM_SOURCE.id}`) },
    { value: "library", label: libraryLabel },
  ];
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return <Segmented className={styles.sourceSwitch} role="radiogroup" aria-label={t("problemLibrary.source")}>
    {options.map((option, index) => <button key={option.value} ref={element => { refs.current[index] = element; }} type="button" role="radio"
      aria-checked={value === option.value} tabIndex={value === option.value ? 0 : -1} disabled={disabled}
      title={option.label} onClick={() => onChange(option.value)} onKeyDown={event => move(event, index)}>
      <span>{option.label}</span>
    </button>)}
  </Segmented>;
}

function SourceBadge({ name, kind }: { name: string; kind: "jukenmath" | "library" }) {
  return <span className={styles.sourceBadge} data-source={kind} title={name}>{name}</span>;
}

/** Typeset once per problem: typing in the search field re-renders the dialog, and must not lay out every formula again. */
const PreviewBlocks = memo(function PreviewBlocks({ blocks }: { blocks: LibraryProblemSummary["preview"] }) {
  return blocks.map(block => <PrintBlock key={block.id} unit={{ type: "block", id: block.id, block }} columnGapMm={8} />);
});

/** The import button's tooltip. With a material to add to, it does not promise a new one: the next step asks where. */
function importTitle(hasSolution: boolean | null | undefined, includeSolution: boolean, choosesTarget: boolean) {
  const base = choosesTarget ? "problemLibrary.choose" : "problemLibrary.import";
  if (!includeSolution) return hasSolution === false ? `${base}Title` as const : `${base}WithoutSolutionTitle` as const;
  return hasSolution === true ? `${base}WithSolutionTitle` as const : `${base}Title` as const;
}

function ProblemCard({ problem, badge, includeSolution, choosesTarget, busy, importing, onImport }: {
  problem: LibraryProblem; badge?: string; includeSolution: boolean; choosesTarget: boolean; busy: boolean; importing: boolean; onImport(): void;
}) {
  const t = useT("editor");
  const titleId = useId();
  const preview = useMemo(() => {
    try {
      const block = problemToSigmaDocument(problem).content[0];
      return block.type === "problem" ? block.prompt : null;
    } catch { return null; }
  }, [problem]);
  // The API sends Japanese category identifiers; show the localized name when we know it.
  const knownCategory = PROBLEM_LIBRARY_CATEGORIES.find(({ value }) => value === problem.category);
  const categoryLabel = knownCategory ? t(`problemLibrary.categories.${knownCategory.key}`) : problem.category;
  const sourceName = t(`problemLibrary.sources.${PROBLEM_SOURCE.id}`);
  const originalUrl = PROBLEM_SOURCE.originalUrl(problem);
  const importLabel = t(importing ? "problemLibrary.importing" : "problemLibrary.import");
  return <article className={styles.card} data-source="jukenmath" data-importing={importing || undefined} aria-labelledby={titleId}>
    <Inset space="lg">
      <Stack gap="md">
        <Stack gap="xs">
          <Inline className={styles.meta} gap="sm" wrap>
            {badge && <SourceBadge name={badge} kind="jukenmath" />}
            {categoryLabel && <span className={styles.categoryTag}>{categoryLabel}</span>}
            <SolutionStatus hasSolution={problem.has_solution} />
          </Inline>
          <h4 id={titleId} className={styles.cardTitle}>{problem.title}</h4>
          {/* The problem's own origin (e.g. an exam), not the provider named in the footer. */}
          {problem.source_name && <p className={styles.origin}>{problem.source_name}</p>}
        </Stack>
        <div className={styles.preview}>{preview ? <PreviewBlocks blocks={preview} /> : <p className={styles.previewFailed}>{t("problemLibrary.conversionFailed")}</p>}</div>
        <Inline gap="sm" justify="between">
          <a className={styles.sourceLink} href={originalUrl} onClick={event => {
            event.preventDefault();
            void getDesktopBridge()?.shell.openExternal(originalUrl);
          }} title={t("problemLibrary.openOriginal")} aria-label={`${sourceName}：${t("problemLibrary.openOriginal")}（${problem.title}）`}>
            <span>{sourceName}</span><ExternalLink size={14} aria-hidden="true" />
          </a>
          <Button size="sm" disabled={busy || !preview} onClick={onImport} aria-label={`${importLabel}：${problem.title}`}
            title={t(importTitle(problem.has_solution, includeSolution, choosesTarget))}>
            <FilePlus size={14} aria-hidden="true" />{importLabel}
          </Button>
        </Inline>
      </Stack>
    </Inset>
  </article>;
}

/**
 * A library problem, kept plain so more fit on screen: title and origin, the whole prompt in smaller
 * type, then one muted line of solution status and tags. The badge appears only among mixed sources.
 */
function LibraryProblemCard({ problem, badge, includeSolution, choosesTarget, busy, importing, onImport }: {
  problem: LibraryProblemSummary; badge?: string; includeSolution: boolean; choosesTarget: boolean; busy: boolean; importing: boolean; onImport(): void;
}) {
  const t = useT("editor");
  const titleId = useId();
  const year = problem.exam_year && !problem.source_label?.includes(String(problem.exam_year)) ? t("problemLibrary.examYear", { year: problem.exam_year }) : null;
  const origin = [problem.source_label, year].filter(Boolean).join(" ");
  const importLabel = t(importing ? "problemLibrary.importing" : "problemLibrary.import");
  return <article className={`${styles.card} ${styles.libraryCard}`} data-source="library" data-importing={importing || undefined} aria-labelledby={titleId}>
    <Stack gap="sm">
      <Inline gap="sm" align="start" justify="between">
        <Stack className={styles.libraryHeading} gap="xs">
          {badge && <Inline className={styles.meta}><SourceBadge name={badge} kind="library" /></Inline>}
          <h4 id={titleId} className={styles.cardTitle}>{problem.title}</h4>
          {origin && <p className={styles.origin}>{origin}</p>}
        </Stack>
        <Button size="sm" tone="ghost" disabled={busy} onClick={onImport} aria-label={`${importLabel}：${problem.title}`}
          title={t(importTitle(problem.has_solution, includeSolution, choosesTarget))}>
          <FilePlus size={14} aria-hidden="true" />{importLabel}
        </Button>
      </Inline>
      {problem.preview.length > 0 && <div className={`${styles.preview} ${styles.libraryPreview}`}>
        <PreviewBlocks blocks={problem.preview} />
      </div>}
      <Inline className={styles.libraryFooter} gap="sm" wrap>
        <SolutionStatus hasSolution={problem.has_solution} />
        {problem.tags.slice(0, 3).map(tag => <span key={tag}>{tag}</span>)}
      </Inline>
    </Stack>
  </article>;
}

/**
 * Whether the problem comes with a solution. Only an explicit true/false is stated; a missing value
 * is "not checked" rather than a guess, because importing relies on it.
 */
function SolutionStatus({ hasSolution }: { hasSolution: boolean | null | undefined }) {
  const t = useT("editor");
  const state = hasSolution === true ? "available" : hasSolution === false ? "none" : "unknown";
  const Icon = state === "available" ? CircleCheck : state === "none" ? Minus : CircleHelp;
  return <span className={styles.solution} data-solution={state}>
    <Icon size={14} aria-hidden="true" />{t(`problemLibrary.solutionState.${state}`)}
  </span>;
}

/** Same skeleton as ProblemCard (meta, title, preview, footer), so the load does not change the card's structure. */
function ProblemCardSkeleton() {
  return <div className={`${styles.card} ${styles.skeleton}`}>
    <Inset space="lg">
      <Stack gap="md">
        <Stack gap="xs">
          <Inline className={styles.meta}><Shimmer variant="surface" className={styles.skeletonTag} /></Inline>
          <Shimmer variant="surface" className={styles.skeletonTitle} />
        </Stack>
        <Stack gap="md">
          {[100, 94, 88, 96, 52].map(width => <Shimmer key={width} variant="surface" className={styles.skeletonLine} style={{ width: `${width}%` }} />)}
        </Stack>
        <Inline gap="sm" justify="between">
          <Shimmer variant="surface" className={styles.skeletonLink} />
          <Shimmer variant="surface" className={styles.skeletonButton} />
        </Inline>
      </Stack>
    </Inset>
  </div>;
}
