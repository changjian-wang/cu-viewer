import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { canExpandJsonTree, indexJsonSearch, isJsonContainer, jsonSearchMatch, locateJsonNode } from "../model/jsonTree";
import type { JsonSearchIndex, JsonSearchMatch, JsonTreeViewState } from "../model/jsonTree";
import { inspectJson, validateLargeJson } from "../model/resultLimits";
import type { JsonValidation } from "../model/resultLimits";
import { jsonLocationNotice } from "../model/jsonSources";
import { PagedJsonTree } from "./PagedJsonTree";
import type { JsonSourceNavigation } from "./PagedJsonTree";
import { JsonStringDialog } from "./JsonStringDialog";
import type { JsonStringSelection } from "./JsonStringDialog";
import { JsonMatchNavigation } from "./JsonMatchNavigation";
import { ViewerIcon } from "./ViewerIcon";

export { MAX_JSON_CHARACTERS, MAX_JSON_VALUES } from "../model/resultLimits";

export interface JsonPaneState {
    tree: JsonTreeViewState;
    scroll: { top: number; left: number };
    validation: JsonValidation | null;
    search?: { query: string; position: number; index?: JsonSearchIndex; error?: string };
}

interface JsonPaneProps {
    value: unknown;
    viewState?: JsonPaneState;
    sourceNavigation?: JsonSourceNavigation | undefined;
    fieldPath?: string | undefined;
    fieldRequest?: number | undefined;
    fieldActions?: React.ComponentProps<typeof PagedJsonTree>["fieldActions"];
    onLeaveRows?: React.ComponentProps<typeof PagedJsonTree>["onLeaveRows"];
    schema?: boolean;
}

function revealJsonPath(state: JsonPaneState, ancestors: JsonSearchMatch["ancestors"], fieldPath?: string): void {
    const nodes = new Map(state.tree.nodes);
    for (const { path, page } of ancestors) nodes.set(path, { expanded: true, page });
    if (fieldPath !== undefined) nodes.set(fieldPath, { expanded: true, page: nodes.get(fieldPath)?.page ?? 0 });
    state.tree = { ...state.tree, nodes };
}

function revealJsonElement(scroll: HTMLElement, target: HTMLElement, section = target): void {
    const bounds = scroll.getBoundingClientRect(), hit = target.getBoundingClientRect(), block = section.getBoundingClientRect();
    if (hit.top < bounds.top + 8 || block.bottom > bounds.top + scroll.clientHeight - 8) {
        scroll.scrollTop += hit.top - bounds.top - Math.max(8, (scroll.clientHeight - block.height) / 2);
    }
    if (hit.left < bounds.left || hit.right > bounds.left + scroll.clientWidth) scroll.scrollLeft += hit.left - bounds.left - 8;
}

export function JsonPane({ value, viewState, sourceNavigation, fieldPath, fieldRequest, fieldActions, onLeaveRows, schema = false }: JsonPaneProps) {
    const inspection = useMemo(() => inspectJson(value), [value]);
    const ownState = useMemo<JsonPaneState>(() => ({
        tree: { nodes: new Map(), expansion: "root" }, scroll: { top: 0, left: 0 }, validation: null,
    }), [value]);
    const state = viewState ?? ownState;
    const [, refresh] = useReducer((version: number) => version + 1, 0);
    const viewport = useRef<HTMLDivElement | null>(null);
    const scrollToMatch = useRef(false);
    const [locatedField, setLocatedField] = useState<{ state: JsonPaneState; path: string; request: number | undefined } | null>(null);
    const locatedPath = locatedField?.state === state && locatedField.path === fieldPath ? fieldPath : undefined;
    const attach = useCallback((element: HTMLDivElement | null): void => {
        if (viewport.current) state.scroll = { top: viewport.current.scrollTop, left: viewport.current.scrollLeft };
        viewport.current = element;
        if (element) { element.scrollTop = state.scroll.top; element.scrollLeft = state.scroll.left; }
    }, [state]);
    const [stringChoice, setStringChoice] = useState<{ root: unknown; selection: JsonStringSelection } | null>(null);
    const leaveSource = sourceNavigation?.onLeave;
    const onViewString = useCallback((selection: JsonStringSelection): void => {
        leaveSource?.(selection.path);
        setStringChoice({ root: value, selection });
    }, [leaveSource, value]);
    const closeString = useCallback((): void => setStringChoice(null), []);
    const [largeInspection, setLargeInspection] = useState<{ value: unknown; validation: JsonValidation } | null>(null);
    useEffect(() => {
        if (inspection.status !== "limit" || state.validation?.status === "ready" || state.validation?.status === "invalid") return;
        const controller = new AbortController();
        void validateLargeJson(value, controller.signal).then(validation => {
            if (!controller.signal.aborted) { state.validation = validation; setLargeInspection({ value, validation }); }
        }).catch((error: unknown) => {
            if (!controller.signal.aborted) setLargeInspection({ value, validation: {
                status: "invalid", message: error instanceof Error ? error.message : "The supplied result could not be inspected as JSON.",
            } });
        });
        return () => controller.abort();
    }, [inspection, value, state]);
    if (stringChoice && stringChoice.root !== value) setStringChoice(null);
    const validation = state.validation ?? (largeInspection && largeInspection.value === value ? largeInspection.validation : null);
    const error = inspection.status === "invalid" ? inspection.message :
        inspection.status === "limit" && validation?.status === "invalid" ? validation.message : null;
    const ready = inspection.status === "ready" || (inspection.status === "limit" && validation?.status === "ready");
    const search = state.search;
    const query = search?.query ?? "";
    const index = search?.index;
    const position = search?.position ?? 0;
    const pending = query && !index && !search?.error ? search : undefined;
    const [bulkNotice, setBulkNotice] = useState<JsonPaneState | null>(null);
    useLayoutEffect(() => {
        if (!ready || !fieldPath) return;
        const node = locateJsonNode(value, fieldPath);
        if (!node) {
            console.warn("The selected field could not be located in the JSON.");
            return;
        }
        revealJsonPath(state, node.ancestors, isJsonContainer(node.value) ? fieldPath : undefined);
        setLocatedField({ state, path: fieldPath, request: fieldRequest });
    }, [ready, value, fieldPath, fieldRequest, state]);
    useEffect(() => {
        if (!pending || !ready) return;
        const previousTree = state.tree;
        const controller = new AbortController();
        void indexJsonSearch(value, pending.query, controller.signal).then(index => {
            if (controller.signal.aborted || state.search !== pending) return;
            state.search = { ...pending, index };
            if (index.count && !locatedPath && state.tree === previousTree) {
                revealJsonPath(state, jsonSearchMatch(index, pending.position).ancestors);
                scrollToMatch.current = true;
            }
            refresh();
        }).catch((failure: unknown) => {
            if (controller.signal.aborted || state.search !== pending) return;
            state.search = { ...pending, error: failure instanceof Error ? failure.message : "The original result could not be searched." };
            refresh();
        });
        return () => controller.abort();
    }, [pending, ready, state, value, locatedPath]);
    const match = useMemo(() => index?.count ? jsonSearchMatch(index, position) : null, [index, position]);
    useLayoutEffect(() => {
        if (!scrollToMatch.current) return;
        scrollToMatch.current = false;
        const scroll = viewport.current;
        const target = scroll?.querySelector<HTMLElement>("mark[data-json-tree-match]");
        if (!scroll || !target || !match) return;
        revealJsonElement(scroll, target);
    }, [match, state.tree]);
    useLayoutEffect(() => {
        if (!locatedPath) return;
        const scroll = viewport.current;
        const target = scroll?.querySelector<HTMLElement>("[data-json-field-located]");
        if (scroll && target) revealJsonElement(scroll, target, target.closest("li") ?? target);
    }, [locatedPath, locatedField?.request]);
    const changeQuery = (text: string): void => {
        setLocatedField(null);
        state.search = { query: text, position: 0 };
        refresh();
    };
    const jump = (next: number): void => {
        if (!index?.count) return;
        setLocatedField(null);
        state.search = { query, position: next, index };
        revealJsonPath(state, jsonSearchMatch(index, next).ancestors);
        scrollToMatch.current = true;
        refresh();
    };
    const move = (direction: number): void => {
        if (index?.count) jump((position + direction + index.count) % index.count);
    };
    const bulkExpand = (expanded: boolean): void => {
        if (expanded && !canExpandJsonTree(value)) {
            setBulkNotice(state);
            return;
        }
        setBulkNotice(null);
        setLocatedField(null);
        const nodes = new Map<string, { page: number }>();
        for (const [path, node] of state.tree.nodes) if (node.page) nodes.set(path, { page: node.page });
        state.tree = { nodes, expansion: expanded ? "expanded" : "collapsed" };
        if (viewport.current) { viewport.current.scrollTop = 0; viewport.current.scrollLeft = 0; }
        refresh();
    };
    const searchStatus = search?.error ? "Search failed" : index ? "No matches" : "Searching...";
    const toolbar = <footer className="cu-fields-review-footer cu-aligned-search-footer cu-json-toolbar" role="group"
        aria-label={schema ? "Config JSON toolbar" : "Result JSON toolbar"}>
        <label className="cu-search-box"><ViewerIcon name="search" /><input type="search" aria-label={schema ? "Search analyzer configuration JSON" : "Search result JSON"}
            placeholder="Search JSON..." title="Find literal text in original JSON keys and values."
            value={query} disabled={!ready} onChange={event => changeQuery(event.target.value)}
            onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
                if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); changeQuery(""); }
            }} /></label>
        <div className="cu-json-toolbar-trailing">
            {query && <JsonMatchNavigation key={query} label="JSON match navigation" statusLabel="JSON search results"
                previousLabel="Previous match" nextLabel="Next match" status={searchStatus}
                position={position} count={index?.count ?? 0} onStep={move} onJump={jump} />}
            <div className="cu-fields-toolbar-actions cu-json-bulk-actions">
                <button type="button" className="cu-text-button" disabled={!ready || !isJsonContainer(value)}
                    onClick={() => bulkExpand(false)}><ViewerIcon name="collapseAll" />Collapse all</button>
                <button type="button" className="cu-text-button" disabled={!ready || !isJsonContainer(value)}
                    onClick={() => bulkExpand(true)}><ViewerIcon name="expandAll" />Expand all</button>
            </div>
        </div>
    </footer>;
    if (error) {
        return <><div className="cu-state cu-error" role="alert">
            <h2>JSON could not be displayed</h2>
            <p>{error}</p>
        </div>{toolbar}</>;
    }
    if (!ready) {
        return <><div className="cu-state" role="status">Validating large JSON without blocking the viewer...</div>{toolbar}</>;
    }
    const locationNotice = sourceNavigation && jsonLocationNotice(
        sourceNavigation.selection, sourceNavigation.pageNumber, sourceNavigation.isPageAvailable,
    );
    return <>{bulkNotice === state && <div className="cu-inline-error cu-json-bulk-notice" role="status">
        This result is too large to expand all at once. Search or expand individual nodes.
        <button type="button" className="cu-icon-button" aria-label="Dismiss JSON expansion notice"
            onClick={() => setBulkNotice(null)}><ViewerIcon name="close" /></button>
    </div>}
        {search?.error && <div className="cu-inline-error" role="alert">JSON search failed: {search.error}</div>}
        {locationNotice && <div className="cu-json-location-status" role="status">{locationNotice}</div>}
        <div className="cu-rich-result-scroll" ref={attach} onScroll={event => {
            state.scroll = { top: event.currentTarget.scrollTop, left: event.currentTarget.scrollLeft };
        }}><PagedJsonTree value={value} state={state.tree} match={match} onViewString={onViewString}
            locatedPath={locatedPath} sourceNavigation={sourceNavigation} fieldActions={fieldActions}
            onLeaveRows={onLeaveRows} schema={schema} /></div>
        {toolbar}
        {stringChoice && stringChoice.root === value && <JsonStringDialog key={stringChoice.selection.path}
            selection={stringChoice.selection} onClose={closeString} />}
    </>;
}
