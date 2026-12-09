import type { Element, Root, RootContent, Text } from "hast";
import type { Literal } from "mdast";
import { decodeHTMLStrict } from "entities";
import { ParseError, renderToString } from "katex";
import rehypeRaw from "rehype-raw";
import { defaultHandlers } from "remark-rehype";
import { unified } from "unified";
import type { Plugin } from "unified";
import { MARKDOWN_LATEX_ATTRIBUTE, markdownSourceRanges, sliceTextRuns } from "./model";
import type { MarkdownSourceBlock } from "./model";

const maxInlineLength = 1024;
const mathMarkup = unified().use(rehypeRaw);
const literalElements = new Set(["code", "pre", "kbd", "samp"]);

interface InlineMath extends Literal { type: "cuInlineMath" }

declare module "mdast" {
    interface PhrasingContentMap { cuInlineMath: InlineMath }
    interface RootContentMap { cuInlineMath: InlineMath }
}

declare module "micromark-util-types" {
    interface TokenTypeMap { cuInlineMath: "cuInlineMath" }
}

export const remarkInlineMath: Plugin<[string]> = function (markdown) {
    if (!markdown.includes("$")) return;
    const extensions = this.data("micromarkExtensions") ?? [];
    extensions.push({
        text: { 36: { tokenize(effects, ok, nok) {
            const sourceOffset = () => this.now().offset;
            let end: number;
            return start;
            function start(code: number | null) {
                const closing = closingDollar(markdown, sourceOffset());
                if (closing === undefined) return nok(code);
                end = closing;
                effects.enter("cuInlineMath");
                return inside(code);
            }
            function inside(code: number | null) {
                if (code === null) return nok(code);
                const offset = sourceOffset();
                effects.consume(code);
                if (offset !== end) return inside;
                effects.exit("cuInlineMath");
                return ok;
            }
        } } },
    });
    this.data("micromarkExtensions", extensions);
    const handlers = this.data("fromMarkdownExtensions") ?? [];
    handlers.push({
        enter: { cuInlineMath(token) { this.enter({ type: "cuInlineMath", value: this.sliceSerialize(token) }, token); } },
        exit: { cuInlineMath(token) { this.exit(token); } },
    });
    this.data("fromMarkdownExtensions", handlers);
};

export const inlineMathHandlers = {
    cuInlineMath(state: Parameters<typeof defaultHandlers.text>[0], node: InlineMath): Text {
        const text: Text = { type: "text", value: node.value };
        state.patch(node, text);
        return text;
    },
};

function renderMath(tex: string): Element | undefined {
    let html: string;
    try {
        html = renderToString(tex, { output: "mathml", trust: false, strict: "error", maxExpand: 100, maxSize: 10 });
    } catch (error) {
        if (error instanceof ParseError) return undefined;
        throw error;
    }
    const tree = mathMarkup.runSync({ type: "root", children: [{ type: "raw", value: html }] });
    const wrapper = tree.children[0];
    const math = wrapper?.type === "element" ? wrapper.children[0] : undefined;
    const semantics = math?.type === "element" ? math.children[0] : undefined;
    if (math?.type !== "element" || math.tagName !== "math" || semantics?.type !== "element" || semantics.tagName !== "semantics") {
        throw new Error("The inline LaTeX renderer returned unexpected MathML.");
    }
    // The TeX annotation duplicates the displayed expression in text search and selection.
    math.children = semantics.children.filter(child => child.type !== "element" || child.tagName !== "annotation");
    math.properties[MARKDOWN_LATEX_ATTRIBUTE] = `$${tex}$`;
    delete math.position;
    return math;
}

function mapMath(node: Element, start: number, end: number, block: MarkdownSourceBlock): void {
    for (const child of node.children) {
        if (child.type === "text" && child.value.length) child.data = {
            cuSourceRuns: [[0, child.value.length, start, end, true]], cuSourceBlock: block,
        };
        else if (child.type === "element") mapMath(child, start, end, block);
    }
}

function literalSlice(node: Text, start: number, end: number): Text {
    const data = { ...node.data };
    if (data.cuSourceRuns) data.cuSourceRuns = sliceTextRuns(data.cuSourceRuns, start, end);
    if (data.cuSoftBreaks) data.cuSoftBreaks = data.cuSoftBreaks
        .filter(([offset]) => offset >= start && offset < end).map(([offset, length]) => [offset - start, length]);
    return { ...node, data, value: node.value.slice(start, end) };
}

function escaped(markdown: string, offset: number): boolean {
    let start = offset;
    while (markdown[start - 1] === "\\") start--;
    return (offset - start) % 2 !== 0;
}

function closingDollar(markdown: string, start: number): number | undefined {
    const first = markdown[start + 1];
    if (!first || /[\s$]/.test(first) || markdown[start - 1] === "$" || escaped(markdown, start)) return undefined;
    for (let end = start + 1; end <= start + maxInlineLength + 1 && end < markdown.length; end++) {
        const char = markdown[end];
        if (char === "\r" || char === "\n") return undefined;
        if (char !== "$" || escaped(markdown, end)) continue;
        // A closing dollar cannot be followed by a digit, so ordinary amounts do not pair with each other.
        if (end > start + 1 && !/\s/.test(markdown[end - 1]!) && !/[\d$]/.test(markdown[end + 1] ?? "")) return end;
        return undefined;
    }
    return undefined;
}

function renderText(node: Text, markdown: string): (Text | Element)[] {
    const { value, data } = node;
    const runs = data?.cuSourceRuns, block = data?.cuSourceBlock;
    if (!runs || !block || !value.includes("$")) return [node];
    const pieces: (Text | Element)[] = [];
    let cursor = 0, opened: { index: number; source: number; closing: number } | undefined;
    for (const { 0: dollars, index } of value.matchAll(/\$+/g)) {
        if (dollars.length !== 1) { opened = undefined; continue; }
        const [span] = markdownSourceRanges(runs, index, index + 1);
        if (!span || span.end !== span.start + 1 || markdown[span.start] !== "$" || escaped(markdown, span.start)) continue;
        if (opened && span.start === opened.closing) {
            const math = renderMath(decodeHTMLStrict(markdown.slice(opened.source + 1, span.start)));
            if (opened.index > cursor) pieces.push(literalSlice(node, cursor, opened.index));
            if (math) {
                mapMath(math, opened.source, span.end, block);
                pieces.push(math);
            } else {
                pieces.push({ type: "element", tagName: "span", properties: { title: "Inline LaTeX could not be rendered." },
                    children: [literalSlice(node, opened.index, index + 1)] });
            }
            cursor = index + 1;
            opened = undefined;
            continue;
        }
        const closing = closingDollar(markdown, span.start);
        opened = closing !== undefined ? { index, source: span.start, closing } : undefined;
    }
    if (!pieces.length) return [node];
    if (cursor < value.length) pieces.push(literalSlice(node, cursor, value.length));
    return pieces;
}

export function renderInlineMath(root: Root, markdown: string): void {
    if (!markdown.includes("$")) return;
    const walk = <T extends RootContent>(siblings: T[]): (T | Element | Text)[] => siblings.flatMap<T | Element | Text>(node => {
        if (node.type === "text") return renderText(node, markdown);
        if (node.type === "element" && !literalElements.has(node.tagName)) node.children = walk(node.children);
        return [node];
    });
    root.children = walk(root.children);
}
