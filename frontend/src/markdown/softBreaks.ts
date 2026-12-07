import type { Root, RootContent, Text as HastText } from "hast";
import type { PhrasingContent, Text } from "mdast";
import { defaultHandlers } from "remark-rehype";
import type { Plugin } from "unified";

type Position = NonNullable<Text["position"]>;
type SoftBreak = readonly [start: number, length: number];
type Hint = { start: number; value: string; position: Position };
const transportTag = "cu-internal-soft-break";

export const softBreakHandlers = {
    text(state: Parameters<typeof defaultHandlers.text>[0], node: Text) {
        const result = defaultHandlers.text(state, node);
        if (result.type === "element" && result.tagName === transportTag) state.patch(node, result);
        return result;
    },
};

declare module "hast" {
    interface TextData {
        cuSoftBreaks?: SoftBreak[];
    }
}

function splitText(node: PhrasingContent, hints: readonly Hint[], offsets: Set<number>): PhrasingContent[] {
    if (node.type !== "text" || !node.position) return [node];
    const parts: Text[] = [];
    let start = 0, sourceStart = node.position.start;
    for (const hint of hints) {
        const offset = hint.position.start.offset;
        if (offset === undefined || hint.start < start || (hint.start === 0 && node.position.start.offset !== offset) ||
            node.value.slice(hint.start, hint.start + hint.value.length) !== hint.value) continue;
        const before = node.value.slice(start, hint.start);
        // Match remark-rehype's trimming on both sides of a line ending now split into its own node.
        const value = (start ? before.replace(/^[ \t]+/, "") : before).replace(/[ \t]+$/, "");
        if (value) parts.push({ type: "text", value, position: { start: sourceStart, end: hint.position.start } });
        parts.push({ type: "text", value: hint.value, position: hint.position, data: { hName: transportTag } });
        offsets.add(offset);
        start = hint.start + hint.value.length;
        sourceStart = hint.position.end;
    }
    if (!start) return [node];
    const tail = node.value.slice(start).replace(/^[ \t]+/, "");
    if (tail) parts.push({ type: "text", value: tail, position: { start: sourceStart, end: node.position.end } });
    return parts;
}

export const remarkSoftBreaks: Plugin<[Set<number>]> = function (offsets) {
    const hints = new Map<PhrasingContent[], Map<number, Hint[]>>();
    const extensions = this.data("fromMarkdownExtensions") ?? [];
    extensions.push({
        enter: {
            lineEnding(token) {
                const parent = this.stack.at(-1);
                if (!parent || (parent.type !== "paragraph" && parent.type !== "strong" &&
                    parent.type !== "emphasis" && parent.type !== "delete" && parent.type !== "link" &&
                    parent.type !== "linkReference") || !this.stack.some(node => node.type === "paragraph")) return;
                const last = parent.children.at(-1);
                if (last?.type === "break") return;
                // Observe the tokenizer before it appends the newline to text, including after an inline element.
                const index = last?.type === "text" ? parent.children.length - 1 : parent.children.length;
                const groups = hints.get(parent.children) ?? new Map<number, Hint[]>();
                if (!hints.has(parent.children)) hints.set(parent.children, groups);
                const entries = groups.get(index) ?? [];
                if (!groups.has(index)) groups.set(index, entries);
                const point = ({ line, column, offset }: Position["start"]) => ({ line, column, offset });
                entries.push({ start: last?.type === "text" ? last.value.length : 0,
                    value: this.sliceSerialize(token), position: { start: point(token.start), end: point(token.end) } });
            },
        },
        transforms: [tree => {
            for (const [siblings, groups] of hints) {
                const next = siblings.flatMap((node, index) => {
                    const entries = groups.get(index);
                    return entries ? splitText(node, entries, offsets) : [node];
                });
                siblings.length = 0;
                for (const child of next) siblings.push(child);
            }
            hints.clear();
            return tree;
        }],
    });
    this.data("fromMarkdownExtensions", extensions);
};

export function annotateSoftBreaks(root: Root, offsets: ReadonlySet<number>): void {
    if (!offsets.size) return;
    function fold<T extends RootContent>(children: T[], literal: boolean): (T | HastText)[] {
        const result: (T | HastText)[] = [];
        for (const child of children) {
            const offset = child.position?.start?.offset;
            // Source-authored tags cannot have a start position at a Markdown newline token.
            const transport = child.type === "element" && child.tagName === transportTag &&
                offset !== undefined && offsets.has(offset) && child.children[0]?.type === "text" ? child.children[0] : null;
            if (child.type !== "text" && !transport) {
                if (child.type === "element") child.children = fold(child.children,
                    literal || ["pre", "code", "table", "script", "style", "textarea"].includes(child.tagName));
                result.push(child);
                continue;
            }
            const text = transport ?? child;
            if (text.type !== "text") throw new Error("The Markdown line ending is not text.");
            const previous = result.at(-1);
            const start = previous?.type === "text" ? previous.value.length : 0;
            const target: HastText = previous?.type === "text" ? previous : text;
            if (previous?.type === "text") {
                previous.value += text.value;
                if (previous.position && text.position) previous.position = { start: previous.position.start, end: text.position.end };
            } else result.push(text);
            if (transport && !literal) ((target.data ??= {}).cuSoftBreaks ??= []).push([start, text.value.length]);
        }
        return result;
    }
    root.children = fold(root.children, false);
}
