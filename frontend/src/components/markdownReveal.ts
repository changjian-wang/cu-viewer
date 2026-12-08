import { createContext } from "react";
import type { MarkdownRevealTarget, MarkdownSearchTarget } from "../markdown/model";
import { getRevealOffset } from "../source/geometry";

export const MarkdownSearchReveal = createContext<MarkdownSearchTarget | null>(null);
export const MarkdownSourceReveal = createContext<MarkdownRevealTarget | null>(null);

export const markdownScrollContainers = ".cu-rich-result-scroll, .cu-markdown-table-scroll, .cu-markdown-cell-scroll, pre";

function scrollports(range: Range, root: HTMLElement): HTMLElement[] {
    const ports: HTMLElement[] = [];
    for (let element = range.startContainer.parentElement; element && element !== root; element = element.parentElement) {
        if (element.matches(markdownScrollContainers)) ports.push(element);
    }
    return ports;
}

function hiddenByDisclosure(range: Range, root: HTMLElement): boolean {
    let child = range.startContainer;
    for (let element = child.parentElement; element && element !== root; child = element, element = element.parentElement) {
        if (element instanceof HTMLDetailsElement && !element.open && element.querySelector(":scope > summary") !== child) return true;
    }
    return false;
}

export function openMatchDisclosures(range: Range, root: HTMLElement): void {
    let child = range.startContainer;
    for (let element = child.parentElement; element && element !== root; child = element, element = element.parentElement) {
        if (element instanceof HTMLDetailsElement && !element.open && element.querySelector(":scope > summary") !== child) {
            element.open = true;
        }
    }
}

export function revealSearchRange(range: Range, root: HTMLElement): void {
    for (const element of scrollports(range, root)) {
        const box = element.getBoundingClientRect(), hit = range.getBoundingClientRect();
        if (hit.top < box.top + 12 || hit.bottom > box.top + element.clientHeight - 12) {
            element.scrollTop += hit.top - box.top - Math.max(12, (element.clientHeight - hit.height) / 2);
        }
        if (hit.left < box.left || hit.right > box.left + element.clientWidth) element.scrollLeft += hit.left - box.left - 8;
    }
}

export function revealSourceRanges(ranges: readonly Range[], root: HTMLElement): boolean {
    const text = ranges.flatMap(range => {
        if (!range.toString().trim() || hiddenByDisclosure(range, root)) return [];
        const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
        return rects.length ? [{ range, rects, ports: scrollports(range, root) }] : [];
    });
    if (!text.length) return false;
    const bounds = new Map<HTMLElement, DOMRect>();
    const viewport = (port: HTMLElement): DOMRect => {
        const rect = port.getBoundingClientRect();
        return new DOMRect(rect.left + port.clientLeft, rect.top + port.clientTop, port.clientWidth, port.clientHeight);
    };
    const boundsFor = (port: HTMLElement): DOMRect => {
        const saved = bounds.get(port) ?? viewport(port);
        bounds.set(port, saved);
        return saved;
    };
    const visible = text.some(({ rects, ports }) => {
        const clips = ports.map(boundsFor);
        return rects.some(rect => clips.every(clip => rect.left >= clip.left - 1 && rect.right <= clip.right + 1 &&
            rect.top >= clip.top - 1 && rect.bottom <= clip.bottom + 1));
    });
    if (visible) return true;

    // Reveal the whole match if it fits; for oversized matches reveal its nearest edge.
    const ports = text[0]!.ports;
    const related = text.filter(entry => entry.ports.length === ports.length && entry.ports.every((port, index) => port === ports[index]));
    for (const port of ports) {
        const clip = viewport(port);
        if (!clip.width || !clip.height) continue;
        const points = related.flatMap(({ range }) => {
            const hit = range.getBoundingClientRect();
            return hit.width && hit.height ? [{ x: hit.left - clip.left, y: hit.top - clip.top },
                { x: hit.right - clip.left, y: hit.bottom - clip.top }] : [];
        });
        if (points.length) {
            const { x, y } = getRevealOffset(points, clip);
            if (x || y) port.scrollBy({ left: -x, top: -y, behavior: "instant" });
        }
    }
    return true;
}
