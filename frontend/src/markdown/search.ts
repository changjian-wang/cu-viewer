import { indexedTextMatch, indexLiteralText, mergeTextRanges, visibleTextMatches } from "../model/textSearch";
import type { TextRange, TextSearchIndex } from "../model/textSearch";
import { markdownSourceRanges } from "./model";
import type {
    MarkdownNode, MarkdownRevealTarget, MarkdownSearchMatch, MarkdownSearchResult, MarkdownSearchTarget, MarkdownSearchWindow, MarkdownTextRun,
} from "./model";

type Location = MarkdownRevealTarget;
type SearchText = Extract<MarkdownNode, { type: "text" }>;
type Segment = { text: SearchText; target: Omit<MarkdownSearchTarget, "offset">; start: number; end: number;
    shifts: readonly { at: number; delta: number; kept: boolean }[] };
type IndexedSearch = { query: string; index: TextSearchIndex };

const blockTags = new Set(["address", "article", "aside", "blockquote", "caption", "dd", "details", "div", "dl", "dt",
    "figcaption", "figure", "footer", "header", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "main", "nav", "ol",
    "p", "pre", "section", "summary", "table", "tbody", "td", "th", "thead", "tfoot", "tr", "ul"]);

function segmentAt(segments: readonly Segment[], offset: number): number {
    let low = 0, high = segments.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (segments[middle]!.end <= offset) low = middle + 1; else high = middle;
    }
    return low;
}

export class MarkdownSearchCorpus {
    private readonly parts: string[] = [];
    private readonly segments: Segment[] = [];
    private readonly knownText = new WeakSet<SearchText>();
    private readonly sourceLocations = new Map<number, { first: number; end: number; repeated: { text: SearchText; target: Location }[] }>();
    private length = 0;
    private separator: "\n" | undefined;
    private whitespace = false;
    private text: string | undefined;
    private indexed: IndexedSearch | undefined;
    private windowQuery: IndexedSearch | undefined;
    private readonly windows = new Map<number, MarkdownSearchWindow>();
    private windowSize = 0;

    boundary(): void { this.separator = "\n"; }

    add(nodes: readonly MarkdownNode[], location: Location,
        nested: (node: Extract<MarkdownNode, { type: "element" }>, location: Location) => boolean, literal = false): void {
        for (const node of nodes) {
            if (node.type === "text") {
                let page = this.sourceLocations.get(location.page);
                if (!page) {
                    page = { first: this.segments.length, end: this.segments.length, repeated: [] };
                    this.sourceLocations.set(location.page, page);
                }
                if (this.knownText.has(node)) {
                    if (node.data?.cuSourceRuns?.length) page.repeated.push({ text: node, target: location });
                    continue;
                }
                this.knownText.add(node);
                const value = node.value;
                if (!literal && /^[ \t\r\n\f]+$/.test(value) && this.separator) continue;
                if (!value.length) continue;
                if (this.separator && this.length) this.append(this.separator);
                if (this.separator) this.whitespace = false;
                this.separator = undefined;
                const start = this.length;
                const shifts: { at: number; delta: number; kept: boolean }[] = [];
                let skipped = 0, previous = 0;
                // Keep sparse boundary changes so normalized spaces still map to the rendered text.
                const normalized = literal ? value : value.replace(/[ \t\r\n\f]+/g, (spaces: string, offset: number) => {
                    const keep = offset > previous || !this.whitespace;
                    previous = offset + spaces.length;
                    const extra = spaces.length - Number(keep);
                    if (extra) {
                        const at = offset - skipped + Number(keep);
                        skipped += extra;
                        shifts.push({ at, delta: skipped, kept: keep });
                    }
                    return keep ? " " : "";
                });
                this.whitespace = !literal && /[ \t\r\n\f]$/.test(value);
                if (!normalized) continue;
                this.append(normalized);
                const id = this.segments.length;
                (node.data ??= {}).cuSearchText = id;
                this.segments.push({ text: node, start, end: this.length, target: { ...location, text: id }, shifts });
                page.end = this.segments.length;
            } else if (node.tagName === "br") {
                this.boundary();
            } else if (node.tagName === "img") {
                this.boundary();
            } else {
                const block = blockTags.has(node.tagName);
                if (block && !node.data?.cuSearchContinuedBefore) this.boundary();
                if (!nested(node, location)) this.add(node.children.filter((child): child is MarkdownNode =>
                    child.type === "text" || child.type === "element"), location, nested, literal || node.tagName === "pre");
                if (block && !node.data?.cuSearchContinuedAfter) this.boundary();
            }
        }
    }

    sourceTarget(page: number, range: TextRange): MarkdownRevealTarget | null {
        const entries = this.sourceLocations.get(page);
        if (!entries) return null;
        const overlaps = (text: SearchText): boolean => text.data?.cuSourceRuns?.some(([, , start, end]) =>
            start < range.end && end > range.start) ?? false;
        for (let index = entries.first; index < entries.end; index++) {
            const segment = this.segments[index]!;
            if (overlaps(segment.text)) {
                const { page, block, tables, cell } = segment.target;
                return { page, block, tables, ...(cell ? { cell } : {}) };
            }
        }
        // Repeated table headers have a location on each page but are only indexed once for text search.
        return entries.repeated.find(entry => overlaps(entry.text))?.target ?? null;
    }

    private append(value: string): void { this.parts.push(value); this.length += value.length; }

    private renderedText(): string {
        if (this.text === undefined) {
            this.text = this.parts.join("");
            this.parts.length = 0;
        }
        return this.text;
    }

    private match(range: TextRange): MarkdownSearchMatch {
        const ranges: TextRange[] = [];
        let target: MarkdownSearchTarget | undefined;
        for (let index = segmentAt(this.segments, range.start); index < this.segments.length; index++) {
            const segment = this.segments[index]!;
            if (segment.start >= range.end) break;
            const { start, end } = this.localRange(segment, range);
            target ??= { ...segment.target, offset: start };
            const runs: readonly MarkdownTextRun[] = segment.text.data?.cuSourceRuns ?? [];
            ranges.push(...markdownSourceRanges(runs, start, end));
        }
        if (!target) throw new Error("The Markdown match has no rendered text.");
        return { start: range.start, target, ranges: mergeTextRanges(ranges) };
    }

    private localRange(segment: Segment, range: TextRange): TextRange {
        const start = Math.max(0, range.start - segment.start), end = Math.min(segment.end, range.end) - segment.start;
        const shift = (offset: number, includeTrailingSpace = false): number => {
            let low = 0, high = segment.shifts.length;
            while (low < high) {
                const middle = Math.floor((low + high) / 2);
                if (segment.shifts[middle]!.at <= offset) low = middle + 1; else high = middle;
            }
            const next = segment.shifts[low];
            if (includeTrailingSpace && next?.kept && next.at === offset + 1) return next.delta;
            return segment.shifts[low - 1]?.delta ?? 0;
        };
        return { start: start + shift(start), end: end + shift(end - 1, true) };
    }

    async search(query: string, ordinal: number, signal: AbortSignal): Promise<MarkdownSearchResult> {
        signal.throwIfAborted();
        const text = this.renderedText();
        const previous = this.indexed;
        const search = previous?.query === query ? previous : { query, index: await indexLiteralText(text, query, signal) };
        signal.throwIfAborted();
        this.indexed = search;
        const { index } = search;
        return { count: index.count, match: index.count ? this.match(indexedTextMatch(text, index, ordinal)) : null };
    }

    visible(query: string, ids: readonly number[]): MarkdownSearchWindow {
        const search = this.indexed;
        if (!search || search.query !== query) throw new Error("The requested Markdown search is not indexed.");
        const text = this.renderedText();
        if (this.windowQuery !== search) { this.windowQuery = search; this.windows.clear(); this.windowSize = 0; }
        const visible = new Map<number, MarkdownSearchWindow>();
        const missing = [...new Set(ids)].sort((a, b) => a - b).flatMap(id => {
            const segment = this.segments[id], cached = this.windows.get(id);
            if (!segment) throw new Error("The requested Markdown text is unavailable.");
            if (cached) { visible.set(id, cached); return []; }
            return [segment];
        });
        // Scan adjacent text together rather than repeatedly searching the same gap from the last checkpoint.
        for (let start = 0; start < missing.length;) {
            let end = start + 1;
            while (end < missing.length && missing[end]!.start <= missing[end - 1]!.end + 128) end++;
            const ranges = visibleTextMatches(text, search.index, missing[start]!.start, missing[end - 1]!.end);
            let first = 0;
            for (; start < end; start++) {
                const segment = missing[start]!, id = segment.target.text, hits: MarkdownSearchWindow[number][] = [];
                while (ranges[first] && ranges[first]!.end <= segment.start) first++;
                for (let index = first; index < ranges.length && ranges[index]!.start < segment.end; index++) {
                    const range = ranges[index]!, { start, end } = this.localRange(segment, range);
                    hits.push({ text: id, start, length: end - start, matchStart: range.start });
                }
                visible.set(id, hits);
                if (hits.length > 4096) continue;
                while (this.windows.size >= 512 || this.windowSize + hits.length > 16_384) {
                    const oldest = this.windows.keys().next().value!;
                    this.windowSize -= this.windows.get(oldest)!.length;
                    this.windows.delete(oldest);
                }
                this.windows.set(id, hits);
                this.windowSize += hits.length;
            }
        }
        return ids.flatMap(id => visible.get(id) ?? []);
    }
}
