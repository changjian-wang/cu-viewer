import { availableRegionPages, sourceBoundingPolygon, sourceWordEnvelopes } from "../source/sourceOverlays";
import { createSpanSlicer, readJsonSpan } from "./jsonSpans";
import { isJsonContainer } from "./jsonTree";
import { parseSource } from "./parseCuResult";
import type { TextRange } from "./textSearch";
import type { CuContent, CuParseIssue, CuPoint, CuRegion, CuTextSpan } from "./types";

type JsonSpanGroup = CuRegion & { entryIndex: number };

export interface JsonSourceTarget {
    mode: "source" | "descendants" | "span";
    path: string;
    content: CuContent;
    regions: readonly CuRegion[];
    spanGroups?: readonly JsonSpanGroup[];
    notice?: string;
}

export function resolveJsonSource(path: string, value: unknown, contents: readonly CuContent[]): {
    target: JsonSourceTarget | null;
    warnings: string[];
} | undefined {
    const match = /^\/(?:result\/)?contents\/(0|[1-9]\d*)\//.exec(path);
    if (!match || !path.endsWith("/source")) return undefined;
    const content = contents[Number(match[1])];
    if (!content) return { target: null, warnings: ["Source geometry is unavailable for this content."] };
    const issues: CuParseIssue[] = [];
    const { regions } = parseSource(value, content, path, issues);
    return {
        target: regions.length ? { mode: "source", path, content, regions } : null,
        warnings: issues.length ? [...new Set(issues.map(issue => issue.message))] :
            regions.length ? [] : ["No source regions were returned."],
    };
}

export interface JsonDescendantSourceIndex {
    sources: readonly { regions: readonly CuRegion[]; invalid: boolean }[];
    ranges: WeakMap<object, TextRange>;
}

export async function indexJsonDescendantSources(
    value: object, content: CuContent, signal: AbortSignal,
): Promise<JsonDescendantSourceIndex> {
    signal.throwIfAborted();
    const sources: { regions: CuRegion[]; invalid: boolean }[] = [];
    const ranges = new WeakMap<object, TextRange>();
    const pages = new Map(content.pages.map(page => [page.pageNumber, page]));
    const uniqueRegions = new Map<string, CuRegion>();
    const add = (value: unknown): void => {
        const issues: CuParseIssue[] = [];
        const regions = parseSource(value, content, content.id, issues, pages).regions.map(region => {
            const key = `${region.pageNumber}:${region.polygon.map(point => `${point.x},${point.y}`).join(";")}`;
            const existing = uniqueRegions.get(key);
            if (existing) return existing;
            uniqueRegions.set(key, region);
            return region;
        });
        sources.push({ regions, invalid: issues.length > 0 });
    };
    const frame = (node: object) => {
        const keys = Array.isArray(node) ? null : Object.keys(node);
        return { node, keys, count: keys?.length ?? (Array.isArray(node) ? node.length : 0), cursor: 0, start: sources.length };
    };
    const stack = [frame(value)];
    let visited = 0, deadline = performance.now() + 8;
    // A branch refers to a range of prevalidated sources, not a copy of its descendants.
    while (stack.length) {
        const current = stack.at(-1)!;
        if (current.cursor >= current.count) {
            if (current.start < sources.length) ranges.set(current.node, { start: current.start, end: sources.length });
            stack.pop();
        } else {
            const key = current.keys ? current.keys[current.cursor]! : String(current.cursor);
            current.cursor++;
            const child: unknown = Reflect.get(current.node, key);
            if (key === "source" && child !== null && child !== undefined) add(child);
            if (isJsonContainer(child)) stack.push(frame(child));
        }
        if (++visited % 128 === 0 && performance.now() >= deadline) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal.throwIfAborted();
            deadline = performance.now() + 8;
        }
    }
    return { sources, ranges };
}

export function locateDescendantSources(index: JsonDescendantSourceIndex, node: object, content: CuContent, path: string): JsonSourceTarget {
    const range = index.ranges.get(node);
    if (!range) throw new Error("The JSON node has no indexed descendant sources.");
    const regions = new Set<CuRegion>();
    let invalid = false;
    for (let offset = range.start; offset < range.end; offset++) {
        const source = index.sources[offset]!;
        for (const region of source.regions) regions.add(region);
        invalid ||= source.invalid;
    }
    const notice = regions.size === 0 ? "No valid descendant source regions were returned." :
        invalid ? "Some descendant source regions could not be located." : undefined;
    return { mode: "descendants", path, content, regions: [...regions], ...(notice ? { notice } : {}) };
}

function hasSpans(node: unknown): boolean {
    return isJsonContainer(node) && !Array.isArray(node) && (Object.hasOwn(node, "span") || Object.hasOwn(node, "spans"));
}

export function isSpanLocateTarget(node: object, relativePath: string, version: unknown): boolean {
    const match = /^\/(sections|styles)(?:\/(0|[1-9]\d*))?$/.exec(relativePath);
    if (!match || (match[1] === "styles" && version !== "2027-01-01")) return false;
    return match[2] === undefined ? Array.isArray(node) && node.some(hasSpans) : hasSpans(node);
}

function overlappingRange(ranges: readonly TextRange[], span: CuTextSpan | undefined): TextRange | undefined {
    if (!span?.length) return undefined;
    let start = 0, end = ranges.length;
    while (start < end) {
        const middle = Math.floor((start + end) / 2);
        if (ranges[middle]!.end <= span.offset) start = middle + 1;
        else end = middle;
    }
    const range = ranges[start];
    return range && range.start < span.offset + span.length ? range : undefined;
}

function mergeSpanRanges(ranges: readonly TextRange[]): TextRange[] {
    const merged: TextRange[] = [];
    for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
        const previous = merged.at(-1);
        if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
        else merged.push({ ...range });
    }
    return merged;
}

function spanRanges(node: unknown, slice: ReturnType<typeof createSpanSlicer> | undefined) {
    if (!isJsonContainer(node) || Array.isArray(node)) return { ranges: [], invalid: true };
    const spans: unknown = Reflect.get(node, "spans");
    const list: readonly unknown[] = Array.isArray(spans) ? spans : [];
    const candidates = [...list];
    if (Object.hasOwn(node, "span")) candidates.push(Reflect.get(node, "span"));
    let invalid = Object.hasOwn(node, "spans") && !Array.isArray(spans);
    const ranges = candidates.flatMap(candidate => {
        const span = readJsonSpan(candidate);
        if (!span?.length) { invalid = true; return []; }
        try {
            slice?.(span.offset, span.length);
        } catch (error) {
            if (!(error instanceof RangeError)) throw error;
            invalid = true;
            return [];
        }
        return [{ start: span.offset, end: span.offset + span.length }];
    });
    return { ranges: mergeSpanRanges(ranges), invalid };
}

function spanGroupRegions(content: CuContent, entries: readonly (readonly TextRange[])[]): JsonSpanGroup[] {
    const words = content.pages.flatMap(page => (page.words ?? []).flatMap(word => word.region && word.span?.length ? [{
        start: word.span.offset, end: word.span.offset + word.span.length, region: word.region,
    }] : [])).sort((a, b) => a.start - b.start);
    // Prefix maxima also find overlapping words whose ends are not sorted.
    const ends: number[] = [];
    for (const word of words) ends.push(Math.max(ends.at(-1) ?? 0, word.end));
    return entries.flatMap((ranges, entryIndex) => {
        const pages = new Map<number, CuPoint[]>();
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
                if (word.end <= range.start) continue;
                const points = pages.get(word.region.pageNumber);
                if (points) points.push(...word.region.polygon);
                else pages.set(word.region.pageNumber, [...word.region.polygon]);
            }
        }
        return [...pages].map(([pageNumber, points]) => ({ entryIndex, pageNumber, polygon: sourceBoundingPolygon(points) }));
    });
}

export function locateSpanSources(node: object, content: CuContent, path: string, encoding: unknown): JsonSourceTarget {
    const slice = content.markdown === undefined ? undefined : createSpanSlicer(content.markdown, encoding);
    const array = Array.isArray(node);
    const members: readonly unknown[] = array ? node : [node];
    const entries = members.map(member => spanRanges(member, slice));
    const merged = array ? mergeSpanRanges(entries.flatMap(entry => entry.ranges)) : entries[0]!.ranges;
    const regions = merged.length ? content.pages.flatMap(page => {
        const matches: (CuRegion | undefined)[] = [];
        let previous: TextRange | undefined;
        for (const word of page.words ?? []) {
            const range = overlappingRange(merged, word.span);
            if (range && previous && range !== previous) matches.push(undefined);
            matches.push(range ? word.region : undefined);
            previous = range;
        }
        return sourceWordEnvelopes(matches);
    }) : [];
    const spanGroups = array && regions.length ? spanGroupRegions(content, entries.map(entry => entry.ranges)) : undefined;
    const incomplete = entries.some(entry => entry.invalid) ||
        (spanGroups && new Set(spanGroups.map(group => group.entryIndex)).size < entries.length);
    const notice = !merged.length ? "No valid spans were returned for this entry." :
        !regions.length ? "No matching words with source regions were found." :
            incomplete ? "Some spans could not be located." : undefined;
    return { mode: "span", path, content, regions, ...(spanGroups ? { spanGroups } : {}), ...(notice ? { notice } : {}) };
}

export function jsonLocationNotice(target: JsonSourceTarget | null, page: number, isAvailable: (page: number) => boolean): string {
    if (!target || target.mode === "source") return "";
    const pages = availableRegionPages(target.regions, isAvailable);
    const later = pages.find(number => number > page);
    const earlier = pages.filter(number => number < page).at(-1);
    const messages = target.notice ? [target.notice] : [];
    if (target.regions.length && !pages.length) messages.push("The highlighted pages are not present in the loaded source.");
    if (pages.length && !pages.includes(page)) messages.push(`No highlights on page ${page}.`);
    if (later !== undefined) messages.push(`${target.mode === "span" ? "Highlight continues" : "More highlights"} on page ${later}.`);
    else if (earlier !== undefined) messages.push(`Highlights are also on page ${earlier}.`);
    return messages.join(" ");
}
