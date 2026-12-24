import { createContext, createElement, Fragment, isValidElement, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, ComponentProps, DOMAttributes } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import type { ExtraProps } from "hast-util-to-jsx-runtime";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { Element, RootContent } from "hast";
import type { MarkdownDocumentClient } from "../markdown/client";
import type { CuContent } from "../model/types";
import type { LoadedSource } from "../source/source";
import { SourceThumbnail } from "./SourceThumbnail";
import { MarkdownLinkingContext, mappedMarkdownText, markdownTextPositions, searchableMarkdownText } from "./MarkdownLinking";
import { MarkdownSearchReveal, MarkdownSourceReveal } from "./markdownReveal";
import { MARKDOWN_LATEX_ATTRIBUTE, markdownReference, sliceTextRuns } from "../markdown/model";
import type {
    MarkdownBlock, MarkdownCell, MarkdownFlowIndex, MarkdownNode, MarkdownTableIndex, MarkdownTableRange, MarkdownTableWindow,
} from "../markdown/model";

export const MarkdownSourceContext = createContext<{ content: CuContent | undefined; source: LoadedSource | null }>({
    content: undefined, source: null,
});
export const MarkdownSearchTextContext = createContext(false);

function MarkdownFigure({ id, alt }: { id: string | undefined; alt: string }) {
    const { content, source } = useContext(MarkdownSourceContext);
    const matches = content?.figures?.filter(figure => figure.figureId === id) ?? [];
    const figure = matches[0];
    const error = !id ? "The figure reference is unavailable." :
        matches.length > 1 ? `Figure ${id} has ambiguous source metadata.` :
        !figure ? `Figure ${id} is not available in this content.` :
        !figure.field.regions.length ? `Figure ${id} has no source region.` : null;
    if (error || !content || !figure) return <span className="cu-markdown-figure" role="alert">
        Image preview{alt ? ` (${alt})` : ""}: {error}
    </span>;
    return <span className="cu-markdown-figure" data-markdown-figure={id}>
        {figure.field.regions.map((region, index) => <SourceThumbnail key={index} source={source}
            content={content} region={region} label={alt || `Figure ${id}`} reserveSpace />)}
    </span>;
}

function useResource<T>(key: string, read: () => T | undefined, load: (signal: AbortSignal) => Promise<T>, enabled = true): T | undefined {
    const callbacks = useRef({ read, load });
    callbacks.current = { read, load };
    const [state, setState] = useState<{ key: string; value?: T; error?: Error }>({ key });
    const existing = enabled ? read() : undefined;
    useEffect(() => {
        if (!enabled || callbacks.current.read() !== undefined) return;
        const controller = new AbortController();
        void callbacks.current.load(controller.signal).then(value => {
            if (!controller.signal.aborted) setState({ key, value });
        }).catch((error: unknown) => {
            if (!controller.signal.aborted) setState({ key, error: error instanceof Error ? error : new Error("Markdown content could not be loaded.") });
        });
        return () => controller.abort();
    }, [key, enabled]);
    if (enabled && state.key === key && state.error) throw state.error;
    return existing ?? (enabled && state.key === key ? state.value : undefined);
}

function resourceKey(client: MarkdownDocumentClient, key: string): string {
    return `${client.identity}:${client.getSnapshot().attempt}:${key}`;
}

function useBlocks(client: MarkdownDocumentClient, ids: readonly string[]): readonly MarkdownBlock[] | undefined {
    return useResource(resourceKey(client, `blocks:${ids.join(",")}`),
        () => client.readBlocks(ids), signal => client.getBlocks(ids, signal), ids.length > 0);
}

function renderMarkdown<T extends RootContent>(nodes: readonly T[], linkSource: boolean, searchable: boolean, inMath = false): (T | MarkdownNode)[] {
    return nodes.flatMap<T | MarkdownNode>(node => {
        if (node.type === "element" && node.children.length) {
            const text = inMath && node.children.length === 1 && node.children[0]?.type === "text" ? node.children[0] : undefined;
            if (text) {
                // MathML token children must remain text, not HTML spans.
                const { cuSourceRuns, cuSourceBlock, cuSearchText } = text.data ?? {};
                return [{ ...node, data: { ...node.data,
                    ...(linkSource && cuSourceRuns && cuSourceBlock ? { cuSourceRuns, cuSourceBlock } : {}),
                    ...((searchable || linkSource) && cuSearchText !== undefined ? { cuSearchSlice: [cuSearchText, 0] } : {}),
                } }];
            }
            return [{ ...node, children: renderMarkdown(node.children, linkSource, searchable, inMath || node.tagName === "math") }];
        }
        if (node.type !== "text" || inMath) return [node];
        const runs = linkSource ? node.data?.cuSourceRuns : undefined;
        const block = node.data?.cuSourceBlock;
        const searchText = searchable || linkSource ? node.data?.cuSearchText : undefined;
        const part = (start: number, end: number): MarkdownNode => {
            const text: MarkdownNode = { type: "text", value: node.value.slice(start, end) };
            const slice = start === 0 && end === node.value.length ? runs : runs && sliceTextRuns(runs, start, end);
            return (slice?.length && block) || searchText !== undefined ? { type: "element", tagName: "span", properties: {},
                data: { ...(slice?.length && block ? { cuSourceRuns: slice, cuSourceBlock: block } : {}),
                    ...(searchText === undefined ? {} : { cuSearchSlice: [searchText, start] }) },
                children: [text] } : text;
        };
        const ranges = node.data?.cuSoftBreaks;
        if (!ranges?.length) return runs?.length || searchText !== undefined ? [part(0, node.value.length)] : [node];
        const parts: MarkdownNode[] = [];
        let start = 0;
        for (const [offset, length] of ranges) {
            if (offset > start) parts.push(part(start, offset));
            start = offset + length;
            parts.push({
                type: "element", tagName: "span", properties: { className: ["cu-markdown-soft-break"] },
                children: [
                    { type: "element", tagName: "span",
                        properties: { className: ["cu-markdown-soft-break-mark"], ariaHidden: "true" }, children: [] },
                    part(offset, start),
                ],
            });
        }
        if (start < node.value.length) parts.push(part(start, node.value.length));
        return parts;
    });
}

const inlineMath = `math[${MARKDOWN_LATEX_ATTRIBUTE}]`;

function clipboardRange(selection: Range): Range {
    const copy = selection.cloneRange();
    // Keep formulas intact when a selection boundary falls inside their MathML tokens.
    for (const edge of ["start", "end"] as const) {
        const boundary = edge === "start" ? selection.startContainer : selection.endContainer;
        const math = (boundary instanceof Element ? boundary : boundary.parentElement)?.closest(inlineMath);
        if (!math) continue;
        const part = selection.cloneRange();
        part.selectNodeContents(math);
        if (edge === "start") {
            part.setStart(boundary, selection.startOffset);
            if (part.toString()) copy.setStartBefore(math);
            else copy.setStartAfter(math);
        } else {
            part.setEnd(boundary, selection.endOffset);
            if (part.toString()) copy.setEndAfter(math);
            else copy.setEndBefore(math);
        }
    }
    return copy;
}

function copyMarkdown(event: ClipboardEvent<HTMLElement>): void {
    const document = event.currentTarget.ownerDocument;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const selected = selection.getRangeAt(0);
    if (!event.currentTarget.contains(selected.commonAncestorContainer)) return;
    const range = clipboardRange(selected);
    const contents = range.cloneContents();
    const breaks = [...contents.querySelectorAll(".cu-markdown-soft-break")];
    const containsBreak = breaks.some(lineBreak => lineBreak.textContent);
    const mapped = contents.querySelectorAll(`${mappedMarkdownText}, ${searchableMarkdownText}`);
    const formulas = [...contents.querySelectorAll(inlineMath)];
    if (!containsBreak && !mapped.length && !formulas.length) return;

    // Let the browser serialize block boundaries and hard breaks while preserving the selected soft breaks.
    const mathText = formulas.map(math => {
        const latex = math.getAttribute(MARKDOWN_LATEX_ATTRIBUTE);
        if (latex === null) throw new Error("The copied formula has no LaTeX source.");
        math.removeAttribute(MARKDOWN_LATEX_ATTRIBUTE);
        const text = document.createTextNode(latex);
        math.replaceWith(text);
        return { math, text };
    });
    const clipboard = document.createElement("article");
    clipboard.className = "cu-markdown cu-markdown-copy";
    clipboard.inert = true;
    clipboard.append(contents);
    document.body.append(clipboard);
    let text: string;
    try {
        text = clipboard.innerText;
    } finally {
        clipboard.remove();
    }
    for (const { math, text } of mathText) text.replaceWith(math);
    for (const lineBreak of breaks) {
        if (lineBreak.textContent) lineBreak.replaceWith(document.createElement("br"));
        else lineBreak.remove();
    }
    for (const token of mapped) {
        if (token.localName === "span") token.replaceWith(...token.childNodes);
        else for (const name of ["data-cu-markdown-text", "data-cu-markdown-search-text", "data-cu-markdown-search-offset"]) {
            token.removeAttribute(name);
        }
    }

    // A selection wholly within formatted text omits its enclosing elements from cloneContents().
    contents.append(...clipboard.childNodes);
    const ancestor = range.commonAncestorContainer;
    for (let parent = ancestor instanceof Element ? ancestor : ancestor.parentElement;
        parent && parent !== event.currentTarget; parent = parent.parentElement) {
        if (!parent.matches("a, b, blockquote, code, del, em, h1, h2, h3, h4, h5, h6, i, li, ol, p, pre, s, strong, sub, sup, u, ul")) continue;
        const wrapper = parent.cloneNode(false);
        wrapper.appendChild(contents);
        contents.append(wrapper);
    }
    clipboard.append(contents);
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData("text/html", clipboard.innerHTML);
    event.preventDefault();
}

function mappedTextProps(node: Element | undefined) {
    const { cuSourceRuns, cuSourceBlock, cuSearchSlice } = node?.data ?? {};
    return {
        "data-cu-markdown-text": cuSourceRuns && cuSourceBlock ? "" : undefined,
        "data-cu-markdown-search-text": cuSearchSlice?.[0],
        "data-cu-markdown-search-offset": cuSearchSlice?.[1],
        ref: cuSourceRuns && cuSourceBlock ? (element: globalThis.Element | null) => {
            if (element) markdownTextPositions.set(element, { runs: cuSourceRuns, block: cuSourceBlock });
        } : undefined,
    };
}

function mathToken(tag: string) {
    return ({ node, ...properties }: DOMAttributes<MathMLElement> & ExtraProps) =>
        createElement(tag, { ...properties, ...mappedTextProps(node) });
}

export function MarkdownHtml({ client, nodes }: { client: MarkdownDocumentClient; nodes: readonly MarkdownNode[] }) {
    const linkSource = useContext(MarkdownLinkingContext) !== null;
    const searchable = useContext(MarkdownSearchTextContext);
    const components = useMemo(() => ({
        span: ({ node, ...properties }: ComponentProps<"span"> & ExtraProps) => <span {...properties} {...mappedTextProps(node)} />,
        mi: mathToken("mi"), mn: mathToken("mn"), mo: mathToken("mo"), mtext: mathToken("mtext"), ms: mathToken("ms"),
        img: ({ node, alt }: ComponentProps<"img"> & ExtraProps) =>
            <MarkdownFigure id={markdownReference(node, "cuMarkdownFigure")} alt={alt ?? ""} />,
        table: ({ node, children, ...properties }: ComponentProps<"table"> & ExtraProps) => {
            const id = markdownReference(node, "cuMarkdownTable");
            return id ? <MarkdownTable client={client} id={id} /> :
                <div className="cu-markdown-table-scroll"><table {...properties}>{children}</table></div>;
        },
        td: ({ node, children, ...properties }: ComponentProps<"td"> & ExtraProps) => {
            const id = markdownReference(node, "cuMarkdownFlow");
            return <td {...properties}>{id ? <CellFlow client={client} id={id} /> : children}</td>;
        },
        th: ({ node, children, ...properties }: ComponentProps<"th"> & ExtraProps) => {
            const id = markdownReference(node, "cuMarkdownFlow");
            return <th {...properties}>{id ? <CellFlow client={client} id={id} /> : children}</th>;
        },
    }), [client]);
    const rendered = useMemo((): unknown => toJsxRuntime({ type: "root", children: renderMarkdown(nodes, linkSource, searchable) },
        { Fragment, jsx, jsxs, components, passNode: true }), [nodes, components, linkSource, searchable]);
    if (!isValidElement(rendered)) throw new Error("The formatted Markdown tree could not be rendered.");
    return rendered;
}

function CellFlow({ client, id }: { client: MarkdownDocumentClient; id: string }) {
    const flow = useResource(resourceKey(client, `flow:${id}`), () => client.readFlow(id), signal => client.getFlow(id, signal));
    return flow ? <MarkdownFlow client={client} flow={flow} nested /> :
        <div className="cu-markdown-loading" role="status">Loading cell content...</div>;
}

function StaticFlow({ client, flow }: { client: MarkdownDocumentClient; flow: MarkdownFlowIndex }) {
    const blocks = useBlocks(client, flow.blocks.map(block => block.id));
    return blocks ? <MarkdownHtml client={client} nodes={blocks.flatMap(block => [...block.nodes])} /> :
        <div className="cu-markdown-loading" role="status">Loading Markdown content...</div>;
}

function VirtualFlow({ client, flow, nested, showLineBreaks }: {
    client: MarkdownDocumentClient; flow: MarkdownFlowIndex; nested: boolean; showLineBreaks: boolean;
}) {
    const scroll = useRef<HTMLDivElement>(null);
    const locatorRef = useContext(MarkdownLinkingContext);
    const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: flow.blocks.length,
        getScrollElement: () => scroll.current,
        estimateSize: index => flow.blocks[index]?.estimate ?? 64,
        getItemKey: index => flow.blocks[index]?.id ?? index,
        overscan: 2,
        useAnimationFrameWithResizeObserver: true,
    });
    const searchReveal = useContext(MarkdownSearchReveal);
    const sourceReveal = useContext(MarkdownSourceReveal);
    const interruptedSearch = useRef<typeof searchReveal>(null);
    useLayoutEffect(() => {
        if (!sourceReveal && searchReveal && searchReveal === interruptedSearch.current) return;
        interruptedSearch.current = sourceReveal ? searchReveal : null;
        const reveal = sourceReveal ?? searchReveal;
        const target = nested ? (reveal?.cell?.id === flow.id ? reveal.cell.block : undefined) : reveal?.block;
        if (target !== undefined && !virtualizer.getVirtualItems().some(item => item.index === target)) {
            virtualizer.scrollToIndex(target, { align: "center" });
        }
    }, [searchReveal, sourceReveal, nested, flow.id, virtualizer]);
    const items = virtualizer.getVirtualItems();
    const ids = items.map(item => {
        const block = flow.blocks[item.index];
        if (!block) throw new Error("The Markdown block index is unavailable.");
        return block.id;
    });
    const blocks = useBlocks(client, ids);
    const byId = new Map(blocks?.map(block => [block.id, block]));
    return <div className="cu-reader-frame"><div ref={scroll} className={nested ? "cu-markdown-cell-scroll" : "cu-rich-result-scroll"}
        role="region" aria-label={nested ? "Long Markdown cell content" : "Markdown content"} tabIndex={0}
        data-markdown-flow={flow.id}>
        {!nested && locatorRef && <div ref={locatorRef} />}
        <article className={nested ? "cu-markdown-cell-body" : "cu-markdown"}
            data-show-line-breaks={showLineBreaks ? "" : undefined}
            onCopy={!nested ? copyMarkdown : undefined}>
            <div className="cu-markdown-virtual-space" style={{ height: virtualizer.getTotalSize() }}>
                {items.map(item => {
                    const metadata = flow.blocks[item.index];
                    if (!metadata) throw new Error("The visible Markdown block is unavailable.");
                    const block = byId.get(metadata.id);
                    return <div key={metadata.id} ref={virtualizer.measureElement} data-index={item.index}
                        data-markdown-block={metadata.id}
                        className={`cu-markdown-virtual-block${metadata.continuedBefore ? " is-continuation" : ""}${metadata.continuedAfter ? " continues" : ""}`}
                        style={{ transform: `translateY(${item.start}px)` }}>
                        {block ? <MarkdownHtml client={client} nodes={block.nodes} /> :
                            <div className="cu-markdown-loading" role="status" style={{ minHeight: metadata.estimate }}>Loading content...</div>}
                    </div>;
                })}
            </div>
        </article>
    </div></div>;
}

export const MarkdownFlow = memo(function MarkdownFlow({ client, flow, nested = false, showLineBreaks = false }: {
    client: MarkdownDocumentClient; flow: MarkdownFlowIndex; nested?: boolean; showLineBreaks?: boolean;
}) {
    const locatorRef = useContext(MarkdownLinkingContext);
    if (flow.virtual) return <VirtualFlow client={client} flow={flow} nested={nested} showLineBreaks={showLineBreaks} />;
    return nested ? <StaticFlow client={client} flow={flow} /> :
        <div className="cu-reader-frame">
            <div className="cu-rich-result-scroll" data-markdown-flow={flow.id}
                tabIndex={locatorRef ? 0 : -1} role="region" aria-label="Markdown content">
                {locatorRef && <div ref={locatorRef} />}
                <article className="cu-markdown" data-show-line-breaks={showLineBreaks ? "" : undefined}
                    onCopy={copyMarkdown}>
                    <StaticFlow client={client} flow={flow} />
                </article>
            </div>
        </div>;
});

function clippedCells(
    cells: readonly MarkdownCell[], row: number, rowStart: number, rowEnd: number,
    columnStart: number, columnEnd: number, left: number, right: number,
): MarkdownNode[] {
    const result: MarkdownNode[] = [];
    const spacer = (width: number): Element => ({
        type: "element", tagName: "td", properties: { ariaHidden: "true", className: ["cu-markdown-column-spacer"], style: `width:${width}px;min-width:0;padding:0;border:0` },
        children: [],
    });
    if (left > 0) result.push(spacer(left));
    let column = columnStart;
    while (column < columnEnd) {
        const occupied = cells.find(cell => Math.max(rowStart, cell.row) < row && cell.row + cell.rowSpan > row &&
            cell.column <= column && cell.column + cell.columnSpan > column);
        if (occupied) { column = Math.min(columnEnd, occupied.column + occupied.columnSpan); continue; }
        const cell = cells.find(cell => Math.max(rowStart, cell.row) === row && cell.row < rowEnd &&
            Math.max(columnStart, cell.column) === column && cell.column + cell.columnSpan > columnStart);
        if (cell) {
            const end = Math.min(columnEnd, cell.column + cell.columnSpan);
            result.push({ ...cell.node, properties: { ...cell.node.properties,
                rowSpan: Math.min(rowEnd, cell.row + cell.rowSpan) - row,
                colSpan: end - column, ariaColIndex: column + 1 },
            });
            column = end;
        } else {
            result.push({ type: "element", tagName: "td", properties: { ariaColIndex: column + 1 }, children: [] });
            column++;
        }
    }
    if (right > 0) result.push(spacer(right));
    return result;
}

function TableViewport({ client, table }: { client: MarkdownDocumentClient; table: MarkdownTableIndex }) {
    const scroll = useRef<HTMLDivElement>(null);
    const header = useRef<HTMLTableSectionElement>(null);
    const [headerHeight, setHeaderHeight] = useState(table.headers * 36);
    const rows = useVirtualizer<HTMLDivElement, HTMLTableRowElement>({
        count: table.rows,
        getScrollElement: () => scroll.current,
        estimateSize: () => 36,
        scrollMargin: headerHeight,
        overscan: 5,
    });
    const columns = useVirtualizer<HTMLDivElement, HTMLTableColElement>({
        count: table.columns.length,
        getScrollElement: () => scroll.current,
        estimateSize: index => table.columns[index] ?? 120,
        horizontal: true,
        overscan: 2,
    });
    const searchReveal = useContext(MarkdownSearchReveal);
    const sourceReveal = useContext(MarkdownSourceReveal);
    const interruptedSearch = useRef<typeof searchReveal>(null);
    useLayoutEffect(() => {
        const element = header.current;
        if (!element) return;
        const update = (): void => setHeaderHeight(element.getBoundingClientRect().height);
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [table.id]);
    useLayoutEffect(() => {
        if (!sourceReveal && searchReveal && searchReveal === interruptedSearch.current) return;
        interruptedSearch.current = sourceReveal ? searchReveal : null;
        const reveal = sourceReveal ?? searchReveal;
        const target = reveal?.tables.find(part => part.id === table.id);
        if (!target || target.part === "caption") return;
        if (!columns.getVirtualItems().some(item => item.index === target.column)) columns.scrollToIndex(target.column, { align: "center" });
        if (target.row !== null && !rows.getVirtualItems().some(item => item.index === target.row)) rows.scrollToIndex(target.row, { align: "center" });
    }, [searchReveal, sourceReveal, table.id, rows, columns, headerHeight]);
    const visibleRows = rows.getVirtualItems(), visibleColumns = columns.getVirtualItems();
    const rowStart = visibleRows[0]?.index ?? 0;
    const rowEnd = (visibleRows.at(-1)?.index ?? -1) + 1;
    const columnStart = visibleColumns[0]?.index ?? 0;
    const columnEnd = (visibleColumns.at(-1)?.index ?? -1) + 1;
    const range: MarkdownTableRange = {
        rowStart: Math.floor(rowStart / 64) * 64,
        rowEnd: Math.min(table.rows, Math.ceil(rowEnd / 64) * 64),
        columnStart: Math.floor(columnStart / 8) * 8,
        columnEnd: Math.min(table.columns.length, Math.ceil(columnEnd / 8) * 8),
    };
    const key = `${table.id}:${range.rowStart}:${range.rowEnd}:${range.columnStart}:${range.columnEnd}`;
    const window = useResource<MarkdownTableWindow>(resourceKey(client, `rows:${key}`),
        () => client.readRows(table.id, range), signal => client.getRows(table.id, range, signal), columnEnd > columnStart);
    const left = visibleColumns[0]?.start ?? 0;
    const right = Math.max(0, columns.getTotalSize() - (visibleColumns.at(-1)?.end ?? 0));
    const before = Math.max(0, (visibleRows[0]?.start ?? headerHeight) - headerHeight);
    const after = Math.max(0, rows.getTotalSize() - ((visibleRows.at(-1)?.end ?? headerHeight) - headerHeight));
    const count = visibleColumns.length + Number(left > 0) + Number(right > 0);
    const renderCells = (cells: readonly MarkdownCell[], row: number, start: number, end: number) =>
        <MarkdownHtml client={client} nodes={clippedCells(cells, row, start, end, columnStart, columnEnd, left, right)} />;
    return <>
        {table.captionFlow && <CellFlow client={client} id={table.captionFlow} />}
        <div className="cu-reader-frame cu-markdown-table-frame"><div ref={scroll} className="cu-markdown-table-scroll cu-markdown-virtual-table" tabIndex={0}
            role="region" aria-label="Scrollable Markdown table" data-markdown-table={table.id}
            style={{ height: Math.max(80, Math.min(480, (table.rows + table.headers) * 36 + 2)) }}>
            <table aria-label={table.continued ? "Markdown table (continued)" : "Markdown table"}
                aria-rowcount={table.rows + table.headers} aria-colcount={table.columns.length}
                style={{ width: columns.getTotalSize(), minWidth: 0, tableLayout: "fixed" }}>
                <colgroup>
                    {left > 0 && <col style={{ width: left }} />}
                    {visibleColumns.map(column => <col key={column.index} style={{ width: column.size }} />)}
                    {right > 0 && <col style={{ width: right }} />}
                </colgroup>
                <thead ref={header}>
                    {Array.from({ length: table.headers }, (_, row) => <tr key={row} aria-rowindex={row + 1}>
                        {window ? renderCells(window.headers, row, 0, table.headers) :
                            <th colSpan={Math.max(1, count)}>Loading table...</th>}
                    </tr>)}
                </thead>
                <tbody>
                    {before > 0 && <tr aria-hidden="true"><td className="cu-markdown-row-spacer" colSpan={Math.max(1, count)}
                        style={{ height: before, padding: 0, border: 0 }} /></tr>}
                    {visibleRows.map(row => <tr key={row.index} ref={rows.measureElement} data-index={row.index}
                        data-markdown-row={row.index} aria-rowindex={table.headers + row.index + 1}>
                        {window ? renderCells(window.cells, row.index, rowStart, rowEnd) :
                            <td colSpan={Math.max(1, count)}>Loading table...</td>}
                    </tr>)}
                    {after > 0 && <tr aria-hidden="true"><td className="cu-markdown-row-spacer" colSpan={Math.max(1, count)}
                        style={{ height: after, padding: 0, border: 0 }} /></tr>}
                </tbody>
            </table>
        </div></div>
    </>;
}

function MarkdownTable({ client, id }: { client: MarkdownDocumentClient; id: string }) {
    const table = useResource(resourceKey(client, `table:${id}`), () => client.readTable(id), signal => client.getTable(id, signal));
    return table ? <TableViewport key={table.id} client={client} table={table} /> :
        <div className="cu-markdown-loading" role="status">Loading table model...</div>;
}
