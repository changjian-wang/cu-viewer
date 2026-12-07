import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MarkdownDocumentClient } from "../markdown/client";
import type { MarkdownSearchMatch, MarkdownSearchTarget, MarkdownSearchWindow } from "../markdown/model";
import { registerMarkdownHighlight, searchableMarkdownText, textChild } from "./MarkdownLinking";

export const MarkdownSearchReveal = createContext<MarkdownSearchTarget | null>(null);

type Paint = (ranges: Range[]) => void;

function paintBoxes(layer: HTMLDivElement, viewport: HTMLElement, passive: Range[], active: Range[]): void {
    const rect = viewport.getBoundingClientRect();
    const root = layer.getBoundingClientRect();
    const boxes = (ranges: Range[], kind: string) => ranges.flatMap(range => [...range.getClientRects()].flatMap(box => {
        let left = Math.max(box.left, rect.left), top = Math.max(box.top, rect.top);
        let right = Math.min(box.right, rect.right), bottom = Math.min(box.bottom, rect.bottom);
        for (let element = range.startContainer.parentElement; element && element !== viewport; element = element.parentElement) {
            if (!element.matches(".cu-markdown-table-scroll, .cu-markdown-cell-scroll, pre")) continue;
            const clip = element.getBoundingClientRect();
            left = Math.max(left, clip.left); top = Math.max(top, clip.top);
            right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
        }
        if (right <= left || bottom <= top) return [];
        const marker = layer.ownerDocument.createElement("span");
        marker.dataset.searchHighlight = kind;
        Object.assign(marker.style, { left: `${left - root.left}px`, top: `${top - root.top}px`,
            width: `${right - left}px`, height: `${bottom - top}px` });
        return [marker];
    }));
    layer.replaceChildren(...boxes(passive, "passive"), ...boxes(active, "active"));
}

function openMatchDisclosures(range: Range, root: HTMLElement): void {
    let child = range.startContainer;
    for (let element = child.parentElement; element && element !== root; child = element, element = element.parentElement) {
        if (element instanceof HTMLDetailsElement && !element.open && element.querySelector(":scope > summary") !== child) {
            element.open = true;
        }
    }
}

function revealRange(range: Range, root: HTMLElement): void {
    for (let element = range.startContainer.parentElement; element && element !== root; element = element.parentElement) {
        if (!element.matches(".cu-rich-result-scroll, .cu-markdown-table-scroll, .cu-markdown-cell-scroll, pre, .cu-source-pane")) continue;
        const box = element.getBoundingClientRect(), hit = range.getBoundingClientRect();
        if (hit.top < box.top + 12 || hit.bottom > box.top + element.clientHeight - 12) {
            element.scrollTop += hit.top - box.top - Math.max(12, (element.clientHeight - hit.height) / 2);
        }
        if (hit.left < box.left || hit.right > box.left + element.clientWidth) element.scrollLeft += hit.left - box.left - 8;
    }
}

export function MarkdownSearchHighlights({ client, root, query, match, reveal }: {
    client: MarkdownDocumentClient; root: HTMLDivElement | null; query: string; match: MarkdownSearchMatch | null;
    reveal: MarkdownSearchTarget | null;
}) {
    const layer = useRef<HTMLDivElement>(null);
    const [error, setError] = useState<{ query: string; message: string } | null>(null);
    const current = useRef({ match, reveal });
    current.current = { match, reveal };
    const task = useRef<(() => void) | null>(null);
    const handled = useRef<MarkdownSearchTarget | null>(null);
    useEffect(() => {
        const view = root?.ownerDocument.defaultView;
        const overlay = layer.current;
        if (!root || !view || !overlay || !query) return;
        const registry = view.CSS?.highlights, highlight = view.Highlight;
        const passive: Paint | undefined = registry && highlight ? registerMarkdownHighlight(registry, highlight, "cu-markdown-search", 2) : undefined;
        const active: Paint | undefined = registry && highlight ? registerMarkdownHighlight(registry, highlight, "cu-markdown-search-active", 3) : undefined;
        let request: AbortController | undefined, frame = 0, idsKey = "", matches: MarkdownSearchWindow = [];
        const render = (elements: readonly HTMLElement[]): void => {
            const byText = new Map<number, MarkdownSearchWindow[number][]>();
            for (const hit of matches) {
                const group = byText.get(hit.text) ?? [];
                if (!group.length) byText.set(hit.text, group);
                group.push(hit);
            }
            const ordinary: Range[] = [], selected: Range[] = [];
            const selection = current.current, target = selection.reveal;
            const anchors: Range[] = [];
            let primary: Range | null = null;
            for (const element of elements) {
                const id = Number(element.dataset.cuMarkdownSearchText), offset = Number(element.dataset.cuMarkdownSearchOffset);
                const text = textChild(element);
                if (!text) continue;
                for (const hit of byText.get(id) ?? []) {
                    const start = Math.max(0, hit.start - offset), end = Math.min(text.length, hit.start + hit.length - offset);
                    if (end <= start) continue;
                    const range = text.ownerDocument.createRange();
                    range.setStart(text, start); range.setEnd(text, end);
                    if (hit.matchStart !== selection.match?.start) ordinary.push(range);
                    else {
                        selected.push(range);
                        anchors.push(range);
                        if (target?.text === id && target.offset >= offset && target.offset < offset + text.length) primary ??= range;
                    }
                }
            }
            const anchor = primary ?? anchors[0];
            if (anchor && target && handled.current !== target) {
                handled.current = target;
                for (const range of selected) openMatchDisclosures(range, root);
                revealRange(anchor, root);
            }
            passive?.(ordinary); active?.(selected);
            if (!active) paintBoxes(overlay, root, ordinary, selected);
        };
        const elements = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(searchableMarkdownText)];
        const update = (): void => {
            frame = 0;
            const mounted = elements();
            const ids = [...new Set(mounted.map(node => Number(node.dataset.cuMarkdownSearchText)))];
            const key = ids.join(",");
            if (key === idsKey) { render(mounted); return; }
            idsKey = key;
            request?.abort();
            if (!ids.length) { matches = []; render(mounted); return; }
            const controller = new AbortController();
            request = controller;
            void client.searchWindow(query, ids, controller.signal).then(result => {
                if (controller.signal.aborted) return;
                matches = result;
                render(elements());
            }).catch((failure: unknown) => {
                if (!controller.signal.aborted) setError({ query, message: failure instanceof Error ? failure.message : String(failure) });
            });
        };
        const schedule = (): void => { if (!frame) frame = view.requestAnimationFrame(update); };
        task.current = schedule;
        const observer = new MutationObserver(records => {
            if (records.some(record => !overlay.contains(record.target))) schedule();
        });
        observer.observe(root, { childList: true, subtree: true, characterData: true });
        const resize = !active ? new ResizeObserver(schedule) : null;
        resize?.observe(root);
        if (!active) root.addEventListener("scroll", schedule, true);
        schedule();
        return () => {
            task.current = null; request?.abort(); view.cancelAnimationFrame(frame);
            observer.disconnect(); resize?.disconnect(); root.removeEventListener("scroll", schedule, true);
            passive?.([]); active?.([]); overlay.replaceChildren();
        };
    }, [client, root, query]);
    useLayoutEffect(() => { task.current?.(); }, [match, reveal]);
    return <><div className="cu-markdown-search-fallback" ref={layer} aria-hidden="true" />
        {query && error?.query === query && <div className="cu-inline-error cu-markdown-search-error" role="alert">
            Markdown highlights could not be displayed: {error.message}</div>}</>;
}
