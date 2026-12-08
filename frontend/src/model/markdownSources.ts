import { createEncodedSpanReader } from "./jsonSpans";
import type { SourceLocationTarget } from "./jsonSources";
import { mergeTextRanges } from "./textSearch";
import type { TextRange } from "./textSearch";
import type { CuContent, CuPoint, CuRegion, CuTextSpan } from "./types";
import { pointInPolygon } from "../source/geometry";

export interface MarkdownSourceTarget extends SourceLocationTarget {
    ranges: readonly TextRange[];
}

interface MarkdownSourceTextHit {
    readonly range: TextRange;
    readonly regions: readonly CuRegion[];
}

export interface MarkdownSourceHover {
    readonly line: MarkdownSourceTextHit | undefined;
    readonly paragraph: MarkdownSourceTextHit | undefined;
}

export function indexMarkdownSourceText(content: CuContent, encoding: unknown) {
    if (!content.markdown || (!content.paragraphs?.length && !content.pages.some(page => page.lines?.length))) return undefined;
    const decode = createEncodedSpanReader(content.markdown, encoding);
    if (!decode) return undefined;
    const areasOnPage = (entries: readonly { span?: CuTextSpan | undefined; regions: readonly CuRegion[] }[],
        pageNumber: number): MarkdownSourceTextHit[] =>
        entries.flatMap(({ span, regions }) => {
            const local = regions.filter(region => region.pageNumber === pageNumber);
            const range = local.length && span ? decode(span) : undefined;
            return range ? [{ range, regions: local }] : [];
        }).sort((a, b) => (a.range.end - a.range.start) - (b.range.end - b.range.start));
    const hit = (areas: readonly MarkdownSourceTextHit[], point: CuPoint) =>
        areas.find(area => area.regions.some(region => pointInPolygon(point, region.polygon)));
    let current: { pageNumber: number; lines: MarkdownSourceTextHit[]; paragraphs: MarkdownSourceTextHit[] } | undefined;
    return (pageNumber: number, point: CuPoint): MarkdownSourceHover | null => {
        if (current?.pageNumber !== pageNumber) {
            const page = content.pages.find(page => page.pageNumber === pageNumber);
            current = {
                pageNumber,
                lines: areasOnPage(page?.lines ?? [], pageNumber),
                paragraphs: areasOnPage((content.paragraphs ?? []).map(({ span, field }) => ({ span, regions: field.regions })), pageNumber),
            };
        }
        const line = hit(current.lines, point);
        const paragraph = hit(current.paragraphs, point);
        return line || paragraph ? { line, paragraph } : null;
    };
}

export function indexMarkdownWords(content: CuContent, encoding: unknown, isAvailable: (page: number) => boolean) {
    if (content.markdown === undefined) return undefined;
    const decode = createEncodedSpanReader(content.markdown, encoding);
    if (!decode) return undefined;
    const words = content.pages.flatMap(page => !isAvailable(page.pageNumber) ? [] : (page.words ?? []).flatMap(word => {
        const range = word.span && decode(word.span);
        return range && word.region ? [{ ...range, region: word.region }] : [];
    })).sort((a, b) => a.start - b.start);
    if (!words.length) return undefined;
    const ends: number[] = [];
    for (const word of words) ends.push(Math.max(ends.at(-1) ?? 0, word.end));
    return (input: readonly TextRange[]): MarkdownSourceTarget => {
        const ranges = mergeTextRanges(input);
        const regions = new Set<CuRegion>();
        for (const range of ranges) {
            let start = 0, end = words.length;
            while (start < end) {
                const middle = Math.floor((start + end) / 2);
                if (ends[middle]! <= range.start) start = middle + 1;
                else end = middle;
            }
            for (let index = start; index < words.length; index++) {
                const word = words[index]!;
                if (word.start >= range.end) break;
                if (word.end > range.start) regions.add(word.region);
            }
        }
        return { content, regions: [...regions], ranges };
    };
}

export function sameMarkdownRanges(a: readonly TextRange[], b: readonly TextRange[]): boolean {
    return a.length === b.length && a.every((range, index) => range.start === b[index]?.start && range.end === b[index]?.end);
}

export function sameMarkdownSourceHover(a: MarkdownSourceHover | null, b: MarkdownSourceHover | null): boolean {
    return a === b || Boolean(a && b && a.line === b.line && a.paragraph === b.paragraph);
}

export interface MarkdownSourceNavigation {
    pageNumber: number;
    preview: MarkdownSourceTarget | null;
    pinned: MarkdownSourceTarget | null;
    sourceHover: TextRange | undefined;
    offscreen: boolean | null;
    find: ((ranges: readonly TextRange[]) => MarkdownSourceTarget | null) | undefined;
    onPreview: (target: MarkdownSourceTarget | null) => void;
    onPin: (target: MarkdownSourceTarget) => void;
    onLocate: (target: MarkdownSourceTarget) => void;
    onClear: () => void;
}
