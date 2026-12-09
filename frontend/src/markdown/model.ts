import type { Element, Text } from "hast";
import type { TextRange } from "../model/textSearch";

declare module "hast" {
    interface ElementData {
        cuMarkdownTable?: string;
        cuMarkdownFlow?: string;
        cuMarkdownFigure?: string;
        cuListOrdinal?: number;
        cuSourceRuns?: readonly MarkdownTextRun[];
        cuSourceBlock?: MarkdownSourceBlock;
        cuSearchSlice?: readonly [text: number, offset: number];
        cuSearchContinuedBefore?: boolean;
        cuSearchContinuedAfter?: boolean;
    }
    interface TextData {
        cuSourceRuns?: readonly MarkdownTextRun[];
        cuSourceBlock?: MarkdownSourceBlock;
        cuSearchText?: number;
    }
}

export type MarkdownNode = Element | Text;
export type MarkdownTextRun = readonly [renderedStart: number, renderedEnd: number, sourceStart: number, sourceEnd: number, atomic?: true];
export interface MarkdownSourceBlock {
    ranges: readonly TextRange[];
    breaks: readonly TextRange[];
}

function sliceRun(run: MarkdownTextRun, start: number, end: number): MarkdownTextRun {
    const [from, , first, last, atomic] = run;
    return atomic ? [start, end, first, last, true] : [start, end, first + start - from, first + end - from];
}

function intersectTextRuns(runs: readonly MarkdownTextRun[], start: number, end: number): MarkdownTextRun[] {
    let first = 0, last = runs.length;
    while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (runs[middle]![1] <= start) first = middle + 1; else last = middle;
    }
    const result: MarkdownTextRun[] = [];
    for (let index = first; index < runs.length; index++) {
        const run = runs[index]!;
        if (run[0] >= end) break;
        const from = Math.max(run[0], start), to = Math.min(run[1], end);
        if (from < to) result.push(sliceRun(run, from, to));
    }
    return result;
}

export function sliceTextRuns(runs: readonly MarkdownTextRun[], start: number, end: number): MarkdownTextRun[] {
    return intersectTextRuns(runs, start, end).map(([from, to, first, last, atomic]) =>
        atomic ? [from - start, to - start, first, last, true] : [from - start, to - start, first, last]);
}

export function markdownSourceRanges(runs: readonly MarkdownTextRun[], start: number, end: number): TextRange[] {
    return intersectTextRuns(runs, start, end).map(([, , first, last]) => ({ start: first, end: last }));
}

export const MARKDOWN_STATIC_CHARACTERS = 50_000;
export const MARKDOWN_STATIC_NODES = 3_000;
export const MARKDOWN_FRAGMENT_CHARACTERS = 4_096;
export const MARKDOWN_FRAGMENT_NODES = 256;
export const MARKDOWN_LATEX_ATTRIBUTE = "data-cu-markdown-latex";

export interface MarkdownBlockIndex {
    readonly id: string;
    readonly characters: number;
    readonly nodes: number;
    readonly estimate: number;
    readonly continuedBefore: boolean;
    readonly continuedAfter: boolean;
}

export interface MarkdownFlowIndex {
    readonly id: string;
    readonly virtual: boolean;
    readonly blocks: readonly MarkdownBlockIndex[];
}

export interface MarkdownPageIndex extends MarkdownFlowIndex {
    readonly rawStart: number;
    readonly rawEnd: number;
}

export interface MarkdownDocumentIndex {
    readonly pages: readonly MarkdownPageIndex[];
}

export interface MarkdownBlock {
    readonly id: string;
    readonly nodes: readonly MarkdownNode[];
}

export interface MarkdownTableIndex {
    readonly id: string;
    readonly rows: number;
    readonly headers: number;
    readonly columns: readonly number[];
    readonly captionFlow: string | null;
    readonly continued: boolean;
}

export interface MarkdownCell {
    readonly id: string;
    readonly row: number;
    readonly column: number;
    readonly rowSpan: number;
    readonly columnSpan: number;
    readonly node: Element;
}

export interface MarkdownTableRange {
    readonly rowStart: number;
    readonly rowEnd: number;
    readonly columnStart: number;
    readonly columnEnd: number;
}

export interface MarkdownTableWindow extends MarkdownTableRange {
    readonly id: string;
    readonly headers: readonly MarkdownCell[];
    readonly cells: readonly MarkdownCell[];
}

export interface MarkdownSearchTable {
    readonly id: string;
    readonly part: "body" | "header" | "caption";
    readonly row: number | null;
    readonly column: number;
}

export interface MarkdownRevealTarget {
    readonly page: number;
    readonly block: number;
    readonly tables: readonly MarkdownSearchTable[];
    readonly cell?: { readonly id: string; readonly block: number };
}

export interface MarkdownSearchTarget extends MarkdownRevealTarget {
    readonly text: number;
    readonly offset: number;
}

export interface MarkdownSearchMatch {
    readonly start: number;
    readonly target: MarkdownSearchTarget;
    readonly ranges: readonly TextRange[];
}

export interface MarkdownSearchResult {
    readonly count: number;
    readonly match: MarkdownSearchMatch | null;
}

export type MarkdownSearchWindow = readonly { readonly text: number; readonly start: number; readonly length: number; readonly matchStart: number }[];

export type MarkdownRequest =
    | { readonly type: "parse"; readonly document: number; readonly markdown: string; readonly page: number }
    | { readonly type: "blocks"; readonly document: number; readonly request: number; readonly ids: readonly string[] }
    | { readonly type: "flow"; readonly document: number; readonly request: number; readonly id: string }
    | { readonly type: "table"; readonly document: number; readonly request: number; readonly id: string }
    | { readonly type: "rows"; readonly document: number; readonly request: number; readonly id: string; readonly range: MarkdownTableRange }
    | { readonly type: "search"; readonly document: number; readonly request: number; readonly query: string; readonly ordinal: number }
    | { readonly type: "searchWindow"; readonly document: number; readonly request: number; readonly query: string; readonly ids: readonly number[] }
    | { readonly type: "sourceTarget"; readonly document: number; readonly request: number; readonly page: number; readonly range: TextRange }
    | { readonly type: "cancel"; readonly document: number; readonly request: number };

export type MarkdownResponse =
    | { readonly type: "ready"; readonly document: number; readonly index: MarkdownDocumentIndex; readonly blocks: readonly MarkdownBlock[] }
    | { readonly type: "blocks"; readonly document: number; readonly request: number; readonly blocks: readonly MarkdownBlock[] }
    | { readonly type: "flow"; readonly document: number; readonly request: number; readonly flow: MarkdownFlowIndex }
    | { readonly type: "table"; readonly document: number; readonly request: number; readonly table: MarkdownTableIndex }
    | { readonly type: "rows"; readonly document: number; readonly request: number; readonly window: MarkdownTableWindow }
    | { readonly type: "search"; readonly document: number; readonly request: number; readonly result: MarkdownSearchResult }
    | { readonly type: "searchWindow"; readonly document: number; readonly request: number; readonly matches: MarkdownSearchWindow }
    | { readonly type: "sourceTarget"; readonly document: number; readonly request: number; readonly target: MarkdownRevealTarget | null }
    | { readonly type: "error"; readonly document: number; readonly request?: number; readonly message: string };

export function markdownReference(node: Element | undefined, name: "cuMarkdownTable" | "cuMarkdownFlow" | "cuMarkdownFigure"): string | undefined {
    const value = node?.data?.[name];
    return typeof value === "string" ? value : undefined;
}

export function textBoundary(value: string, offset: number): number {
    const before = value.charCodeAt(offset - 1), after = value.charCodeAt(offset);
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? offset - 1 : offset;
}
