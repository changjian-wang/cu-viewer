import { createContext, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefCallback } from "react";
import { createPortal } from "react-dom";
import type { MarkdownDocumentClient } from "../markdown/client";
import { markdownSourceRanges, textBoundary } from "../markdown/model";
import type { MarkdownRevealTarget, MarkdownSourceBlock, MarkdownTextRun } from "../markdown/model";
import { sameMarkdownRanges } from "../model/markdownSources";
import type { MarkdownSourceNavigation } from "../model/markdownSources";
import type { TextRange } from "../model/textSearch";
import { ViewerIcon } from "./ViewerIcon";
import { MarkdownSourceReveal, revealSourceRanges } from "./markdownReveal";

export const mappedMarkdownText = "[data-cu-markdown-text]";
export const searchableMarkdownText = "[data-cu-markdown-search-text]";
export const markdownTextPositions = new WeakMap<Element, { runs: readonly MarkdownTextRun[]; block: MarkdownSourceBlock }>();
export const MarkdownLinkingContext = createContext<RefCallback<HTMLDivElement> | null>(null);

export function textChild(element: Element): Text | undefined {
    const child = element.firstChild;
    return child?.nodeType === 3 ? child as Text : undefined;
}

function eachText(root: HTMLElement, visit: (text: Text, runs: readonly MarkdownTextRun[]) => void): void {
    for (const element of root.querySelectorAll(mappedMarkdownText)) {
        const text = textChild(element);
        const metadata = markdownTextPositions.get(element);
        if (text && metadata) visit(text, metadata.runs);
    }
}

function selectedRanges(root: HTMLElement, range: Range): TextRange[] {
    const mapped: TextRange[] = [];
    eachText(root, (node, runs) => {
        if (!range.intersectsNode(node)) return;
        const start = range.startContainer === node ? textBoundary(node.data, range.startOffset) : 0;
        const end = range.endContainer === node ? range.endOffset : node.length;
        const safeEnd = textBoundary(node.data, end) === end ? end : end + 1;
        mapped.push(...markdownSourceRanges(runs, start, safeEnd));
    });
    return mapped;
}

type HoverPoint = { element: Element; x: number; y: number };
type LocatorAnchor = { element: Element; range: Range; line: Range; cell: HTMLTableCellElement | null };

function textOffset(node: Text, x: number, y: number): number {
    const doc = node.ownerDocument;
    const caret = doc.caretPositionFromPoint?.(x, y);
    const fallback = caret ? undefined : doc.caretRangeFromPoint?.(x, y);
    const offset = (caret?.offsetNode ?? fallback?.startContainer) === node ? (caret?.offset ?? fallback?.startOffset ?? 0) : 0;
    return textBoundary(node.data, Math.max(0, Math.min(offset, node.length - 1)));
}

function characterRange(node: Text, offset: number): Range {
    const start = textBoundary(node.data, Math.max(0, Math.min(offset, node.length - 1)));
    const end = Math.min(node.length, start + ((node.data.codePointAt(start) ?? 0) > 0xffff ? 2 : 1));
    const range = node.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return range;
}

function hoverAnchor({ element, x, y }: HoverPoint): LocatorAnchor {
    const cell = element.closest<HTMLTableCellElement>("td, th");
    const block = element.closest("p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, caption") ?? element;
    const target = cell ?? block, range = target.ownerDocument.createRange();
    range.selectNodeContents(target);
    const text = textChild(element);
    const line = text ? characterRange(text, textOffset(text, x, y)) : range;
    return { element: target, range, line, cell };
}

const locatorSize = 28;
const locatorInset = 4;
const clippingContainers = ".cu-rich-result-scroll, .cu-markdown-table-scroll, .cu-markdown-cell-scroll, .cu-markdown pre";
type LocatorPosition = { x: number; y: number; edge?: number };

function locatorPosition(root: HTMLElement, anchor: LocatorAnchor): LocatorPosition | null {
    const { element, range, cell } = anchor;
    if (!element.isConnected || !element.contains(range.startContainer)) return null;
    const bounds = root.getBoundingClientRect();
    let left = bounds.left, right = bounds.right, top = bounds.top, bottom = bounds.bottom;
    for (let parent: Element | null = element; parent && parent !== root; parent = parent.parentElement) {
        if (!parent.matches(clippingContainers)) continue;
        const clip = parent.getBoundingClientRect();
        left = Math.max(left, clip.left + parent.clientLeft);
        right = Math.min(right, clip.left + parent.clientLeft + parent.clientWidth);
        top = Math.max(top, clip.top + parent.clientTop);
        bottom = Math.min(bottom, clip.top + parent.clientTop + parent.clientHeight);
    }
    const line = anchor.line.getBoundingClientRect();
    if (line.height <= 0 || line.bottom <= top || line.top >= bottom || line.right < left || line.left > right) return null;
    const rtl = getComputedStyle(element).direction === "rtl";
    if (cell) {
        const rect = cell.getBoundingClientRect();
        const strip = Number.parseFloat(getComputedStyle(cell).paddingInlineEnd);
        const minX = rtl ? Math.max(left, rect.left + locatorInset) : Math.max(left, rect.right - strip);
        const maxX = rtl ? Math.min(right - locatorSize, rect.left + strip - locatorSize) :
            Math.min(right - locatorSize, rect.right - locatorSize - locatorInset);
        const minY = Math.max(top + 2, rect.top + 1);
        const maxY = Math.min(bottom - locatorSize - 2, rect.bottom - locatorSize - 1);
        const y = Math.max(minY, Math.min(maxY, line.top + (line.height - locatorSize) / 2)) - bounds.top;
        if (minY <= maxY && minX <= maxX) return { x: (rtl ? minX : maxX) - bounds.left, y };
        if (minY > maxY) return null;
        // At a horizontally clipped table edge, keep the action in the adjacent pane gutter instead of covering text.
        const viewport = root.querySelector(".cu-rich-result-scroll")?.getBoundingClientRect();
        if (!viewport) return null;
        const before = rtl;
        const edge = before ? left : right, x = before ? edge - locatorSize - locatorInset : edge + locatorInset;
        return x >= viewport.left + 1 && x + locatorSize <= viewport.right - 1 ?
            { x: x - bounds.left, y, edge: edge - bounds.left } : null;
    }
    const text = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    const lineRects = text.filter(fragment => fragment.bottom > line.top && fragment.top < line.bottom);
    if (!lineRects.length) return null;
    const start = Math.min(...lineRects.map(rect => rect.left)), end = Math.max(...lineRects.map(rect => rect.right));
    const fits = (x: number) => x >= left + locatorInset && x + locatorSize <= right - locatorInset;
    const before = start - locatorSize - locatorInset, after = end + locatorInset;
    let useBefore = rtl ? !fits(after) : fits(before);
    let x = useBefore ? before : after;
    if (!fits(x)) {
        // Code blocks have no inline gap on long lines; use the adjacent outer Markdown gutter.
        const code = element.closest("pre")?.getBoundingClientRect();
        if (!code) return null;
        useBefore = !rtl;
        x = useBefore ? code.left - locatorSize - locatorInset : code.right + locatorInset;
        if (x < bounds.left || x + locatorSize > bounds.right) return null;
    }
    const buttonTop = Math.max(top + 2, Math.min(bottom - locatorSize - 2, line.top + (line.height - locatorSize) / 2));
    if (buttonTop < top || buttonTop + locatorSize > bottom) return null;
    const edge = useBefore ? start : end;
    return { x: x - bounds.left, y: buttonTop - bounds.top,
        ...(Math.abs(edge - (useBefore ? x + locatorSize : x)) <= locatorSize + locatorInset ? { edge: edge - bounds.left } : {}) };
}

function hoverRanges({ element, x, y }: HoverPoint, showLineBreaks: boolean): readonly TextRange[] {
    const metadata = markdownTextPositions.get(element);
    if (!metadata) return [];
    const { runs, block } = metadata;
    if (!showLineBreaks || !block.breaks.length) return block.ranges;
    const node = textChild(element);
    if (!node || !runs.length) return [];
    const index = textOffset(node, x, y);
    const source = markdownSourceRanges(runs, index, index + 1)[0]?.start ?? runs[0]![2];
    const line = rangesEndingBefore(block.breaks, source);
    const start = block.breaks[line - 1]?.end ?? block.ranges[0]!.start;
    const end = block.breaks[line]?.start ?? block.ranges.at(-1)!.end;
    const result: TextRange[] = [];
    for (let index = rangesEndingBefore(block.ranges, start); index < block.ranges.length; index++) {
        const range = block.ranges[index]!;
        if (range.start >= end) break;
        result.push({ start: Math.max(start, range.start), end: Math.min(end, range.end) });
    }
    return result;
}

function pointInCell(cell: HTMLTableCellElement, x: number, y: number): Element | undefined {
    const direct = cell.ownerDocument.caretPositionFromPoint?.(x, y)?.offsetNode ??
        cell.ownerDocument.caretRangeFromPoint?.(x, y)?.startContainer;
    const element = (direct instanceof Element ? direct : direct?.parentElement)?.closest(mappedMarkdownText);
    return element && element.closest("td, th") === cell ? element : cell.querySelector(mappedMarkdownText) ?? undefined;
}

function rangesEndingBefore(ranges: readonly TextRange[], offset: number): number {
    let low = 0, high = ranges.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (ranges[middle]!.end <= offset) low = middle + 1; else high = middle;
    }
    return low;
}

function renderedRanges(root: HTMLElement, ranges: readonly TextRange[]): Range[] {
    const result: Range[] = [];
    eachText(root, (node, runs) => {
        const offsets: TextRange[] = [];
        for (const [from, to, start, end, atomic] of runs) {
            for (let index = rangesEndingBefore(ranges, start); index < ranges.length; index++) {
                const target = ranges[index]!;
                if (target.start >= end) break;
                const left = atomic ? from : from + Math.max(0, target.start - start);
                const right = atomic ? to : to - Math.max(0, end - target.end);
                const previous = offsets.at(-1);
                if (previous && left <= previous.end) previous.end = Math.max(previous.end, right);
                else offsets.push({ start: left, end: right });
            }
        }
        for (const { start, end } of offsets) {
            if (end > node.length) continue;
            const range = root.ownerDocument.createRange();
            range.setStart(node, start);
            range.setEnd(node, end);
            result.push(range);
        }
    });
    return result;
}

const highlightGroups = new WeakMap<HighlightRegistry, Map<string, Highlight>>();

export function registerMarkdownHighlight(registry: HighlightRegistry, highlight: typeof Highlight, name: string, priority: number) {
    let group = highlightGroups.get(registry);
    if (!group) { group = new Map(); highlightGroups.set(registry, group); }
    const registered = group.get(name) ?? new highlight();
    group.set(name, registered);
    registered.priority = priority;
    let previous: Range[] = [];
    return (next: Range[]): void => {
        for (const range of previous) registered.delete(range);
        for (const range of next) registered.add(range);
        previous = next;
        if (!registered.size) {
            if (registry.get(name) === registered) registry.delete(name);
        } else if (!registry.has(name)) registry.set(name, registered);
    };
}

function markdownSelection(root: HTMLElement, selection: Selection | null): Range | null {
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    return range && root.contains(range.commonAncestorContainer) ? range : null;
}

function useMarkdownHighlights(root: HTMLDivElement | null, navigation: MarkdownSourceNavigation,
    client: MarkdownDocumentClient, markdownPage: number) {
    const { pinned, preview, sourceHover } = navigation;
    const revealed = useRef<TextRange | undefined>(undefined);
    const [lookup, setLookup] = useState<{
        range: TextRange; root: HTMLDivElement; target?: MarkdownRevealTarget; error?: string;
    } | null>(null);
    useLayoutEffect(() => {
        if (revealed.current !== sourceHover) revealed.current = undefined;
        setLookup(current => current && current.range === sourceHover && current.root === root ? current : null);
        const view = root?.ownerDocument.defaultView;
        if (!root || !view || (!pinned && !preview && !sourceHover)) return;
        const registry = view.CSS?.highlights;
        const highlight = view.Highlight;
        const paint = registry && highlight ? registerMarkdownHighlight(registry, highlight, "cu-markdown-hover", 0) : null;
        const pin = registry && highlight ? registerMarkdownHighlight(registry, highlight, "cu-markdown-pinned", 1) : null;
        const layer = !paint ? root.querySelector(".cu-markdown-highlight-fallback") : null;
        let request: AbortController | undefined;
        const apply = (): void => {
            const sourceRange = !preview && !markdownSelection(root, root.ownerDocument.getSelection()) ? sourceHover : undefined;
            const hovered = preview ? renderedRanges(root, preview.ranges) : sourceRange ? renderedRanges(root, [sourceRange]) : [];
            if (sourceRange && revealed.current !== sourceRange) {
                if (hovered.length) {
                    if (revealSourceRanges(hovered, root)) {
                        revealed.current = sourceRange;
                        request?.abort();
                        setLookup(null);
                    }
                } else if (!request) {
                    const controller = new AbortController();
                    request = controller;
                    void client.sourceTarget(markdownPage, sourceRange, controller.signal).then(target => {
                        if (target && !controller.signal.aborted && revealed.current !== sourceRange) {
                            setLookup({ range: sourceRange, root, target });
                        }
                    }).catch((error: unknown) => {
                        if (!controller.signal.aborted) {
                            setLookup({ range: sourceRange, root, error: error instanceof Error ? error.message : String(error) });
                        }
                    });
                }
            }
            const located = pinned ? renderedRanges(root, pinned.ranges) : [];
            paint?.(hovered);
            pin?.(located);
            if (layer) {
                const { left, top } = root.getBoundingClientRect();
                const boxes = (ranges: Range[], state: "preview" | "pinned") => ranges.flatMap(range => [...range.getClientRects()]
                    .filter(rect => rect.width > 0 && rect.height > 0).map(rect => {
                        const box = root.ownerDocument.createElement("span");
                        box.dataset.state = state;
                        Object.assign(box.style, { left: `${rect.left - left}px`, top: `${rect.top - top}px`,
                            width: `${rect.width}px`, height: `${rect.height}px` });
                        return box;
                    }));
                layer.replaceChildren(...boxes(hovered, "preview"), ...boxes(located, "pinned"));
            }
        };
        apply();
        const observer = new MutationObserver(entries => {
            if (entries.some(entry => !layer?.contains(entry.target))) apply();
        });
        observer.observe(root, { subtree: true, childList: true, characterData: true });
        const resize = layer ? new ResizeObserver(apply) : null;
        resize?.observe(root);
        if (layer) root.addEventListener("scroll", apply, true);
        const selectionChanged = (): void => {
            if (markdownSelection(root, root.ownerDocument.getSelection())) {
                request?.abort(); request = undefined;
                setLookup(null);
            }
            apply();
        };
        if (sourceHover) root.ownerDocument.addEventListener("selectionchange", selectionChanged);
        return () => {
            request?.abort();
            observer.disconnect(); resize?.disconnect();
            root.removeEventListener("scroll", apply, true);
            root.ownerDocument.removeEventListener("selectionchange", selectionChanged);
            paint?.([]); pin?.([]); layer?.replaceChildren();
        };
    }, [root, pinned, preview, sourceHover, client, markdownPage]);
    return !preview && lookup && lookup.range === sourceHover && lookup.root === root ? lookup : null;
}

export function MarkdownLinking({ children, navigation, client, markdownPage, showLineBreaks, onLocated }: {
    children: ReactNode; navigation: MarkdownSourceNavigation; client: MarkdownDocumentClient; markdownPage: number;
    showLineBreaks: boolean; onLocated: () => void;
}) {
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    const [locatorSlot, setLocatorSlot] = useState<HTMLDivElement | null>(null);
    const button = useRef<HTMLButtonElement>(null);
    const current = useRef(navigation);
    current.current = navigation;
    const lineBreaks = useRef(showLineBreaks);
    lineBreaks.current = showLineBreaks;
    const hovered = useRef<{ point: HoverPoint; ranges: readonly TextRange[] } | null>(null);
    const selecting = useRef(false);
    const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [anchor, setAnchor] = useState<LocatorAnchor | null>(null);
    const [position, setPosition] = useState<LocatorPosition | null>(null);
    const { pageNumber, preview, pinned, offscreen } = navigation;
    const pages = [...new Set(preview?.regions.map(region => region.pageNumber))].sort((a, b) => a - b);
    const destination = pages.includes(pageNumber) ? pageNumber : pages[0];
    const needsReveal = pages.some(page => page !== pageNumber) || offscreen === true;
    const showAction = destination !== undefined;
    const checking = showAction && !needsReveal && offscreen === null;
    const update = (ranges: readonly TextRange[]): void => {
        const { pinned, preview, find, onPreview } = current.current;
        if (!ranges.length) { if (preview) onPreview(null); return; }
        const next = find?.(ranges);
        const active = next && !(pinned && sameMarkdownRanges(next.ranges, pinned.ranges)) ? next : null;
        if (active ? !preview || !sameMarkdownRanges(active.ranges, preview.ranges) : preview) onPreview(active);
    };
    const cancelLeave = (): void => { clearTimeout(leaveTimer.current); leaveTimer.current = undefined; };
    const clearHover = (): void => {
        cancelLeave();
        hovered.current = null;
        setAnchor(null);
        if (!selecting.current) update([]);
    };
    const leave = (): void => {
        if (leaveTimer.current !== undefined) return;
        leaveTimer.current = setTimeout(() => {
            leaveTimer.current = undefined;
            if (!selecting.current && !button.current?.matches(":hover, :focus-visible")) clearHover();
        }, 140);
    };
    const activate = (point: HoverPoint): void => {
        if (selecting.current) return;
        const ranges = hoverRanges(point, lineBreaks.current);
        const previous = hovered.current;
        hovered.current = { point, ranges };
        if (previous && sameMarkdownRanges(ranges, previous.ranges) &&
            previous.point.element.closest("td, th") === point.element.closest("td, th")) {
            const line = anchor?.line.getBoundingClientRect();
            if (line && (point.y < line.top - 2 || point.y > line.bottom + 2)) {
                const next = hoverAnchor(point);
                if (Math.abs(next.line.getBoundingClientRect().top - line.top) > 2) setAnchor(next);
            }
            return;
        }
        if (ranges.length) setAnchor(hoverAnchor(point));
        update(ranges);
    };
    useLayoutEffect(() => {
        if (!root) return;
        const doc = root.ownerDocument;
        const selectionChanged = (): void => {
            const selection = doc.getSelection();
            const wasSelecting = selecting.current;
            const range = markdownSelection(root, selection);
            selecting.current = Boolean(range);
            if (!range || !selection) {
                if (wasSelecting) clearHover();
                return;
            }
            const backward = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
            const focus = selection.focusNode;
            const common = range.commonAncestorContainer;
            const cell = (focus instanceof Element ? focus : focus?.parentElement)?.closest<HTMLTableCellElement>("td, th") ?? null;
            const endpoint = range.cloneRange();
            endpoint.collapse(backward);
            const line = endpoint.getBoundingClientRect().height ? endpoint : range.cloneRange();
            const element = cell ?? (common instanceof Element ? common : common.parentElement ?? root);
            const content = doc.createRange();
            content.selectNodeContents(element);
            setAnchor({ range: content, line, element, cell });
            update(selectedRanges(root, range));
        };
        const scroll = (): void => {
            if (selecting.current) selectionChanged();
            else if (!button.current?.matches(":focus-visible")) clearHover();
        };
        doc.addEventListener("selectionchange", selectionChanged);
        root.addEventListener("scroll", scroll, true);
        return () => {
            cancelLeave();
            current.current.onPreview(null);
            doc.removeEventListener("selectionchange", selectionChanged);
            root.removeEventListener("scroll", scroll, true);
        };
    }, [root]);
    useLayoutEffect(() => {
        const point = hovered.current?.point;
        if (!point || selecting.current) return;
        const ranges = hoverRanges(point, showLineBreaks);
        hovered.current = { point, ranges };
        setAnchor(hoverAnchor(point));
        update(ranges);
    }, [showLineBreaks]);
    const sourceLookup = useMarkdownHighlights(root, navigation, client, markdownPage);
    useLayoutEffect(() => {
        if (!root || !anchor || !showAction) { setPosition(null); return; }
        const measure = (): void => {
            const next = locatorPosition(root, anchor);
            setPosition(current => current && next && current.x === next.x && current.y === next.y &&
                current.edge === next.edge ? current : next);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(root);
        observer.observe(anchor.element);
        const flow = anchor.element.closest("article");
        if (flow) observer.observe(flow);
        root.addEventListener("scroll", measure, true);
        return () => { observer.disconnect(); root.removeEventListener("scroll", measure, true); };
    }, [root, anchor, showAction, showLineBreaks]);

    const inLocatorPath = (x: number, y: number): boolean => {
        if (!showAction || position?.edge === undefined || !root) return false;
        const bounds = root.getBoundingClientRect(), left = bounds.left + position.x, edge = bounds.left + position.edge;
        return x >= Math.min(left, edge) && x <= Math.max(left + locatorSize, edge) &&
            y >= bounds.top + position.y - 2 && y <= bounds.top + position.y + locatorSize + 2;
    };
    const label = "Locate in source and pin highlight";
    const tooltip = checking ? `${label} \u00b7 Checking source visibility` :
        needsReveal ? `${label} \u00b7 Page ${destination}` : `${label} \u00b7 Already in view`;
    return <div className="cu-markdown-linking" ref={setRoot}
        onPointerMove={event => {
            if (event.pointerType === "touch" || event.buttons !== 0) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target && button.current?.contains(target)) { cancelLeave(); return; }
            if (selecting.current) return;
            const direct = target?.closest(mappedMarkdownText);
            const cell = target?.closest<HTMLTableCellElement>("td, th");
            if (!direct && ((cell && cell === anchor?.cell) || inLocatorPath(event.clientX, event.clientY))) {
                cancelLeave(); return;
            }
            const element = direct ?? (cell && pointInCell(cell, event.clientX, event.clientY));
            if (!element) { if (hovered.current) leave(); return; }
            cancelLeave();
            activate({ element, x: event.clientX, y: event.clientY });
        }}
        onPointerLeave={leave}
        onPointerDown={event => {
            if (event.button !== 0 || (event.target instanceof Node && button.current?.contains(event.target))) return;
            clearHover();
        }}
        onKeyDown={event => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing || !pinned) return;
            event.preventDefault();
            root?.focus({ preventScroll: true });
            hovered.current = null;
            navigation.onClear();
        }}
        tabIndex={-1}>
        <MarkdownLinkingContext.Provider value={setLocatorSlot}>
            <MarkdownSourceReveal.Provider value={sourceLookup?.target ?? null}>{children}</MarkdownSourceReveal.Provider>
        </MarkdownLinkingContext.Provider>
        {sourceLookup?.error && <div className="cu-inline-error cu-markdown-search-error" role="alert">
            Markdown hover target could not be shown: {sourceLookup.error}
        </div>}
        <div className="cu-markdown-highlight-fallback" aria-hidden="true" />
        {/* The viewport slot puts the floating button before links and disclosures in the tab order. */}
        {locatorSlot && showAction && position && createPortal(
            <button ref={button} type="button" className="cu-json-source-trigger cu-markdown-locator"
                aria-label={label} aria-disabled={checking || undefined} title={tooltip} style={{ left: position.x, top: position.y }}
                onPointerEnter={cancelLeave} onPointerLeave={leave}
                onFocus={cancelLeave}
                onBlur={event => { if (!event.currentTarget.matches(":hover")) leave(); }}
                onMouseDown={event => { event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); }}
                onClick={() => {
                    if (!preview || checking) return;
                    clearHover();
                    if (needsReveal) navigation.onLocate(preview);
                    else navigation.onPin(preview);
                    onLocated();
                }}><ViewerIcon name="locate" /></button>,
            locatorSlot,
        )}
    </div>;
}
