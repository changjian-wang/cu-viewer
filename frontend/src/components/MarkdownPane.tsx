import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { ViewerIcon } from "./ViewerIcon";
import { useMarkdownDocument, useMarkdownSnapshot } from "../markdown/client";
import type { MarkdownDocumentClient } from "../markdown/client";
import { MarkdownFlow, MarkdownSearchTextContext, MarkdownSourceContext } from "./MarkdownContent";
import { MarkdownLinking } from "./MarkdownLinking";
import { MarkdownSearchHighlights } from "./MarkdownSearch";
import { MarkdownSearchReveal } from "./markdownReveal";
import { JsonMatchNavigation } from "./JsonMatchNavigation";
import type { MarkdownSourceNavigation } from "../model/markdownSources";
import type { MarkdownSearchMatch, MarkdownSearchTarget } from "../markdown/model";
import type { TextRange } from "../model/textSearch";
import type { CuContent } from "../model/types";
import type { LoadedSource } from "../source/source";
import { MarkdownErrorBoundary, MarkdownFailure, RawMarkdown } from "./MarkdownRecovery";
import { useMarkdownLineBreaks } from "../interaction/useMarkdownLineBreaks";
import type { MarkdownLineBreaks } from "../interaction/useMarkdownLineBreaks";
import { usePanelDismiss } from "../interaction/usePanelDismiss";

export { MARKDOWN_STATIC_CHARACTERS } from "../markdown/model";

interface MarkdownPaneProps {
    markdown: string | undefined;
    pageIndex?: number;
    onPageChange?: (page: number) => void;
    client?: MarkdownDocumentClient;
    content?: CuContent | undefined;
    source?: LoadedSource | null | undefined;
    lineBreaks?: MarkdownLineBreaks | undefined;
    sourceNavigation?: MarkdownSourceNavigation | undefined;
    onSearchSource?: ((ranges: readonly TextRange[] | null) => void) | undefined;
}

type SearchControls = {
    query: string;
    count: number;
    position: number;
    status: string;
    onChange: (query: string) => void;
    onJump: (position: number) => void;
    onStep: (direction: number) => void;
};

function MarkdownSettings({ id, anchor, lineBreaks, onClose }: {
    id: string; anchor: HTMLElement; lineBreaks: MarkdownLineBreaks; onClose: (restoreFocus: boolean) => void;
}) {
    const panel = useRef<HTMLElement>(null);
    const onKeyDown = usePanelDismiss(panel, anchor, onClose);
    useLayoutEffect(() => {
        (panel.current?.querySelector<HTMLInputElement>("input:not(:disabled)") ?? panel.current?.querySelector("button"))
            ?.focus({ preventScroll: true });
    }, []);
    return <section id={id} className="cu-fields-settings" ref={panel} role="dialog" aria-label="Markdown settings"
        tabIndex={-1} onKeyDown={onKeyDown} onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor) onClose(false);
        }}>
        <header><h2>Settings</h2><button type="button" className="cu-icon-button" aria-label="Close Markdown settings"
            onClick={() => onClose(true)}><ViewerIcon name="close" /></button></header>
        <label className="cu-switch-row cu-line-breaks-toggle">
            Show line breaks
            <input type="checkbox" role="switch" checked={lineBreaks.enabled} disabled={!lineBreaks.onChange}
                onChange={event => lineBreaks.onChange?.(event.target.checked)} />
            <span className="cu-switch-track" aria-hidden="true" />
        </label>
    </section>;
}

function MarkdownToolbar({ page, pages, onChange, lineBreaks, search, onLocateMatch, clearLocation, clearButton }: {
    page: number; pages: number; onChange: (page: number) => void; lineBreaks: MarkdownLineBreaks;
    search?: SearchControls | undefined;
    onLocateMatch?: (() => void) | undefined;
    clearLocation?: (() => void) | undefined;
    clearButton: RefObject<HTMLButtonElement | null>;
}) {
    const [text, setText] = useState(String(page + 1));
    const [error, setError] = useState<string | null>(null);
    const errorId = useId();
    const settingsId = useId();
    const [settingsOpen, setSettingsOpen] = useState(false);
    const settingsButton = useRef<HTMLButtonElement>(null);
    const pageNumber = useRef<HTMLInputElement>(null);
    const edited = useRef(false);
    const currentPage = useRef(page);
    useEffect(() => {
        currentPage.current = page;
        edited.current = false;
        setText(String(page + 1));
        setError(null);
    }, [page, pages]);
    const commit = (next: number): void => {
        currentPage.current = next;
        edited.current = false;
        setText(String(next + 1));
        setError(null);
        onChange(next);
    };
    const applyPage = (): void => {
        const number = Number(text);
        if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(number) || number > pages) {
            setError("Enter an existing Markdown page number.");
            return;
        }
        commit(number - 1);
    };
    const step = (offset: number, trigger: HTMLButtonElement): void => {
        const next = Math.max(0, Math.min(pages - 1, currentPage.current + offset));
        if ((next === 0 || next === pages - 1) && trigger.matches(":focus-visible")) {
            pageNumber.current?.focus({ preventScroll: true });
        }
        commit(next);
    };
    return <footer className={`cu-markdown-toolbar cu-source-view-toolbar${search ? " cu-markdown-search-toolbar" : ""}${pages > 1 ? " is-paged" : ""}`} role="group"
        aria-label={pages > 1 ? "Markdown pagination" : "Markdown toolbar"}>
        {search && <label className="cu-search-box"><ViewerIcon name="search" />
            <input type="search" aria-label="Search Markdown" placeholder="Search Markdown..."
                title="Find literal text in the rendered Markdown." value={search.query}
                onChange={event => search.onChange(event.target.value)}
                onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") { event.preventDefault(); search.onStep(event.shiftKey ? -1 : 1); }
                    if (event.key === "Escape" && search.query) {
                        event.preventDefault(); event.stopPropagation(); search.onChange("");
                    }
                }} />
        </label>}
        {pages > 1 && <div className="cu-page-controls">
            <button type="button" className="cu-icon-button" aria-label="Previous Markdown page" disabled={page === 0}
                title={page === 0 ? "First Markdown page" : "Previous Markdown page"} onClick={event => step(-1, event.currentTarget)}>
                <ViewerIcon name="left" />
            </button>
            <input ref={pageNumber} aria-label="Markdown page number" inputMode="numeric" value={text}
                aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
                onChange={event => { edited.current = true; setText(event.target.value); }}
                onKeyDown={event => { if (event.key === "Enter") applyPage(); }}
                onBlur={() => { if (edited.current) applyPage(); }} />
            <span aria-label="Total Markdown pages">/ {pages}</span>
            <button type="button" className="cu-icon-button" aria-label="Next Markdown page" disabled={page === pages - 1}
                title={page === pages - 1 ? "Last Markdown page" : "Next Markdown page"} onClick={event => step(1, event.currentTarget)}>
                <ViewerIcon name="right" />
            </button>
            <span className="cu-visually-hidden" role="status">Page {page + 1} of {pages}</span>
        </div>}
        {search && <JsonMatchNavigation key={search.query} label="Markdown match navigation" statusLabel="Markdown search results"
            previousLabel="Previous match" nextLabel="Next match" position={search.position} count={search.count}
            status={search.status} onStep={search.onStep} onJump={search.onJump} />}
        <div className="cu-fields-toolbar-actions">
            {onLocateMatch && <button type="button" className="cu-icon-button"
                aria-label="Locate current match in source and pin highlight" title="Locate current match in source and pin highlight"
                onClick={onLocateMatch}><ViewerIcon name="locate" /></button>}
            {clearLocation && <button type="button" className="cu-icon-button cu-markdown-clear-location" ref={clearButton}
                aria-label="Clear location" title="Clear location" onClick={() => {
                    settingsButton.current?.focus({ preventScroll: true });
                    clearLocation();
                }}><ViewerIcon name="close" /></button>}
            <button type="button" className="cu-icon-button" ref={settingsButton}
                aria-label="Markdown settings" title="Markdown settings" aria-haspopup="dialog" aria-expanded={settingsOpen}
                aria-controls={settingsOpen ? settingsId : undefined}
                onClick={() => setSettingsOpen(open => !open)}><ViewerIcon name="settings" /></button>
        </div>
        {settingsOpen && settingsButton.current && <MarkdownSettings id={settingsId} anchor={settingsButton.current}
            lineBreaks={lineBreaks} onClose={restore => {
                if (restore) settingsButton.current?.focus({ preventScroll: true });
                setSettingsOpen(false);
            }} />}
        {error && <div id={errorId} className="cu-inline-error" role="alert">{error}</div>}
    </footer>;
}

function MarkdownDocument({ client, pageIndex, onPageChange, lineBreaks, sourceNavigation, onSearchSource }: {
    client: MarkdownDocumentClient; pageIndex: number; onPageChange: (page: number) => void; lineBreaks: MarkdownLineBreaks;
    sourceNavigation?: MarkdownSourceNavigation | undefined;
    onSearchSource?: MarkdownPaneProps["onSearchSource"];
}) {
    const snapshot = useMarkdownSnapshot(client);
    const [raw, setRaw] = useState<"none" | "page" | "document">("none");
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    const [query, setQuery] = useState("");
    const [search, setSearch] = useState<{ count: number; position: number; match: MarkdownSearchMatch | null } | null>(null);
    const [searchError, setSearchError] = useState<string | null>(null);
    const [reveal, setReveal] = useState<MarkdownSearchTarget | null>(null);
    const searchTask = useRef<AbortController | null>(null);
    const requestedMatch = useRef(0);
    const committedMatch = useRef<{ query: string; start: number } | null>(null);
    const clearButton = useRef<HTMLButtonElement>(null);
    const focusClear = useRef(false);
    useLayoutEffect(() => {
        if (focusClear.current && clearButton.current) {
            clearButton.current.focus({ preventScroll: true });
            focusClear.current = false;
        }
    });
    const callbacks = useRef({ onPageChange, onSearchSource });
    callbacks.current = { onPageChange, onSearchSource };
    useEffect(() => { client.ensure(pageIndex); }, [client]);
    const index = snapshot.status === "ready" ? snapshot.index : null;
    const page = index ? Math.min(pageIndex, index.pages.length - 1) : pageIndex;
    const flow = index?.pages[page];
    const original = flow && raw !== "document" ? client.markdown.slice(flow.rawStart, flow.rawEnd) : client.markdown;
    const cancelSearch = useCallback((): void => { searchTask.current?.abort(); searchTask.current = null; }, []);
    useEffect(() => () => { cancelSearch(); callbacks.current.onSearchSource?.(null); }, [cancelSearch]);
    const selectMatch = (text: string, position: number): void => {
        cancelSearch();
        const controller = new AbortController();
        searchTask.current = controller;
        requestedMatch.current = position;
        setSearchError(null);
        void client.search(text, position, controller.signal).then(result => {
            if (controller.signal.aborted) return;
            searchTask.current = null;
            setSearch({ ...result, position });
            const match = result.match;
            if (match && committedMatch.current?.query === text && committedMatch.current.start === match.start) return;
            committedMatch.current = match ? { query: text, start: match.start } : null;
            setReveal(match?.target ?? null);
            if (match) callbacks.current.onPageChange(match.target.page);
            callbacks.current.onSearchSource?.(match?.ranges ?? null);
        }).catch((error: unknown) => {
            if (controller.signal.aborted) return;
            searchTask.current = null;
            committedMatch.current = null;
            setSearch(null); setReveal(null);
            callbacks.current.onSearchSource?.(null);
            setSearchError(error instanceof Error ? error.message : String(error));
        });
    };
    const changeQuery = (text: string): void => {
        cancelSearch();
        committedMatch.current = null;
        setQuery(text); setSearch(null); setReveal(null); setSearchError(null);
        callbacks.current.onSearchSource?.(null);
        if (text) selectMatch(text, 0);
    };
    const jump = (position: number): void => {
        if (!search?.count || requestedMatch.current === position) return;
        selectMatch(query, position);
    };
    const retry = (): void => { changeQuery(""); setRaw("none"); client.retry(page); };
    const formatted = flow && <MarkdownFlow client={client} flow={flow} showLineBreaks={lineBreaks.enabled} />;
    const matchRanges = search?.match?.ranges, findSource = sourceNavigation?.find;
    const matchSource = useMemo(() => matchRanges && findSource?.(matchRanges), [matchRanges, findSource]);
    return <>
        {snapshot.status === "error" ? <MarkdownFailure markdown={client.markdown} message={snapshot.message} onRetry={retry} /> :
            raw !== "none" ? <>
                <div className="cu-markdown-notice" role="status">
                    Original Markdown{raw === "document" ? " (whole document)" : ""}.
                    <button type="button" onClick={() => setRaw("none")}>Show formatted Markdown</button>
                </div>
                <RawMarkdown key={`${client.identity}:${raw}:${page}`} markdown={original} />
            </> : flow ? <MarkdownErrorBoundary key={`${client.identity}:${snapshot.attempt}:${page}`}
                markdown={original} onRetry={retry}>
                <div className="cu-markdown-document" ref={setRoot}>
                    <MarkdownSearchReveal.Provider value={reveal}>
                        <MarkdownSearchTextContext.Provider value={Boolean(search?.count)}>
                            {sourceNavigation ? <MarkdownLinking navigation={sourceNavigation} client={client} markdownPage={page}
                                showLineBreaks={lineBreaks.enabled}
                                onLocated={() => { focusClear.current = true; }}>{formatted}</MarkdownLinking> : formatted}
                        </MarkdownSearchTextContext.Provider>
                    </MarkdownSearchReveal.Provider>
                    <MarkdownSearchHighlights client={client} root={root} query={search?.count ? query : ""}
                        match={search?.match ?? null} reveal={reveal} />
                </div>
            </MarkdownErrorBoundary> : <div className="cu-state" role="status">
                <h2>Formatting Markdown...</h2>
                <p>The document is being parsed in the background. Other result views remain available.</p>
                <button type="button" onClick={() => setRaw("document")}>View original Markdown</button>
            </div>}
        {searchError && <div className="cu-inline-error" role="alert">Markdown search failed: {searchError}</div>}
        {index && raw !== "document" && <MarkdownToolbar page={page} pages={index.pages.length}
            onChange={next => { setReveal(null); onPageChange(next); }} lineBreaks={lineBreaks}
            onLocateMatch={raw === "none" && sourceNavigation && matchSource?.regions.length ? () => {
                focusClear.current = true;
                sourceNavigation.onLocate(matchSource);
            } : undefined}
            clearButton={clearButton} clearLocation={sourceNavigation?.pinned ? sourceNavigation.onClear : undefined}
            search={raw === "none" ? {
                query, count: search?.count ?? 0, position: search?.position ?? 0,
                status: searchError ? "Search failed" : query && !search ? "Searching..." : "0 / 0",
                onChange: changeQuery, onJump: jump, onStep: direction => {
                    if (search?.count) jump((requestedMatch.current + direction + search.count) % search.count);
                },
            } : undefined} />}
    </>;
}

export function MarkdownPane({ markdown, pageIndex, onPageChange, client, content, source, lineBreaks,
    sourceNavigation, onSearchSource }: MarkdownPaneProps) {
    const owned = useMarkdownDocument(client ? undefined : markdown, markdown);
    const document = client ?? owned;
    const [choice, setChoice] = useState({ markdown, page: 0 });
    const page = pageIndex ?? (choice.markdown === markdown ? choice.page : 0);
    const sourceContext = useMemo(() => ({ content, source: source ?? null }), [content, source]);
    const preference = useMarkdownLineBreaks(lineBreaks);
    if (markdown === undefined || !markdown.trim() || !document) {
        return <div className="cu-state">
            <h2>No Markdown returned</h2>
            <p>This content item does not include a nonempty Markdown result.</p>
        </div>;
    }
    return <MarkdownSourceContext.Provider value={sourceContext}>
        {preference.error && <div className="cu-inline-error" role="alert">{preference.error}</div>}
        <MarkdownDocument key={document.identity} client={document} pageIndex={page} lineBreaks={preference}
            sourceNavigation={sourceNavigation} onSearchSource={onSearchSource} onPageChange={next => {
            setChoice({ markdown, page: next });
            onPageChange?.(next);
        }} />
    </MarkdownSourceContext.Provider>;
}
