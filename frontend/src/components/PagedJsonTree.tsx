import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { ResultPagination } from "./ResultPagination";
import { JSON_STRING_PREVIEW_THRESHOLD } from "../model/resultLimits";
import { textBoundary } from "../markdown/model";
import { isJsonContainer, jsonChildPath, JSON_ENTRIES_PER_PAGE, locateJsonNode } from "../model/jsonTree";
import type { JsonNodeViewState, JsonSearchMatch, JsonTreeViewState } from "../model/jsonTree";
import { jsonSpanPreview } from "../model/jsonSpans";
import { indexJsonDescendantSources, isSpanLocateTarget, locateDescendantSources, locateSpanSources, resolveJsonSource } from "../model/jsonSources";
import type { JsonDescendantSourceIndex, JsonSourceTarget } from "../model/jsonSources";
import type { CuContent } from "../model/types";
import { unavailableSourcePageMessage } from "../source/source";
import { SOURCE_POPOVER_GAP } from "../source/sourceOverlays";
import type { JsonStringSelection } from "./JsonStringDialog";
import { ViewerIcon } from "./ViewerIcon";
import type { ViewerIconName } from "./ViewerIcon";
import { ViewerColorSchemeContext } from "../interaction/viewerTheme";
import { leaveRowsAtBoundary } from "../interaction/keyboardNavigation";

const STRING_SUMMARY_CHARACTERS = 240;
const CLEAR_LOCATION = "Clear location";
const TREE_ITEM = '[role="treeitem"]';

function rowButton(row: HTMLLIElement, selector: string): HTMLButtonElement | null {
    return row.querySelector<HTMLButtonElement>(`:scope > ${selector}, :scope > .cu-json-span-trigger > ${selector}`);
}

function navigateJsonTree(event: ReactKeyboardEvent<HTMLUListElement>, onLeaveRows?: (direction: -1 | 1) => boolean): void {
    const { target, key, currentTarget: tree } = event;
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.shiftKey || event.altKey || event.ctrlKey ||
        event.metaKey || !(target instanceof HTMLElement) || target.closest(".cu-result-pagination") ||
        !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
    const row = target.closest<HTMLLIElement>(TREE_ITEM);
    if (!row || !tree.contains(row)) return;
    event.preventDefault();

    let next: HTMLLIElement | null | undefined;
    if (key === "ArrowLeft" || key === "ArrowRight") {
        const expanded = row.getAttribute("aria-expanded");
        if ((key === "ArrowLeft" && expanded === "true") || (key === "ArrowRight" && expanded === "false")) {
            rowButton(row, ".cu-json-toggle")?.click();
            return;
        }
        next = key === "ArrowLeft" ? row.parentElement?.closest<HTMLLIElement>(TREE_ITEM) :
            row.querySelector<HTMLLIElement>(`:scope > .cu-json-children > ${TREE_ITEM}`);
    } else {
        const rows = [...tree.querySelectorAll<HTMLLIElement>(TREE_ITEM)];
        const index = rows.indexOf(row);
        const direction = key === "ArrowUp" ? -1 : 1;
        if ((key === "ArrowUp" || key === "ArrowDown") && leaveRowsAtBoundary(index, rows.length, direction, onLeaveRows)) return;
        next = key === "Home" ? rows[0] : key === "End" ? rows.at(-1) :
            rows[(index + direction + rows.length) % rows.length];
    }

    if (next) (rowButton(next, ".cu-json-toggle") ?? rowButton(next, ".cu-json-string-actions > button") ??
        rowButton(next, ".cu-json-source-trigger:not(:disabled)") ?? next).focus();
}

interface SpanPreviewOwner { current: { id: string; close: () => void } | null }
const SpanPreviewContext = createContext<SpanPreviewOwner | null>(null);

export interface JsonSourceNavigation {
    contents: readonly CuContent[];
    content: CuContent | undefined;
    pageNumber: number;
    sourceReady: boolean;
    memberScoped: boolean;
    previewPath: string | null;
    previewPage: number | undefined;
    selection: JsonSourceTarget | null;
    isPageAvailable: (pageNumber: number) => boolean;
    onPreview: (path: string, target: JsonSourceTarget | null, hoverPage?: number) => void;
    onLeave: (path: string) => void;
    onLocate: (target: JsonSourceTarget, pageNumber?: number) => void;
    onClearLocation: () => void;
}

interface JsonLocationScope {
    path: string;
    content: CuContent;
    index: JsonDescendantSourceIndex | undefined;
    encoding: unknown;
    version: unknown;
}

const JsonSourceContext = createContext<(JsonSourceNavigation & { scope?: JsonLocationScope }) | null>(null);

interface JsonFieldActions {
    label: string;
    icon?: ViewerIconName;
    paths: Pick<ReadonlySet<string>, "has">;
    select: (path: string) => void;
}

const JsonFieldContext = createContext<JsonFieldActions | undefined>(undefined);

function JsonFieldSelect({ path, selected }: { path: string; selected: boolean }) {
    const actions = useContext(JsonFieldContext);
    if (!actions?.paths.has(path)) return null;
    return <button type="button" className="cu-json-source-trigger cu-json-group-trigger"
        aria-label={`${actions.label} at ${path}`} title={actions.label} aria-current={selected ? "location" : undefined}
        onClick={() => actions.select(path)}><ViewerIcon name={selected ? "checkCircle" : actions.icon ?? "locate"} /></button>;
}

function JsonSourceRow({ value, path, level, label, children }: {
    value: unknown; path: string; level: number; label: ReactNode; children: ReactNode;
}) {
    const navigation = useContext(JsonSourceContext);
    const contents = navigation?.contents;
    const source = useMemo(() => contents ? resolveJsonSource(path, value, contents) : undefined, [contents, path, value]);
    const trigger = useRef<HTMLButtonElement>(null);
    const pointerInside = useRef(false);
    const leave = navigation?.onLeave;
    const outsideMember = Boolean(navigation?.memberScoped && source?.target && source.target.content !== navigation.content);
    const target = outsideMember ? null : source?.target ?? null;
    useEffect(() => () => leave?.(path), [leave, path, target]);
    if (!navigation || !source) return <li className="cu-json-node" role="treeitem" aria-level={level} tabIndex={-1}
        data-json-path={path}>{label}{children}</li>;

    const active = navigation.previewPath === path;
    const located = navigation.selection?.path === path && navigation.selection.mode === "source";
    const pages = [...new Set(target?.regions.map(region => region.pageNumber))];
    const availablePages = navigation.sourceReady ? pages.filter(navigation.isPageAvailable) : [];
    const destination = availablePages.includes(navigation.pageNumber) ? navigation.pageNumber : availablePages[0];
    const show = (pointer = false) => navigation.onPreview(path, target, pointer && !located ? destination : undefined);
    const warnings = active ? outsideMember ? ["Select this contents entry to locate its ZIP source."] :
        [...source.warnings, ...(navigation.sourceReady ?
        pages.filter(page => !navigation.isPageAvailable(page)).map(unavailableSourcePageMessage) :
        pages.length ? ["Source is not ready for navigation."] : [])] : [];
    return <li className="cu-json-node cu-json-source-row" role="treeitem" aria-level={level}
        tabIndex={destination === undefined ? 0 : -1} data-json-path={path} data-json-source-active={active || undefined}
        data-json-source-located={located || undefined}
        onPointerEnter={event => {
            if (event.pointerType === "touch" || event.buttons !== 0) return;
            pointerInside.current = true; show(true);
        }}
        onPointerLeave={event => {
            pointerInside.current = false;
            if (event.currentTarget.matches(":focus-visible") || event.currentTarget.querySelector(":focus-visible")) {
                if (active) show();
            } else leave?.(path);
        }}
        onPointerDown={event => { if (event.button === 0 && active && navigation.previewPage === undefined) show(); }}
        onFocus={event => { if (!pointerInside.current && !event.currentTarget.contains(event.relatedTarget)) show(); }}
        onBlur={event => { if (!pointerInside.current && !event.currentTarget.contains(event.relatedTarget)) leave?.(path); }}
        onClick={target && destination !== undefined ? event => {
            const button = event.target instanceof Element ? event.target.closest("button") : null;
            if (event.defaultPrevented || (button && button !== trigger.current)) return;
            if (!button) {
                const selection = event.currentTarget.ownerDocument.getSelection();
                if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return;
                trigger.current?.focus({ preventScroll: true });
            }
            if (located && button) navigation.onClearLocation();
            else navigation.onLocate(target, destination);
        } : undefined}>
        {target && destination !== undefined ? <button ref={trigger} type="button" className="cu-json-source-trigger"
            aria-label="Locate source" aria-current={located ? "location" : undefined}
            title={located ? CLEAR_LOCATION : `Locate source on page ${destination}`}>
            <ViewerIcon name={located ? "checkCircle" : "locate"} />{label}
        </button> : label}
        {children}
        {warnings.length > 0 && <span className="cu-json-source-warning" role="status">{warnings.join(" ")}</span>}
    </li>;
}

function JsonGroupLocator({ value, path }: { value: object; path: string }) {
    const navigation = useContext(JsonSourceContext);
    const scope = navigation?.scope;
    if (!scope || !navigation || (path !== scope.path && !path.startsWith(`${scope.path}/`))) return null;
    const span = isSpanLocateTarget(value, path.slice(scope.path.length), scope.version);
    const index = scope.index;
    if (!span && !index?.ranges.has(value)) return null;
    const mode = span ? "span" : "descendants";
    const located = navigation.selection?.path === path && navigation.selection.mode === mode && navigation.selection.regions.length > 0;
    const label = span ? Array.isArray(value) ? "Locate all spans" : "Locate span" : "Locate descendant sources";
    return <button type="button" className="cu-json-source-trigger cu-json-group-trigger"
        aria-label={`${label} at ${path}`} aria-current={located ? "location" : undefined} title={located ? CLEAR_LOCATION : label}
        onClick={() => {
            if (located) navigation.onClearLocation();
            else if (span) navigation.onLocate(locateSpanSources(value, scope.content, path, scope.encoding));
            else if (index) navigation.onLocate(locateDescendantSources(index, value, scope.content, path));
        }}><ViewerIcon name={located ? "checkCircle" : "locate"} /></button>;
}

function JsonSpanTooltip({ text, children }: {
    text: string; children: (descriptionId?: string) => ReactNode;
}) {
    const owner = useContext(SpanPreviewContext);
    if (!owner) throw new Error("Span previews require a JSON tree.");
    const id = useId();
    const anchor = useRef<HTMLSpanElement>(null);
    const scheme = useContext(ViewerColorSchemeContext);
    const tooltip = useRef<HTMLElement>(null);
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState<{ left: number; top: number; side: "right" | "above" | "below" } | null>(null);
    const close = useCallback((): void => {
        setOpen(false);
        setPosition(null);
        if (owner.current?.id === id) owner.current = null;
    }, [owner, id]);
    const leave = useCallback((event: { type: string; relatedTarget: EventTarget | null }): void => {
        const trigger = anchor.current;
        if (!trigger || trigger.contains(trigger.ownerDocument.activeElement)) return;
        const area = event.type === "blur" ? trigger : trigger.parentElement;
        if (event.relatedTarget instanceof Node &&
            (area?.contains(event.relatedTarget) || tooltip.current?.contains(event.relatedTarget))) return;
        close();
    }, [close]);
    const show = (): void => {
        if (owner.current?.id !== id) owner.current?.close();
        owner.current = { id, close };
        setOpen(true);
    };
    useEffect(() => () => {
        if (owner.current?.id === id) owner.current = null;
    }, [owner, id]);
    useLayoutEffect(() => {
        const trigger = anchor.current;
        const span = trigger?.parentElement;
        const popup = tooltip.current;
        const window = trigger?.ownerDocument.defaultView;
        if (!open || !trigger || !span || !popup || !window) return;
        const viewport = trigger.closest(".cu-rich-result-scroll");
        const update = (): void => {
            if (!trigger.isConnected) { close(); return; }
            const bounds = trigger.getBoundingClientRect();
            popup.style.removeProperty("--cu-span-content-height");
            let height = popup.offsetHeight;
            const width = popup.offsetWidth;
            // JSON rows fill the pane; measure the text so the preview clears the expanded metadata.
            const textRange = trigger.ownerDocument.createRange();
            let textRight = bounds.right;
            for (const row of span.querySelectorAll('[data-json-path$="/offset"], [data-json-path$="/length"]')) {
                textRange.selectNodeContents(row);
                textRight = Math.max(textRight, textRange.getBoundingClientRect().right);
            }
            const rightLeft = Math.max(8, textRight + SOURCE_POPOVER_GAP);
            if (rightLeft + width <= window.innerWidth - 8) {
                const center = bounds.top + bounds.height / 2;
                const top = Math.max(8, Math.min(center - height / 2, window.innerHeight - height - 8));
                popup.style.setProperty("--cu-span-arrow-top", `${Math.max(4, Math.min(height - 12, center - top - 4))}px`);
                setPosition({ left: rightLeft, top, side: "right" });
                return;
            }
            // The expanded node includes the offset/length rows below the trigger.
            const belowTop = Math.max(bounds.bottom, span.getBoundingClientRect().bottom) + SOURCE_POPOVER_GAP;
            const aboveBottom = bounds.top - SOURCE_POPOVER_GAP;
            const belowSpace = window.innerHeight - 8 - belowTop, aboveSpace = aboveBottom - 8;
            const above = height > belowSpace && aboveSpace > belowSpace;
            const availableHeight = Math.floor(above ? aboveSpace : belowSpace);
            if (height > availableHeight) {
                const borders = height - popup.clientHeight;
                popup.style.setProperty("--cu-span-content-height", `${Math.max(0, availableHeight - borders)}px`);
                height = popup.offsetHeight;
                if (height > availableHeight) { setPosition(null); return; }
            }
            const left = Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8));
            const top = above ? aboveBottom - height : belowTop;
            popup.style.setProperty("--cu-arrow-left",
                `${Math.max(8, Math.min(width - 16, bounds.left - left + Math.min(18, bounds.width / 2)))}px`);
            setPosition({ left, top, side: above ? "above" : "below" });
        };
        const scroll = (event: Event): void => {
            if (!(event.target instanceof Node) || !popup.contains(event.target)) close();
        };
        const escape = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            event.preventDefault(); event.stopPropagation(); close();
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(trigger);
        observer.observe(span);
        observer.observe(popup);
        if (viewport) observer.observe(viewport);
        span.addEventListener("mouseleave", leave);
        window.addEventListener("resize", update);
        trigger.ownerDocument.addEventListener("scroll", scroll, true);
        trigger.ownerDocument.addEventListener("keydown", escape, true);
        return () => {
            observer.disconnect();
            span.removeEventListener("mouseleave", leave);
            window.removeEventListener("resize", update);
            trigger.ownerDocument.removeEventListener("scroll", scroll, true);
            trigger.ownerDocument.removeEventListener("keydown", escape, true);
        };
    }, [open, text, close, leave]);
    return <span ref={anchor} className="cu-json-span-trigger" aria-describedby={open ? `${id}-content` : undefined}
        onMouseEnter={show} onFocus={show} onBlur={leave}>
        {children(open ? `${id}-content` : undefined)}
        {open && anchor.current && createPortal(<aside id={id} ref={tooltip} role="tooltip" aria-label="Span preview"
            className="cu-source-popover cu-viewer-popup cu-json-span-tooltip" data-cu-theme={scheme}
            data-side={position?.side}
            style={{ left: position?.left, top: position?.top, visibility: position ? "visible" : "hidden" }}
            onMouseLeave={leave}>
            <div id={`${id}-content`} className="cu-json-span-content">{text}</div>
        </aside>, anchor.current.ownerDocument.body)}
    </span>;
}

interface JsonNodeProps {
    value: unknown;
    root: unknown;
    state: JsonTreeViewState;
    match: JsonSearchMatch | null;
    locatedPath: string | undefined;
    path: string;
    level: number;
    label?: string;
    onViewString: (selection: JsonStringSelection) => void;
}

function matchingText(text: string | undefined, match: JsonSearchMatch | null, excerpt = false): ReactNode {
    if (!match) return text;
    const { start, end } = match.range;
    if (!excerpt) {
        return <>{text?.slice(0, start)}<mark className="cu-json-find-match is-current" data-json-tree-match="true">
            {match.literal.slice(start, end)}</mark>{text?.slice(end)}</>;
    }
    const literal = match.literal;
    const from = textBoundary(literal, Math.max(0, start - 60));
    const hitEnd = textBoundary(literal, Math.min(end, start + STRING_SUMMARY_CHARACTERS));
    const to = textBoundary(literal, Math.min(literal.length, hitEnd + 60));
    return <>{from > 0 ? "\u2026" : ""}{literal.slice(from, start)}
        <mark className="cu-json-find-match is-current" data-json-tree-match="true">{literal.slice(start, hitEnd)}</mark>
        {literal.slice(hitEnd, to)}{to < literal.length ? "\u2026" : ""}</>;
}

function JsonLabel({ label, match }: { label: string; match: JsonSearchMatch | null }) {
    return <span className="cu-json-label">{matchingText(JSON.stringify(label), match)}:</span>;
}

function JsonScalar({ value, root, path, level, label, match, locatedPath, onViewString }: JsonNodeProps) {
    const hint = useMemo(() => jsonSpanPreview(root, path), [root, path, value]);
    const long = typeof value === "string" && value.length > JSON_STRING_PREVIEW_THRESHOLD;
    const text = JSON.stringify(long ? value.slice(0, textBoundary(value, STRING_SUMMARY_CHARACTERS)) : value);
    const style = value === null ? "null" : typeof value === "string" ? "string" : "number";
    const active = match?.path === path ? match : null;
    const valueMatch = active?.part === "value" ? active : null;
    const excerpt = long && valueMatch !== null && valueMatch.range.end >= (text?.length ?? 0);
    const key = label === undefined ? null : <JsonLabel label={label} match={active?.part === "key" ? active : null} />;
    const located = locatedPath === path;
    const content = (descriptionId?: string) => <>
        <JsonFieldSelect path={path} selected={located} />
        <span className={`cu-json-${style}`} aria-describedby={descriptionId} data-json-field-located={located || undefined}>
            {matchingText(text, valueMatch, excerpt)}
        </span>
        {long && <>{!excerpt && <span aria-hidden="true">{"\u2026"}</span>}<span className="cu-json-string-actions">
            <span>{value.length.toLocaleString("en-US")} characters</span>
            <button type="button" aria-label={`View full text for ${path || "/"}`} aria-haspopup="dialog"
                onClick={event => onViewString({ value, path, label, trigger: event.currentTarget })}>View Full Text</button>
        </span></>}
    </>;
    if (label === "source") return <JsonSourceRow value={value} path={path} level={level} label={key}>{content()}</JsonSourceRow>;
    return <li className="cu-json-node" role="treeitem" aria-level={level} tabIndex={-1} data-json-path={path}
        aria-description={hint} aria-current={located ? "location" : undefined}>
        {hint === undefined ? <>{key}{content()}</> : <JsonSpanTooltip text={hint}>
            {id => <>{key}{content(id)}</>}
        </JsonSpanTooltip>}
    </li>;
}

function JsonContainer({ value, root, state, path, level, label, match, locatedPath, onViewString }: JsonNodeProps & { value: object }) {
    const cached = state.nodes.get(path) ?? { page: 0 };
    const [choice, setChoice] = useState({ state, node: cached });
    const current = choice.state === state ? choice.node : cached;
    const hint = useMemo(() => jsonSpanPreview(root, path), [root, path, value]);
    const expanded = current.expanded ?? (state.expansion === "expanded" || (state.expansion === "root" && level === 1));
    const array = Array.isArray(value);
    const keys = useMemo(() => expanded && !array ? Object.keys(value) : [], [value, expanded, array]);
    const count = array ? value.length : keys.length;
    const pages = Math.max(1, Math.ceil(count / JSON_ENTRIES_PER_PAGE));
    const page = Math.min(current.page, pages - 1);
    const start = page * JSON_ENTRIES_PER_PAGE, end = Math.min(count, start + JSON_ENTRIES_PER_PAGE);
    const children = expanded ? Array.from({ length: end - start }, (_, offset) => {
        const key = array ? String(start + offset) : keys[start + offset];
        if (key === undefined) throw new Error("The JSON entry is unavailable.");
        const child: unknown = Reflect.get(value, key);
        return { key, value: child, path: jsonChildPath(path, key) };
    }) : [];
    const choose = (node: JsonNodeViewState): void => { state.nodes.set(path, node); setChoice({ state, node }); };
    const toggle = (open: boolean): void => choose({ expanded: open, page: current.page });
    const located = locatedPath === path;
    const heading = (descriptionId?: string) => <>
        <button type="button" className="cu-json-toggle" aria-label={expanded ? "Collapse JSON node" : "Expand JSON node"}
            data-json-field-located={located || undefined}
            aria-expanded={expanded} aria-description={hint} aria-describedby={descriptionId} onClick={() => toggle(!expanded)}>
            <span className={`cu-json-expander ${expanded ? "cu-json-collapse" : "cu-json-expand"}`} aria-hidden="true" />
            {label !== undefined && <JsonLabel label={label} match={match?.path === path && match.part === "key" ? match : null} />}
        </button>
        <JsonGroupLocator value={value} path={path} />
        <JsonFieldSelect path={path} selected={located} />
        <span>{array ? "[" : "{"}{expanded ? "" : "..."}</span>
    </>;
    return <li className="cu-json-node" role="treeitem" aria-level={level} aria-expanded={expanded} data-json-path={path}
        aria-description={hint} aria-current={located ? "location" : undefined}>
        {hint === undefined ? heading() : <JsonSpanTooltip text={hint}>{heading}</JsonSpanTooltip>}
        {expanded && <ul className="cu-json-children" role="group">
            {children.map(child => <JsonNode key={child.key} value={child.value} path={child.path}
                root={root} state={state} match={match} locatedPath={locatedPath} level={level + 1}
                onViewString={onViewString} {...(array ? {} : { label: child.key })} />)}
        </ul>}
        {expanded && <ResultPagination label={`JSON entries at ${path || "/"}`} page={page} pages={pages}
            summary={`Entries ${start + 1}-${end} of ${count}`}
            onChange={next => choose({ expanded: true, page: next })} />}
        <span>{array ? "]" : "}"}</span>
    </li>;
}

function JsonNode(props: JsonNodeProps) {
    return isJsonContainer(props.value)
        ? <JsonContainer {...props} value={props.value} />
        : <JsonScalar {...props} />;
}

export function PagedJsonTree({ value, state, match, locatedPath, onViewString, sourceNavigation, fieldActions, onLeaveRows, schema = false }: {
    value: unknown; state: JsonTreeViewState; match: JsonSearchMatch | null; onViewString: (selection: JsonStringSelection) => void;
    locatedPath?: string | undefined;
    onLeaveRows?: ((direction: -1 | 1) => boolean) | undefined;
    sourceNavigation?: JsonSourceNavigation | undefined;
    fieldActions?: JsonFieldActions | undefined;
    schema?: boolean;
}) {
    const previewOwner = useRef<SpanPreviewOwner["current"]>(null);
    const content = sourceNavigation?.sourceReady ? sourceNavigation.content : undefined;
    const wrapped = isJsonContainer(value) && Object.hasOwn(value, "result");
    const result: unknown = wrapped ? Reflect.get(value, "result") : value;
    const contentPath = content ? `${wrapped ? "/result" : ""}${content.id}` : undefined;
    const raw = useMemo(() => contentPath ? locateJsonNode(value, contentPath)?.value : undefined, [value, contentPath]);
    const [indexed, setIndexed] = useState<{ node: object; content: CuContent; index?: JsonDescendantSourceIndex; error?: string }>();
    useEffect(() => {
        if (!content || !isJsonContainer(raw)) return;
        const controller = new AbortController();
        void indexJsonDescendantSources(raw, content, controller.signal).then(index => {
            if (!controller.signal.aborted) setIndexed({ node: raw, content, index });
        }).catch((failure: unknown) => {
            if (!controller.signal.aborted) setIndexed({
                node: raw, content, error: failure instanceof Error ? failure.message : String(failure),
            });
        });
        return () => controller.abort();
    }, [raw, content]);
    const currentIndex = indexed?.node === raw && indexed?.content === content ? indexed : undefined;
    const scope: JsonLocationScope | undefined = content && contentPath && isJsonContainer(result) ? {
        content, path: contentPath, index: currentIndex?.index,
        encoding: Reflect.get(result, "stringEncoding"), version: Reflect.get(result, "apiVersion"),
    } : undefined;
    return <JsonSourceContext.Provider value={sourceNavigation ? { ...sourceNavigation, ...(scope ? { scope } : {}) } : null}>
        <SpanPreviewContext.Provider value={previewOwner}><JsonFieldContext.Provider value={fieldActions}>
        {currentIndex?.error && <div className="cu-inline-error" role="alert">Source groups could not be indexed: {currentIndex.error}</div>}
        <div className="cu-json-notice" role="status">{schema
            ? "Expand nodes to inspect the analyzer definition. Select a field to find its extracted value and source."
            : <>Expand nodes to inspect the original data. Collections are paged; hover spans for their Markdown text{sourceNavigation?.contents.length
                ? " or source rows to locate regions" : ""}. Long strings open in a full-text viewer.
                {fieldActions && " Select an extracted value to locate its definition in Schema."}</>}</div>
        <ul className="cu-json-tree cu-json-paged" role="tree"
            aria-label={schema ? "Analyzer configuration JSON" : "Original Analyze result JSON"}
            onKeyDown={event => navigateJsonTree(event, onLeaveRows)}>
            <JsonNode value={value} root={value} state={state} match={match} locatedPath={locatedPath} path="" level={1} onViewString={onViewString} />
        </ul>
    </JsonFieldContext.Provider></SpanPreviewContext.Provider></JsonSourceContext.Provider>;
}
