import { createEncodedSpanReader } from "./jsonSpans";
import type { SourceLocationTarget } from "./jsonSources";
import { mergeTextRanges } from "./textSearch";
import type { TextRange } from "./textSearch";
import type { CuContent, CuRegion } from "./types";

export interface MarkdownSourceTarget extends SourceLocationTarget {
    ranges: readonly TextRange[];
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

export interface MarkdownSourceNavigation {
    pageNumber: number;
    preview: MarkdownSourceTarget | null;
    pinned: MarkdownSourceTarget | null;
    offscreen: boolean | null;
    find: (ranges: readonly TextRange[]) => MarkdownSourceTarget | null;
    onPreview: (target: MarkdownSourceTarget | null) => void;
    onPin: (target: MarkdownSourceTarget) => void;
    onLocate: (target: MarkdownSourceTarget) => void;
    onClear: () => void;
}
