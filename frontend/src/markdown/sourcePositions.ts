import { DecodingMode, EntityDecoder, htmlDecodeTree } from "entities/decode";
import type { Element, Root, Text } from "hast";
import { defaultHandlers } from "remark-rehype";
import type { Plugin } from "unified";
import { mergeTextRanges } from "../model/textSearch";
import type { TextRange } from "../model/textSearch";
import { markdownSourceRanges } from "./model";
import type { MarkdownTextRun } from "./model";

type CodeKind = "codeFenced" | "codeIndented" | "codeText";

export interface MarkdownPositionHints {
    prefixes: Map<number, number>;
    fences: Map<number, TextRange>;
    code: Map<number, CodeKind>;
    html: TextRange[];
    hardEnds: Set<number>;
}

export const remarkSourcePositions: Plugin<[MarkdownPositionHints]> = function (hints) {
    const extensions = this.data("fromMarkdownExtensions") ?? [];
    extensions.push({
        beforeEnter(token) {
            const { type, start: { offset: start }, end: { offset: end } } = token;
            if (start === undefined || end === undefined || start >= end) return;
            if (type === "blockQuotePrefix" || type === "listItemIndent" || type === "linePrefix" ||
                type === "codeTextPadding" || type === "codeTextSequence") hints.prefixes.set(start, end);
            if (type === "codeFencedFence") {
                hints.fences.set(start, { start, end });
                hints.fences.set(end, { start, end });
            } else if (type === "codeFenced" || type === "codeIndented" || type === "codeText") hints.code.set(start, type);
            else if (type === "htmlFlow" || type === "htmlText") hints.html.push({ start, end });
        },
    });
    this.data("fromMarkdownExtensions", extensions);
};

export const sourcePositionHandlers = {
    break(state: Parameters<typeof defaultHandlers.break>[0], node: Parameters<typeof defaultHandlers.break>[1]) {
        const result = defaultHandlers.break(state, node);
        const line = result[1];
        if (line && node.position) line.position = { start: node.position.end, end: node.position.end };
        return result;
    },
    code(state: Parameters<typeof defaultHandlers.code>[0], node: Parameters<typeof defaultHandlers.code>[1]) {
        const result = defaultHandlers.code(state, node);
        const text = result.children[0]?.type === "element" ? result.children[0].children[0] : undefined;
        if (text) state.patch(node, text);
        return result;
    },
};

function position(node: Element | Text): TextRange | undefined {
    const start = node.position?.start.offset, end = node.position?.end.offset;
    return start === undefined || end === undefined ? undefined : { start, end };
}

function inRange(ranges: readonly TextRange[], offset: number): boolean {
    let start = 0, end = ranges.length;
    while (start < end) {
        const middle = Math.floor((start + end) / 2);
        if (ranges[middle]!.start <= offset) start = middle + 1; else end = middle;
    }
    return start > 0 && offset < ranges[start - 1]!.end;
}

function textMapper(markdown: string, hints: MarkdownPositionHints) {
    let entity = "";
    const decoder = new EntityDecoder(htmlDecodeTree, code => { entity += String.fromCodePoint(code); });
    return (node: Text, code: CodeKind | undefined): MarkdownTextRun[] | undefined => {
        const range = position(node);
        if (!range || !node.value || range.start >= range.end) return undefined;
        let { start, end } = range;
        const html = inRange(hints.html, start);
        const generatedBreak = !code && hints.hardEnds.has(start) && node.value.startsWith("\n");
        if (code === "codeFenced") {
            const opening = hints.fences.get(start), closing = hints.fences.get(end);
            if (!opening) return undefined;
            if (closing && closing !== opening) end = closing.start;
            start = opening.end;
            if (markdown[start] === "\r") start++;
            if (markdown[start] === "\n") start++;
        }
        const raw = markdown.slice(start, end), value = node.value;
        if (!generatedBreak && raw === value) return [[0, value.length, start, end]];
        // A source node that did not survive parsing with a verifiable mapping must not borrow another occurrence.
        const runs: MarkdownTextRun[] = [];
        let offset = 0, rendered = generatedBreak ? 1 : 0;
        while (offset < raw.length) {
            const source = start + offset;
            const prefix = html ? undefined : hints.prefixes.get(source);
            if (prefix !== undefined && prefix <= end) { offset = prefix - start; continue; }
            const char = raw[offset]!;
            let length = 1, decoded = char;
            if (char === "\r" || char === "\n") {
                length = char === "\r" && raw[offset + 1] === "\n" ? 2 : 1;
                decoded = code === "codeText" ? " " : html ? "\n" : raw.slice(offset, offset + length);
                if (!value.startsWith(decoded, rendered) && decoded !== "\n" && value[rendered] === "\n") decoded = "\n";
                if ((code === "codeFenced" || code === "codeIndented") && offset + length === raw.length &&
                    value.slice(rendered) === "\n") break;
            } else if (!code && char === "&") {
                entity = "";
                decoder.startEntity(html ? DecodingMode.Legacy : DecodingMode.Strict);
                const consumed = decoder.write(raw, offset + 1);
                const size = consumed < 0 ? decoder.end() : consumed;
                if (size > 0) { decoded = entity; length = size; }
            } else if (!code && !html && char === "\\" && /^[!-/:-@[-`{-~]$/.test(raw[offset + 1] ?? "")) {
                length = 2;
                decoded = raw[offset + 1]!;
            }
            if (!value.startsWith(decoded, rendered)) {
                // remark trims horizontal whitespace around rendered line endings.
                if (!html && !code && /^[ \t]+$/.test(decoded)) { offset += length; continue; }
                return undefined;
            }
            const next = rendered + decoded.length, previous = runs.at(-1);
            if (previous && !previous[4] && decoded.length === length && previous[3] === source) {
                runs[runs.length - 1] = [previous[0], next, previous[2], source + length];
            } else if (decoded.length) runs.push(decoded.length === length ? [rendered, next, source, source + length] :
                [rendered, next, source, source + length, true]);
            rendered = next;
            offset += length;
        }
        if (rendered === value.length || ((code === "codeFenced" || code === "codeIndented") && value.slice(rendered) === "\n")) {
            return runs.length ? runs : undefined;
        }
        return undefined;
    };
}

interface Block {
    leaves: Text[];
    ranges: TextRange[];
    breaks: TextRange[];
}

const blockTags = new Set(["p", "li", "blockquote", "div", "section", "article", "pre", "td", "th", "caption",
    "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6"]);
const blockBoundaries = new Set([...blockTags, "ul", "ol", "dl", "table", "figure", "hr"]);

export function attachSourcePositions(root: Root, markdown: string, hints: MarkdownPositionHints): void {
    hints.html.sort((a, b) => a.start - b.start);
    const mapText = textMapper(markdown, hints);
    const blocks: Block[] = [];
    const block = (): Block => {
        const value = { leaves: [], ranges: [], breaks: [] };
        blocks.push(value);
        return value;
    };
    const walk = (node: Element | Text, current: Block, literal: boolean, code?: CodeKind): void => {
        if (node.type === "element") {
            const range = position(node);
            if (node.tagName === "br" && range) {
                current.breaks.push(range);
                if (markdown[range.start] !== "<") hints.hardEnds.add(range.end);
            }
            const nested = blockTags.has(node.tagName) ? block() : current;
            const codeKind = node.tagName === "code" && range ? hints.code.get(range.start) : code;
            let flow = nested;
            for (const child of node.children) {
                if (child.type !== "element" && child.type !== "text") continue;
                const boundary = child.type === "element" && blockBoundaries.has(child.tagName);
                walk(child, flow, literal || node.tagName === "pre", codeKind);
                if (boundary && flow.leaves.length && nested !== current) flow = block();
            }
            return;
        }
        if (!node.value.trim() && !node.data?.cuSoftBreaks?.length) return;
        const runs = mapText(node, code);
        if (!runs?.length) return;
        for (const [, , start, end] of runs) current.ranges.push({ start, end });
        (node.data ??= {}).cuSourceRuns = runs;
        current.leaves.push(node);
        for (const [start, length] of node.data.cuSoftBreaks ?? []) {
            current.breaks.push(...markdownSourceRanges(runs, start, start + length));
        }
        if (literal) for (const ending of node.value.matchAll(/\r\n?|\n/g)) {
            current.breaks.push(...markdownSourceRanges(runs, ending.index, ending.index + ending[0].length));
        }
    };
    for (const child of root.children) {
        if (child.type === "element" || child.type === "text") walk(child, block(), false);
    }
    for (const { leaves, ranges, breaks } of blocks) {
        if (!leaves.length) continue;
        const merged = mergeTextRanges(ranges);
        const start = merged[0]!.start, end = merged.at(-1)!.end;
        const span = { ranges: merged, breaks: mergeTextRanges(breaks.filter(line => line.start > start && line.end < end)) };
        for (const node of leaves) node.data!.cuSourceBlock = span;
    }
}
