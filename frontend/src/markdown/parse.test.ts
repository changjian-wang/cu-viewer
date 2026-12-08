import { describe, expect, it } from "vitest";
import type { Element } from "hast";
import { parseMarkdownDocument } from "./parse";
import type { MarkdownNode, MarkdownPageIndex } from "./model";
import { MARKDOWN_FRAGMENT_CHARACTERS, MARKDOWN_STATIC_CHARACTERS, markdownReference, markdownSourceRanges } from "./model";

function elements(nodes: readonly MarkdownNode[]): Element[] {
    return nodes.flatMap(node => node.type === "element"
        ? [node, ...elements(node.children.filter((child): child is MarkdownNode => child.type === "element" || child.type === "text"))] : []);
}

function text(nodes: readonly MarkdownNode[]): string {
    return nodes.map(node => node.type === "text" ? node.value :
        text(node.children.filter((child): child is MarkdownNode => child.type === "element" || child.type === "text"))).join("");
}

function pageNodes(document: Awaited<ReturnType<typeof parseMarkdownDocument>>, page: MarkdownPageIndex | undefined): MarkdownNode[] {
    if (!page) throw new Error("The requested test page is missing.");
    return document.getBlocks(page.blocks.map(block => block.id)).flatMap(block => [...block.nodes]);
}

function softBreakText(nodes: readonly MarkdownNode[]): string[] {
    return nodes.flatMap(node => node.type === "element" ?
        softBreakText(node.children.filter((child): child is MarkdownNode => child.type === "element" || child.type === "text")) :
        node.data?.cuSoftBreaks?.map(([start, length]) =>
            `${node.value.slice(0, start)}[${node.value.slice(start, start + length)}]${node.value.slice(start + length)}`) ?? []);
}

function textLeaves(nodes: readonly MarkdownNode[]): Extract<MarkdownNode, { type: "text" }>[] {
    return nodes.flatMap(node => node.type === "text" ? [node] :
        textLeaves(node.children.filter((child): child is MarkdownNode => child.type === "element" || child.type === "text")));
}

describe("background Markdown document model", () => {
    it("renders TiP-style inline math in prose and HTML table cells with searchable source ranges", async () => {
        const acid = String.raw`$\mathrm{H_2SO_4}$`;
        const markdown = `${"x".repeat(MARKDOWN_STATIC_CHARACTERS)}\n\n<!-- PageBreak -->\n\n` +
            String.raw`**Formula:** $E = mc^2$, $\mathbf{25m^2}$ and $x*y*z$.` +
            `\nNext line.\n\n<table><tr><td>Uses ${acid} etch</td></tr></table>`;
        const document = await parseMarkdownDocument(markdown);
        expect(elements(pageNodes(document, document.index.pages[0])).some(node => node.tagName === "math")).toBe(false);
        const nodes = pageNodes(document, document.index.pages[1]);
        const formulas = elements(nodes).filter(node => node.tagName === "math");
        expect(formulas).toHaveLength(4);
        const all = elements(nodes);
        expect(all.filter(node => node.tagName === "msup").map(node => text(node.children.filter(
            (child): child is MarkdownNode => child.type === "element" || child.type === "text")))).toEqual(["c2", "m2"]);
        expect(all.filter(node => node.tagName === "msub")).toHaveLength(2);
        expect(all.find(node => node.tagName === "td")?.children).toContain(formulas[3]);
        expect(all.filter(node => node.tagName === "mo").map(node => text(node.children.filter(
            (child): child is MarkdownNode => child.type === "element" || child.type === "text")))).toEqual(["=", "\u2217", "\u2217"]);
        expect(all.some(node => node.tagName === "annotation")).toBe(false);
        expect(softBreakText(nodes)).toEqual([".[\n]Next line."]);
        const match = await document.getSearchCorpus().search("H2SO4", 0, new AbortController().signal);
        const start = markdown.indexOf(acid);
        expect(match).toMatchObject({ count: 1, match: { target: { page: 1 }, ranges: [{ start, end: start + acid.length }] } });
    });

    it("keeps currency, escaped and code dollars literal and refuses active TeX markup", async () => {
        const markdown = [
            String.raw`Prices $450.00 and $399.00. Then $2^3$ and \$escaped\$.`,
            "`$code$` and $$display$$.",
            String.raw`<pre>$code^2$</pre>`,
            String.raw`[Safe link](https://example.invalid/) and $\htmlClass{bad}{x}$ and $\href{https://untrusted.invalid}{x}$.`,
        ].join("\n\n");
        const document = await parseMarkdownDocument(markdown);
        const nodes = pageNodes(document, document.index.pages[0]);
        const all = elements(nodes);
        expect(all.filter(node => node.tagName === "msup")).toHaveLength(1);
        expect(text(nodes)).toContain("Prices $450.00 and $399.00. Then 23 and $escaped$.");
        expect(text(nodes)).toContain("$code$ and $$display$$.");
        expect(text(nodes)).toContain("$code^2$");
        expect(text(nodes)).toContain(String.raw`$\htmlClass{bad}{x}$`);
        expect(all.filter(node => node.tagName === "a").map(node => node.properties.href)).toEqual(["https://example.invalid/"]);
        expect(all.some(node => node.properties.className?.includes("bad"))).toBe(false);
    });

    it("searches rendered text across formatting and CRLF, and preserves exact source occurrence offsets", async () => {
        const markdown = "**Alpha**\r\n[Beta](https://example.invalid/hidden)\r\n\r\nALPHA   beta\r\n\r\n" +
            "alpha<br>beta\r\n\r\n`Literal ** stars`\r\n\r\n&amp; x";
        const corpus = (await parseMarkdownDocument(markdown)).getSearchCorpus();
        const signal = new AbortController().signal;
        const first = await corpus.search("alpha beta", 0, signal), second = await corpus.search("alpha beta", 1, signal);
        expect(first.count).toBe(2);
        expect(first.match?.ranges.filter(range => markdown.slice(range.start, range.end).trim())
            .map(range => markdown.slice(range.start, range.end))).toEqual(["Alpha", "Beta"]);
        expect(second.match?.ranges.map(range => markdown.slice(range.start, range.end))).toEqual(["ALPHA   beta"]);
        if (!first.match || !second.match) throw new Error("Expected two Markdown occurrences.");
        const window = corpus.visible("alpha beta", [first.match.target.text, second.match.target.text]);
        expect(window.map(hit => [hit.length, hit.matchStart])).toEqual([
            [5, first.match.start], [12, second.match.start],
        ]);
        expect(await corpus.search("hidden", 0, signal)).toEqual({ count: 0, match: null });
        expect(await corpus.search("↵", 0, signal)).toEqual({ count: 0, match: null });
        expect(await corpus.search("**", 0, signal)).toMatchObject({ count: 1 });
        expect((await corpus.search("& x", 0, signal)).match?.ranges.map(range => markdown.slice(range.start, range.end)))
            .toEqual(["&amp; x"]);
    });

    it("searches past an unloaded fragment and repeated table headers only once across Markdown pages", async () => {
        const first = `${"x".repeat(MARKDOWN_FRAGMENT_CHARACTERS - 2)}needle${"x".repeat(53_000)}`;
        const markdown = `${first}\n\n<table><tr><th>Distinct header</th></tr><tr><td>Initial cell</td></tr>\n` +
            "<!-- PageBreak -->\n<tr><td>Later cell</td></tr></table>";
        const document = await parseMarkdownDocument(markdown);
        expect(document.index.pages).toHaveLength(2);
        const corpus = document.getSearchCorpus(), signal = new AbortController().signal;
        const across = await corpus.search("needle", 0, signal);
        expect(across.match?.ranges).toEqual([{ start: MARKDOWN_FRAGMENT_CHARACTERS - 2, end: MARKDOWN_FRAGMENT_CHARACTERS + 4 }]);
        expect(await corpus.search("Distinct header", 0, signal)).toMatchObject({ count: 1 });
        expect((await corpus.search("Later cell", 0, signal)).match?.target).toMatchObject({
            page: 1, tables: [{ part: "body", row: 0, column: 0 }],
        });
    });

    it("finds source-overlapping virtual locations on the requested page, including repeated table headers", async () => {
        const markdown = "x".repeat(54_000) + "\n\n<table><tr><th>Repeated heading</th></tr><tr><td>Same text</td></tr>\n" +
            "<!-- PageBreak -->\n<tr><td><strong>Same text</strong></td></tr></table>";
        const document = await parseMarkdownDocument(markdown);
        expect(document.index.pages).toHaveLength(2);
        const corpus = document.getSearchCorpus();
        const span = (text: string, start = markdown.indexOf(text)) => ({ start, end: start + text.length });
        const second = span("Same text", markdown.lastIndexOf("Same text"));
        expect(corpus.sourceTarget(0, second)).toBeNull();
        expect(corpus.sourceTarget(1, second)).toMatchObject({ page: 1, tables: [{ part: "body", row: 0, column: 0 }] });
        expect(corpus.sourceTarget(1, span("Repeated heading"))).toMatchObject({ page: 1, tables: [{ part: "header" }] });
        expect(corpus.sourceTarget(1, span("<strong>"))).toBeNull();
    });

    it("marks actual paragraph, list and quote soft breaks, not character references or other line endings", async () => {
        const markdown = [
            "Hello &#10; there\nWorld",
            "- **List start\n  List end**",
            "> Quote start *emphasis*\n> Quote end",
            "Backslash\\\nHard\n\nTwo spaces  \nHard\n\nHTML<br>Hard",
            "Literal \\n escape",
            "Heading\ncontinued\n=========",
            "```text\nfenced\ncode\n```",
            "    indented\n    code",
            "`inline\ncode` and <code>raw\ncode</code>",
            "<div>\nraw\nHTML\n</div>",
            "<table><tr><td>table\ncontent</td></tr></table>",
            "| header |\n| --- |\n| row |",
        ].join("\n\n");
        const document = await parseMarkdownDocument(markdown);
        const nodes = pageNodes(document, document.index.pages[0]);
        expect(softBreakText(nodes)).toEqual([
            "Hello\nthere[\n]World",
            "List start[\n]List end",
            "[\n]Quote end",
        ]);
        expect(text(nodes)).toContain("Literal \\n escape");
        expect(elements(nodes).filter(node => node.tagName === "br")).toHaveLength(3);
    });

    it("does not split a CRLF soft break at an oversized text fragment boundary", async () => {
        const original = `${"x".repeat(MARKDOWN_FRAGMENT_CHARACTERS - 1)}\r\n${"y".repeat(MARKDOWN_STATIC_CHARACTERS)}`;
        const document = await parseMarkdownDocument(original);
        const page = document.index.pages[0];
        expect(page?.virtual).toBe(true);
        const nodes = pageNodes(document, page);
        expect(text(nodes)).toBe(original);
        expect(softBreakText(nodes)).toEqual([`[\r\n]${"y".repeat(MARKDOWN_FRAGMENT_CHARACTERS - 2)}`]);
        const leaf = textLeaves(nodes).find(node => node.value.includes("\r\n"));
        expect(leaf?.data?.cuSourceBlock?.breaks).toEqual([{ start: MARKDOWN_FRAGMENT_CHARACTERS - 1, end: MARKDOWN_FRAGMENT_CHARACTERS + 1 }]);
        const last = textLeaves(nodes).at(-1);
        expect(markdownSourceRanges(last?.data?.cuSourceRuns ?? [], (last?.value.length ?? 1) - 1, last?.value.length ?? 0))
            .toEqual([{ start: original.length - 1, end: original.length }]);
    });

    it("uses rendered positions to preserve formatting, entities, indentation, and hard/soft line boundaries", async () => {
        const markdown = "> **same** [same](https://example.invalid) &NotEqualTilde; \\*copy\r\n" +
            ">     next  \r\n> hard<br>HTML\r\n\r\n" +
            "<table><tr><td>line &copy text</td></tr></table>\r\n\r\n" +
            "  ```text\r\n  repeated\r\n    last\r\n  ```\r\n\r\n" +
            "- `inline\r\n  code`";
        const document = await parseMarkdownDocument(markdown);
        const leaves = textLeaves(pageNodes(document, document.index.pages[0]));
        const at = (value: string) => {
            const leaf = leaves.find(node => node.value.includes(value));
            if (!leaf?.data?.cuSourceRuns) throw new Error(`No source map for ${value}.`);
            const start = leaf.value.indexOf(value);
            return markdownSourceRanges(leaf.data.cuSourceRuns, start, start + value.length);
        };
        expect(leaves.filter(node => node.value === "same").map(node => markdownSourceRanges(node.data?.cuSourceRuns ?? [], 0, 4)))
            .toEqual([markdown.indexOf("same"), markdown.indexOf("[same]") + 1].map(start => [{ start, end: start + 4 }]));
        for (const [value, source] of [["≂̸", "&NotEqualTilde;"], ["*copy", "\\*copy"], ["next", "next"], ["hard", "hard"],
            ["HTML", "HTML"], ["©", "&copy text"], ["last", "last"], ["code", "code"]] as const) {
            const ranges = at(value);
            expect(ranges[0]?.start, value).toBe(markdown.indexOf(source));
            expect(ranges.map(range => markdown.slice(range.start, range.end)).join(""), value)
                .toBe(source === "&copy text" ? "&copy" : source);
        }
        const block = leaves.find(node => node.value === "same")?.data?.cuSourceBlock;
        expect(block?.breaks.map(range => markdown.slice(range.start, range.end))).toEqual(["\r\n", "  \r\n", "<br>"]);
    });

    it("keeps ordinary paragraphs and tables on their original CU pages", async () => {
        const markdown = Array.from({ length: 41 }, (_, index) =>
            `# Large page ${index + 1}\n\n${"Saved document text.\n\n".repeat(80)}\n\n<table><tr><td>Page ${index + 1} cell</td></tr></table>\n`)
            .join("\n<!-- PageBreak -->\n\n");
        const document = await parseMarkdownDocument(markdown);
        expect(document.index.pages).toHaveLength(41);
        for (const [index, page] of document.index.pages.entries()) {
            const nodes = pageNodes(document, page);
            expect(elements(nodes).filter(node => node.tagName === "table")).toHaveLength(1);
            expect(text(nodes)).toContain(`Large page ${index + 1}`);
            expect(page.virtual).toBe(false);
        }
    });
    it("keeps all text and formatting of a single oversized paragraph in bounded fragments", async () => {
        const original = `${"long text ".repeat(12_000)}\u{1f600}tail`;
        const document = await parseMarkdownDocument(`**${original}**`);
        const page = document.index.pages[0];
        expect(page?.virtual).toBe(true);
        expect(page?.blocks.length).toBeGreaterThan(1);
        expect(page?.blocks.every(block => block.characters <= 4096)).toBe(true);
        const nodes = pageNodes(document, page);
        expect(text(nodes)).toBe(original);
        expect(elements(nodes).filter(node => node.tagName === "strong").length).toBeGreaterThan(1);
    });

    it("resolves document-wide references before pagination and ignores markers in code", async () => {
        const first = `[Across pages][reference]\n\n\`\`\`text\n<!-- PageBreak -->\n\`\`\`\n\n${"first ".repeat(4500)}`;
        const second = `[reference]: https://example.invalid/reference\n\n${"second ".repeat(4000)}`;
        const document = await parseMarkdownDocument(`${first}\n\n<!-- PageBreak -->\n\n${second}`);
        expect(document.index.pages).toHaveLength(2);
        const nodes = pageNodes(document, document.index.pages[0]);
        const link = elements(nodes).find(node => node.tagName === "a");
        expect(link?.properties.href).toBe("https://example.invalid/reference");
        expect(link?.properties.target).toBe("_blank");
        expect(text(nodes)).toContain("<!-- PageBreak -->");
    });

    it("keeps a cross-page HTML table structured, with shared headers and spanning cells", async () => {
        const markdown = `${"first ".repeat(4500)}\n\n<table><caption>Shared metrics</caption><tr><th>A</th><th>B</th></tr>\n` +
            '<tr><td rowspan="2">Merged</td><td>First row</td></tr>\n<!-- PageBreak -->\n' +
            `<tr><td>Last row</td></tr></table>\n\n${"second ".repeat(4000)}`;
        const document = await parseMarkdownDocument(markdown);
        expect(document.index.pages).toHaveLength(2);
        const references = document.index.pages.map(page => elements(pageNodes(document, page))
            .map(node => markdownReference(node, "cuMarkdownTable")).find(value => value !== undefined));
        if (!references[0] || !references[1]) throw new Error("The paginated table is missing.");
        const first = document.getTable(references[0]), last = document.getTable(references[1]);
        expect(first.columns).toEqual(last.columns);
        expect(last.headers).toBe(1);
        expect(last.continued).toBe(true);
        if (!first.captionFlow) throw new Error("The first page of the table lost its caption.");
        const caption = document.getFlow(first.captionFlow);
        expect(text(document.getBlocks(caption.blocks.map(block => block.id)).flatMap(block => [...block.nodes])))
            .toBe("Shared metrics");
        expect(last.captionFlow).toBeNull();
        const window = document.getRows(last.id, { rowStart: 0, rowEnd: last.rows, columnStart: 0, columnEnd: last.columns.length });
        expect(window.cells.map(cell => text([cell.node]))).toContain("Merged");
        expect(window.cells.map(cell => text([cell.node]))).toContain("Last row");
        expect(window.headers.map(cell => text([cell.node]))).toEqual(["A", "B"]);
    });

    it("indexes a ten-thousand-row table without returning all rows for one viewport", async () => {
        const markdown = `<table><tr><th>Index</th><th>Value</th></tr>${Array.from({ length: 10_000 }, (_, index) =>
            `<tr><td>${index}</td><td>value-${index}</td></tr>`).join("")}</table>`;
        const document = await parseMarkdownDocument(markdown);
        const tableNode = elements(pageNodes(document, document.index.pages[0])).find(node => markdownReference(node, "cuMarkdownTable"));
        const id = markdownReference(tableNode, "cuMarkdownTable");
        if (!id) throw new Error("The large table is missing.");
        const table = document.getTable(id);
        expect(table.rows).toBe(10_000);
        const window = document.getRows(id, { rowStart: 9990, rowEnd: 10_000, columnStart: 0, columnEnd: 2 });
        expect(window.cells).toHaveLength(20);
        expect(window.cells.map(cell => text([cell.node]))).toContain("value-9999");
    }, 20_000);

    it("keeps the end of a long cell in an independently indexed flow", async () => {
        const value = `${"cell text ".repeat(8_000)}last-cell-tail`;
        const document = await parseMarkdownDocument(`<table><tr><td>${value}</td></tr></table>`);
        const tableNode = elements(pageNodes(document, document.index.pages[0])).find(node => markdownReference(node, "cuMarkdownTable"));
        const id = markdownReference(tableNode, "cuMarkdownTable");
        if (!id) throw new Error("The cell table is missing.");
        const window = document.getRows(id, { rowStart: 0, rowEnd: 1, columnStart: 0, columnEnd: 1 });
        const flowId = markdownReference(window.cells[0]?.node, "cuMarkdownFlow");
        if (!flowId) throw new Error("The long cell flow is missing.");
        const flow = document.getFlow(flowId);
        expect(flow.virtual).toBe(true);
        expect(text(document.getBlocks(flow.blocks.map(block => block.id)).flatMap(block => [...block.nodes]))).toBe(value);
    });

    it("retains safe content without active markup, unsafe links, or image requests", async () => {
        const document = await parseMarkdownDocument('# Safe\n\n[safe](https://example.com)\n\n[bad](javascript:alert(1))\n\n' +
            '<img src="https://example.invalid/tracker" alt="receipt" onerror="alert(1)"><script>alert(1)</script>');
        const nodes = pageNodes(document, document.index.pages[0]);
        expect(elements(nodes).some(node => ["img", "script", "iframe"].includes(node.tagName))).toBe(false);
        expect(elements(nodes).filter(node => node.tagName === "a").map(node => node.properties.href)).toEqual(["https://example.com"]);
        expect(text(nodes)).toContain("Image omitted: receipt");
    });

    it("keeps only local CU figure references as source-free image tokens without changing ordinary text", async () => {
        const document = await parseMarkdownDocument('![Logo](figures/1.1)\n\n<img src="./figures/5.1" alt="Other logo">\n\n' +
            '\u2713 YES BANK\n\n![Remote](https://user:pass@example.invalid/image?sig=secret)\n\n' +
            '![Other local](/figures/1.1)\n\n![Traversal](figures/../1.1)\n\n![Query](figures/1.1?sig=secret)');
        const nodes = pageNodes(document, document.index.pages[0]);
        const images = elements(nodes).filter(node => node.tagName === "img");
        expect(images.map(node => markdownReference(node, "cuMarkdownFigure"))).toEqual(["1.1", "5.1"]);
        expect(images.map(node => node.properties)).toEqual([{ alt: "Logo" }, { alt: "Other logo" }]);
        expect(text(nodes)).toContain("\u2713 YES BANK");
        expect(text(nodes)).toContain("Image omitted: Remote");
        expect(text(nodes)).toContain("Image omitted: Traversal");
        expect(text(nodes)).toContain("Image omitted: Query");
        expect(JSON.stringify(nodes)).not.toMatch(/user:pass|example\.invalid|sig=secret/);
    });

    it("virtualizes image-heavy pages without losing their local figure references", async () => {
        const document = await parseMarkdownDocument(Array.from({ length: 80 }, (_, index) =>
            `![Figure ${index}](figures/${index}.1)`).join("\n\n"));
        const page = document.index.pages[0];
        expect(page?.virtual).toBe(true);
        const images = elements(pageNodes(document, page)).filter(node => node.tagName === "img");
        expect(images.map(node => markdownReference(node, "cuMarkdownFigure")))
            .toEqual(Array.from({ length: 80 }, (_, index) => `${index}.1`));
    });
});
