import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { CuContent } from "../model/types";
import { getFileIconName, ViewerIcon } from "./ViewerIcon";
import type { ViewerIconName } from "./ViewerIcon";

interface ContentNode {
    id: number;
    index?: number;
    firstIndex: number;
    name: string;
    path: string | undefined;
    parent: ContentNode | null;
    children: ContentNode[];
}

function buildTree(contents: readonly CuContent[]) {
    const roots: ContentNode[] = [];
    const byPath = new Map<string, ContentNode>();
    let id = 0;
    const add = (name: string, path: string | undefined, firstIndex: number, parent: ContentNode | null): ContentNode => {
        const node = { id: id++, name, path, firstIndex, parent, children: [] };
        (parent?.children ?? roots).push(node);
        return node;
    };
    const entries = contents.map(({ path }, index) => {
        let node: ContentNode | undefined;
        const parts = path?.split("/");
        if (parts?.every(part => part && part !== "." && part !== "..")) {
            let prefix = "";
            for (const part of parts) {
                prefix = prefix ? `${prefix}/${part}` : part;
                let branch = byPath.get(prefix);
                if (!branch) {
                    branch = add(part, prefix, index, node ?? null);
                    byPath.set(prefix, branch);
                }
                node = branch;
            }
        }
        if (!node || node.index !== undefined) node = add(node?.name ?? path ?? String(index), path, index, node?.parent ?? null);
        node.index = index;
        return node;
    });
    const byIndex = (a: ContentNode, b: ContentNode) => (a.index ?? a.firstIndex) - (b.index ?? b.firstIndex);
    roots.sort(byIndex);
    for (const node of byPath.values()) node.children.sort(byIndex);
    return { roots, entries };
}

function visibleRows(roots: readonly ContentNode[], collapsed: ReadonlySet<ContentNode>) {
    const rows: { node: ContentNode; level: number; position: number; size: number }[] = [];
    const stack = [{ nodes: roots, position: 0 }];
    while (stack.length) {
        const branch = stack.at(-1)!;
        const node = branch.nodes[branch.position++];
        if (!node) {
            stack.pop();
            continue;
        }
        rows.push({ node, level: stack.length, position: branch.position, size: branch.nodes.length });
        if (node.children.length && !collapsed.has(node)) stack.push({ nodes: node.children, position: 0 });
    }
    return rows;
}

function nodeLabel(node: ContentNode): string {
    if (node.index === undefined) return `Folder ${node.path}`;
    return node.path ? `${node.index}: ${node.path}` : String(node.index);
}

function nodeIcon(node: ContentNode, content: CuContent | undefined): ViewerIconName {
    if (node.index === undefined) return "folder";
    const mimeType = content?.mimeType?.toLowerCase();
    if (mimeType === "application/zip" || /\.zip$/i.test(node.name)) return "archive";
    if (mimeType === "application/pdf") return "filePdf";
    if (mimeType?.startsWith("image/")) return "fileImage";
    return getFileIconName(node.name);
}

interface PickerState {
    tree: ReturnType<typeof buildTree>;
    active: ContentNode | null;
    collapsed: ReadonlySet<ContentNode>;
}

const emptyBranches: ReadonlySet<ContentNode> = new Set();

export function ContentsPicker({ contents, index, onChange, hasPreview }: {
    contents: readonly CuContent[];
    index: number;
    onChange: (index: number) => void;
    hasPreview?: ((content: CuContent) => boolean) | undefined;
}) {
    const tree = useMemo(() => buildTree(contents), [contents]);
    const selected = tree.entries[index];
    if (!selected) throw new RangeError("The chosen result content does not exist.");
    const [state, setState] = useState<PickerState | null>(null);
    const [hovered, setHovered] = useState<ContentNode | null>(null);
    const active = state?.tree === tree ? state.active : null;
    const collapsed = state?.tree === tree ? state.collapsed : emptyBranches;
    const open = active !== null;
    const id = useId();
    const picker = useRef<HTMLDivElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLUListElement>(null);
    const rows = useMemo(() => open ? visibleRows(tree.roots, collapsed) : [], [open, tree, collapsed]);

    useLayoutEffect(() => {
        if (open) list.current?.focus({ preventScroll: true });
    }, [open]);
    useLayoutEffect(() => {
        const viewport = list.current;
        const row = active && viewport?.querySelector(`[data-content-node="${active.id}"]`);
        if (!viewport || !row) return;
        const bounds = viewport.getBoundingClientRect();
        const item = row.getBoundingClientRect();
        if (item.top < bounds.top) viewport.scrollTop += item.top - bounds.top;
        else if (item.bottom > bounds.bottom) viewport.scrollTop += item.bottom - bounds.bottom;
    }, [active, rows]);
    useEffect(() => {
        if (!open) return;
        const document = picker.current?.ownerDocument;
        const dismissOutside = (event: Event): void => {
            if (event.target instanceof Node && !picker.current?.contains(event.target)) {
                setState(current => current ? { ...current, active: null } : null);
            }
        };
        document?.addEventListener("pointerdown", dismissOutside);
        document?.addEventListener("focusin", dismissOutside);
        return () => {
            document?.removeEventListener("pointerdown", dismissOutside);
            document?.removeEventListener("focusin", dismissOutside);
        };
    }, [open]);

    const close = (): void => {
        setState({ tree, collapsed, active: null });
        button.current?.focus({ preventScroll: true });
    };
    const show = (): void => {
        const expanded = new Set(collapsed);
        for (let parent = selected.parent; parent; parent = parent.parent) expanded.delete(parent);
        setHovered(null);
        setState({ tree, collapsed: expanded, active: selected });
    };
    const toggleBranch = (node: ContentNode): void => {
        const next = new Set(collapsed);
        if (!next.delete(node)) next.add(node);
        setState({ tree, collapsed: next, active: node });
    };
    const choose = (node: ContentNode): void => {
        if (node.index === undefined) {
            toggleBranch(node);
            return;
        }
        close();
        if (node.index !== index) onChange(node.index);
    };
    const navigate = (event: KeyboardEvent<HTMLUListElement>): void => {
        if (!active || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const position = rows.findIndex(row => row.node === active);
        let next: ContentNode | undefined;
        switch (event.key) {
            case "Escape": close(); break;
            case "ArrowDown": next = rows[position + 1]?.node; break;
            case "ArrowUp": next = rows[position - 1]?.node; break;
            case "Home": next = rows[0]?.node; break;
            case "End": next = rows.at(-1)?.node; break;
            case "ArrowRight":
                if (active.children.length && collapsed.has(active)) toggleBranch(active);
                else next = active.children[0];
                break;
            case "ArrowLeft":
                if (active.children.length && !collapsed.has(active)) toggleBranch(active);
                else next = active.parent ?? undefined;
                break;
            case "Enter":
            case " ": choose(active); break;
            default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        setHovered(null);
        if (next) setState({ tree, collapsed, active: next });
    };

    const path = (hovered ?? active)?.path;
    return <div className="cu-content-selector" ref={picker}>
        <span className="cu-contents-label">contents</span>
        <div className="cu-contents-anchor">
            <button type="button" className="cu-contents-trigger" ref={button} aria-label="Result contents"
                aria-description={`Current entry: ${nodeLabel(selected)}`} aria-haspopup="tree" aria-expanded={open}
                aria-controls={open ? id : undefined} title={selected.path}
                onClick={open ? close : show}
                onKeyDown={event => {
                    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(); }
                    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        if (open) list.current?.focus({ preventScroll: true }); else show();
                    }
                }}>
                <span className="cu-contents-trigger-icon"><ViewerIcon name={nodeIcon(selected, contents[index])} /></span>
                <span className="cu-contents-name">{selected.name}</span>
                <span className="cu-contents-count">{contents.length} items</span>
                <span className="cu-contents-caret"><ViewerIcon name="down" /></span>
            </button>
            {open && <div className="cu-contents-popover">
                <div className="cu-contents-heading">Browse contents</div>
                <ul role="tree" aria-label="Result contents" id={id} className="cu-contents-tree" ref={list} tabIndex={0}
                    aria-activedescendant={`${id}-${active.id}`} onKeyDown={navigate} onPointerLeave={() => setHovered(null)}>
                    {rows.map(({ node, level, position, size }) => {
                        const expanded = node.children.length > 0 ? !collapsed.has(node) : undefined;
                        const content = node.index === undefined ? undefined : contents[node.index];
                        const icon = nodeIcon(node, content);
                        const resultOnly = Boolean(content && icon !== "archive" && hasPreview && !hasPreview(content));
                        return <li key={node.id} id={`${id}-${node.id}`} role="treeitem" className="cu-contents-row"
                            aria-level={level} aria-posinset={position} aria-setsize={size} aria-label={nodeLabel(node)}
                            aria-description={resultOnly ? "Source preview unavailable" : undefined}
                            aria-selected={node.index === undefined ? undefined : node.index === index} aria-expanded={expanded}
                            data-content-node={node.id} data-active={node === active || undefined}
                            title={node.path}
                            onPointerEnter={event => { if (event.pointerType !== "touch") setHovered(node); }}
                            onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
                            onClick={() => choose(node)}>
                            <span className="cu-contents-indent" aria-hidden="true" style={{ width: Math.min(level - 1, 8) * 18 }} />
                            <span className="cu-contents-disclosure" aria-hidden="true"
                                onClick={expanded === undefined ? undefined : event => {
                                    event.stopPropagation();
                                    toggleBranch(node);
                                    list.current?.focus({ preventScroll: true });
                                }}>
                                {expanded !== undefined && <ViewerIcon name={expanded ? "down" : "right"} />}
                            </span>
                            <span className="cu-contents-entry-icon" data-icon={icon}><ViewerIcon name={icon} /></span>
                            <span className="cu-contents-name">{node.name}</span>
                            {resultOnly && <span className="cu-contents-result-only">Result only</span>}
                            {node.index !== undefined && node.path && <span className="cu-contents-index">{node.index}</span>}
                            <span className="cu-contents-check">{node === selected && <ViewerIcon name="check" />}</span>
                        </li>;
                    })}
                </ul>
                <div className="cu-contents-path">
                    <span>Path</span>
                    <span>{path ?? "No path returned"}</span>
                </div>
            </div>}
        </div>
    </div>;
}
