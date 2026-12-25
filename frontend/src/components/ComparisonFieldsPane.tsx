import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { displayValue, fieldDisplayName, fieldLabel } from "../interaction/interaction";
import { fieldAfterArray, fieldValueFocusTarget, focusFieldRowOnClick, navigateFieldOnArrow, revealFieldTarget } from "../interaction/fieldNavigation";
import { leaveRowsAtBoundary, toggleDisclosureOnArrow } from "../interaction/keyboardNavigation";
import { useFieldDragAutoScroll } from "../interaction/useFieldDragAutoScroll";
import { collapsedValue, FIELD_VALUE_COLORS, fieldEntries, inlineArrayProjection, moveField, orderedFields, orderedVisibleFields, SOURCE_REVIEW_DESCRIPTION } from "../interaction/reviewFields";
import { comparisonOriginal, isComparisonError } from "../model/fieldComparison";
import type { ComparisonFilter, FieldComparison, FieldComparisonNode } from "../model/fieldComparison";
import type { CuField } from "../model/types";
import type { FieldsPaneProps } from "./FieldsPane";
import { ComparisonValue } from "./ComparisonValue";
import { ComparisonArrayTables } from "./ComparisonArrayTables";
import { FieldsSettings } from "./FieldsSettings";
import { SourceReviewIcon, ViewerIcon } from "./ViewerIcon";

export function ComparisonFieldsPane(props: FieldsPaneProps & { comparison: FieldComparison }) {
    const { comparison, review } = props;
    const comparable = comparison.comparable;
    const id = useId();
    const viewport = useRef<HTMLDivElement>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const settingsButton = useRef<HTMLButtonElement>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [choice, setChoice] = useState<{ context: object; filter: ComparisonFilter }>({ context: props.workflow.context, filter: "all" });
    const filter = comparable && choice.context === props.workflow.context ? choice.filter : "all";
    const entries = useMemo(() => fieldEntries(comparison.fields), [comparison]);
    const entryById = useMemo(() => new Map(entries.map(entry => [entry.field.id, entry])), [entries]);
    const [revision, setRevision] = useState(0);
    const onArrayReveal = useCallback(() => setRevision(value => value + 1), []);
    const pendingFocus = useRef<{ id: string; preferName: boolean } | null>(null);
    const dragging = useRef<string | null>(null);
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ id: string; placement: "before" | "after" } | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    useEffect(() => {
        setSettingsOpen(false); setNotice(null);
        dragging.current = null; setDragId(null); setDropTarget(null);
    }, [props.workflow.context]);
    const selected = props.selected && comparison.byFieldId.get(props.selected.id);
    const inlineArrays = useMemo(() => new Set(comparison.nodes.filter(node =>
        node.field.type === "array" && inlineArrayProjection(node.field)).map(node => node.field.id)), [comparison]);
    const search = useMemo(() => {
        const needle = review.query.trim().toLocaleLowerCase();
        const found = new Set<string>();
        for (const node of comparison.nodes) {
            if (node.children.length) continue;
            if (needle) {
                const values = [node.label, node.extracted].map(field => !field ? "" :
                    field.type === "object" ? collapsedValue(field) : displayValue(field));
                if (!`${fieldLabel(node.field)} ${node.path} ${values.join(" ")}`.toLocaleLowerCase().includes(needle)) continue;
            }
            if (props.tableScope && !props.tableScope.match.fields.some(field => comparison.byFieldId.get(field.id) === node)) continue;
            if (filter === "errors" && !isComparisonError(node.status)) continue;
            if (filter === "matched") {
                if (node.status !== "matched") continue;
                let array = node.array;
                while (array && !array.errors) array = array.array;
                if (array) continue;
            }
            found.add(node.field.id);
        }
        return found;
    }, [comparison, review.query, filter, props.settings.threshold, props.tableScope]);
    const visible = useMemo(() => {
        const result = new Set(search);
        for (const node of comparison.nodes.slice().reverse()) if (node.children.some(child => result.has(child.field.id))) result.add(node.field.id);
        return result;
    }, [comparison, search]);
    const filtering = filter !== "all" || Boolean(review.query.trim());
    const reorderReason = props.resetOrderDisabledReason ?? (filtering ? "Clear search and filters to reorder fields." : null);
    useFieldDragAutoScroll(viewport, dragId !== null && !reorderReason);
    const navigation = useMemo(() => orderedVisibleFields(comparison.fields, props.order, visible, filtering ? visible : review.expanded)
        .map(field => comparison.byFieldId.get(field.id)!), [comparison, props.order, visible, filtering, review.expanded]);
    const currentIndex = selected ? navigation.findIndex(node => node === selected ||
        (!filtering && !review.expanded.has(node.field.id) && selected.path.startsWith(`${node.path}/`))) : -1;
    const move = (from: string, to: string, placement?: "before" | "after"): void => {
        try {
            props.onOrder(moveField(entries, props.order, from, to, placement));
            setNotice("Field display order updated.");
        } catch (error) {
            setNotice(`Reorder failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    };
    const onFieldKey = (event: KeyboardEvent<HTMLDivElement>): void => {
        const trigger = event.target;
        if (event.defaultPrevented || !(trigger instanceof HTMLElement)) return;
        if (!filtering && !dragging.current && trigger instanceof HTMLButtonElement && toggleDisclosureOnArrow(event, trigger)) return;
        navigateFieldOnArrow(event, chooseNext);
        if (event.defaultPrevented) return;
        const fieldId = trigger.dataset.reviewFocus ?? trigger.dataset.fieldValueFocus;
        const node = fieldId ? comparison.byFieldId.get(fieldId) : undefined;
        if (!node) return;
        if (event.key === "Escape" && dragging.current) {
            event.preventDefault(); event.stopPropagation();
            dragging.current = null; setDragId(null); setDropTarget(null); setNotice("Reorder cancelled."); return;
        }
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault(); event.stopPropagation();
            const entry = entryById.get(node.field.id);
            if (!entry || entry.inArray || reorderReason) {
                setNotice(reorderReason ?? "Array rows and cells cannot be reordered."); return;
            }
            const siblings = orderedFields(entries.filter(item => item.parent === entry.parent)
                .map(item => item.field), entry.parent, props.order);
            const index = siblings.findIndex(item => item.id === node.field.id);
            const next = siblings[index + (event.key === "ArrowUp" ? -1 : 1)];
            if (next) move(node.field.id, next.id);
            return;
        }
        if (event.key === "F2") { event.preventDefault(); props.workflow.inspect(comparisonOriginal(comparison, node.field)); return; }
        if (event.shiftKey && event.key === "F10") {
            event.preventDefault(); props.onMenu(comparisonOriginal(comparison, node.field), trigger); return;
        }
        if (event.key === "Home" || event.key === "End") {
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-review-focus]")];
            const target = event.key === "Home" ? buttons[0] : buttons.at(-1);
            if (target) {
                event.preventDefault(); target.focus({ preventScroll: true }); revealFieldTarget(target, event.currentTarget);
            }
        }
    };
    const selectForNavigation = (node: FieldComparisonNode, field: CuField = comparisonOriginal(comparison, node.field),
        focus: "value" | "name" | null = "value"): void => {
        pendingFocus.current = focus ? { id: field.id, preferName: focus === "name" } : null;
        props.setReview(current => ({ ...current, focused: node.field.id }));
        props.onSelect(field);
    };
    const chooseNext = (direction: -1 | 1, focusedId?: string | null, trigger?: HTMLElement): void => {
        const focused = focusedId ? comparison.byFieldId.get(focusedId) : undefined;
        const focusedIndex = focused ? navigation.indexOf(focused) : -1;
        if (leaveRowsAtBoundary(focusedIndex, navigation.length, direction, props.onLeaveRows)) return;
        const index = focusedIndex >= 0 ? focusedIndex : currentIndex;
        const node = navigation[index < 0 ? direction > 0 ? 0 : navigation.length - 1 :
            (index + direction + navigation.length) % navigation.length];
        if (!node) return;
        const side = focused && trigger?.matches("button[data-field-value-focus]") ?
            (focused.label?.id === trigger.dataset.fieldValueFocus ? "label" : "extracted") : undefined;
        const field = side ? node[side] : undefined;
        selectForNavigation(node, field?.hasValue ? field : undefined, trigger ? "value" : null);
    };
    useLayoutEffect(() => {
        if (!props.selectionRequest || !props.selected || !selected) { pendingFocus.current = null; return; }
        if (props.handledReveal.current === props.selectionRequest) return;
        const fieldId = props.selected.id;
        const focus = pendingFocus.current?.id === fieldId ? pendingFocus.current : null;
        if (!focus) pendingFocus.current = null;
        if (!visible.has(selected.field.id)) {
            setNotice("The selected field is hidden by the current search or status filter.");
            props.handledReveal.current = props.selectionRequest;
            pendingFocus.current = null;
            return;
        }
        const parents = comparison.nodes.filter(node => selected.path.startsWith(`${node.path}/`));
        if (!focus && !filtering && parents.some(node => !review.expanded.has(node.field.id))) {
            props.setReview(current => ({ ...current, expanded: new Set([...current.expanded, ...parents.map(node => node.field.id)]) }));
            return;
        }
        const scroll = viewport.current;
        if (!scroll) return;
        const target = (focus && !focus.preferName ? fieldValueFocusTarget(scroll, fieldId) : undefined) ??
            [...scroll.querySelectorAll<HTMLButtonElement>("[data-source-field-id]")]
                .find(element => element.dataset.sourceFieldId === fieldId) ??
            fieldValueFocusTarget(scroll, fieldId);
        if (!target) return;
        revealFieldTarget(target, scroll, props.sourceSelection);
        if (focus) { pendingFocus.current = null; target.focus({ preventScroll: true }); }
        props.handledReveal.current = props.selectionRequest;
    }, [props.selectionRequest, props.selected, selected, visible, filtering, comparison, review.expanded, props.setReview,
        props.handledReveal, props.sourceSelection, revision]);
    const rows: ReactNode[] = [];
    const stack = orderedFields(comparison.fields, "$root", props.order).slice().reverse().map(field => ({
        node: comparison.byFieldId.get(field.id)!, depth: 0,
    }));
    while (stack.length) {
        const { node, depth } = stack.pop()!;
        if (!visible.has(node.field.id)) continue;
        const open = filtering || review.expanded.has(node.field.id);
        const selectedProxy = !open && selected?.path.startsWith(`${node.path}/`);
        const original = comparisonOriginal(comparison, node.field);
        const needsReview = node.extracted?.needsSourceReview === true;
        const hovered = props.hovered && comparison.byFieldId.get(props.hovered.id) === node;
        const entry = entryById.get(node.field.id);
        rows.push(<tr key={node.path} data-field-id={node.field.id} data-comparison-path={node.path}
            aria-level={depth + 1} aria-expanded={node.children.length ? open : undefined}
            className={`${node.children.length ? "is-group " : ""}${selected === node || selectedProxy ? "is-selected " : ""}` +
                `${selectedProxy ? "is-selection-proxy " : ""}` +
                `${dragId === node.field.id ? "is-dragging " : ""}` +
                `${dropTarget?.id === node.field.id ? `cu-drop-${dropTarget.placement} ` : ""}${hovered ? "is-hovered" : ""}`}
            onClick={event => {
                if (focusFieldRowOnClick(event)) props.onSelect(original);
            }}
            onDragOver={event => {
                const from = entryById.get(dragging.current ?? "");
                if (!reorderReason && entry && from?.parent === entry.parent && !entry.inArray &&
                    !from.inArray && from.field.id !== node.field.id) {
                    event.preventDefault();
                    const bounds = event.currentTarget.getBoundingClientRect();
                    const placement = event.clientY < bounds.y + bounds.height / 2 ? "before" : "after";
                    setDropTarget(current => current?.id === node.field.id && current.placement === placement ?
                        current : { id: node.field.id, placement });
                } else setDropTarget(null);
            }}
            onDrop={event => {
                event.preventDefault();
                if (dragging.current && !reorderReason) {
                    const bounds = event.currentTarget.getBoundingClientRect();
                    move(dragging.current, node.field.id, event.clientY < bounds.y + bounds.height / 2 ? "before" : "after");
                }
                dragging.current = null; setDragId(null); setDropTarget(null);
            }}>
            <td><div className="cu-field-name-content" style={{ paddingLeft: 8 + Math.min(depth, 10) * 15 }}
                onPointerMove={event => {
                    if (dragging.current || props.workflow.menuOpen.current) return;
                    if (event.target instanceof Element && event.target.closest("button:not(.cu-field-name)")) {
                        props.onLeave(original);
                    } else props.onHover(original);
                }}
                onPointerLeave={() => props.onLeave(original)}>
                <button type="button" className="cu-drag-handle" tabIndex={-1}
                    aria-label={`Reorder ${fieldLabel(node.field)}`}
                    title={reorderReason ?? (entry?.inArray ? "Array business rows and cells cannot be reordered." :
                        "Drag among siblings; Alt+Up/Down on the field also reorders.")}
                    disabled={Boolean(reorderReason || entry?.inArray)} draggable={!reorderReason && !entry?.inArray}
                    onDragStart={event => {
                        if (!entry) { event.preventDefault(); return; }
                        dragging.current = node.field.id; setDragId(node.field.id);
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", entry.path);
                        event.dataTransfer.setDragImage(event.currentTarget.closest("tr") ?? event.currentTarget, 12, 12);
                    }}
                    onDragEnd={() => { dragging.current = null; setDragId(null); setDropTarget(null); }}>
                    <ViewerIcon name="grip" />
                </button>
                {node.children.length ? <button type="button" className="cu-expand" aria-label={`${open ? "Collapse" : "Expand"} ${fieldDisplayName(node.field)}`}
                    aria-expanded={open} disabled={filtering} onClick={() => props.onExpansion(!open, node.field)}>
                    <ViewerIcon name={open ? "down" : "right"} /></button> : <span className="cu-expand-spacer" />}
                <button type="button" className={`cu-field-name${needsReview ? " needs-source-review" : ""}`} aria-label={fieldDisplayName(node.field)}
                    aria-description={needsReview ? SOURCE_REVIEW_DESCRIPTION : undefined}
                    aria-pressed={selected === node} title={needsReview ? `${fieldLabel(original)} — ${SOURCE_REVIEW_DESCRIPTION}` : fieldLabel(original)}
                    data-review-focus={original.id}
                    data-source-field-id={original.id}
                    aria-expanded={node.children.length ? open : undefined}
                    aria-keyshortcuts={node.children.length && !filtering ? "ArrowLeft ArrowRight" : undefined}
                    onFocus={() => { if (!props.restoringFocus.current) props.onHover(original, false); }}
                    onBlur={() => props.onLeave(original)}
                    onClick={() => {
                        if (!node.children.length) { props.onSelect(original); return; }
                        if (!filtering) props.onExpansion(!open, node.field);
                    }}>
                    {needsReview && <SourceReviewIcon />}
                    <span className={needsReview ? "cu-source-review-name" : undefined}>{fieldDisplayName(node.field)}</span>
                </button>
            </div></td>
            <td><ComparisonValue node={node} side="label" props={props} /></td>
            {comparable && <td><ComparisonValue node={node} side="extracted" props={props} /></td>}
        </tr>);
        if (!open || !node.children.length) continue;
        if (inlineArrays.has(node.field.id)) {
            rows.push(<tr key={`${node.path}:arrays`} className="cu-inline-detail-row"><td colSpan={comparable ? 3 : 2}>
                <ComparisonArrayTables node={node} comparison={comparison} props={props}
                    request={props.handledReveal.current !== props.selectionRequest ? props.selectionRequest : null}
                    onNavigate={(target, side) => {
                        const field = target[side];
                        if (!field?.hasValue || !visible.has(target.field.id)) return false;
                        selectForNavigation(target, field);
                        return true;
                    }}
                    onExit={direction => {
                        if (direction < 0) { selectForNavigation(node, undefined, "name"); return; }
                        const next = fieldAfterArray(navigation, node.path, item => item.path);
                        if (next) selectForNavigation(next);
                        else props.onLeaveRows?.(direction);
                    }}
                    onReveal={onArrayReveal} />
            </td></tr>);
        } else {
            const children = orderedFields(node.children.map(child => child.field), node.path, props.order).slice().reverse();
            stack.push(...children.map(field => ({ node: comparison.byFieldId.get(field.id)!, depth: depth + 1 })));
        }
    }
    const toggleFilter = (next: ComparisonFilter): void => setChoice({ context: props.workflow.context, filter: filter === next ? "all" : next });
    return <>
        <div className="cu-fields-scroll" ref={viewport} onKeyDown={onFieldKey}>
            <table className="cu-fields-table cu-comparison-fields" role="treegrid" aria-label={comparable ? "Compared fields" : "Labels"}>
                <colgroup><col style={{ width: comparable ? "30%" : "40%" }} /><col />
                    {comparable && <col style={{ width: "35%" }} />}</colgroup>
                <thead><tr><th scope="col">Field Name</th><th scope="col">Label Value</th>
                    {comparable && <th scope="col">Extracted Value</th>}</tr></thead>
                <tbody>{rows}</tbody>
            </table>
            {!navigation.length && <div className="cu-state"><h2>No matching fields</h2><p>No values match the current search and status filter.</p>
                <button type="button" onClick={() => {
                    searchInput.current?.focus({ preventScroll: true });
                    props.setReview(current => ({ ...current, query: "" }));
                    toggleFilter(filter);
                }}>Clear filters</button></div>}
        </div>
        {notice && <div className="cu-fields-status" role="status">{notice}</div>}
        <footer className="cu-fields-review-footer cu-aligned-search-footer" role="group" aria-label="Fields toolbar">
            <label className="cu-search-box"><ViewerIcon name="search" /><input ref={searchInput} type="search"
                aria-label={comparable ? "Search field names, label values or extracted values" : "Search labels or values"}
                aria-keyshortcuts={review.query ? undefined : "ArrowUp"}
                placeholder={comparable ? "Search field name, label value or extracted value..." : "Search label names or values..."}
                title={comparable ? "Search field name, label value or extracted value" : "Search label names or values"}
                value={review.query} onChange={event => props.setReview(current => ({ ...current, query: event.target.value }))} /></label>
            <div className="cu-field-navigation" role="group" aria-label="Field navigation">
                <button type="button" className="cu-icon-button" aria-label="Previous field" disabled={!navigation.length} onClick={() => chooseNext(-1)}><ViewerIcon name="left" /></button>
                <span aria-label="Current field position" aria-live="polite">{currentIndex < 0 ? "—" : currentIndex + 1} / {navigation.length}{comparable ? " fields" : ""}</span>
                <button type="button" className="cu-icon-button" aria-label="Next field" disabled={!navigation.length} onClick={() => chooseNext(1)}><ViewerIcon name="right" /></button>
            </div>
            <div className="cu-fields-toolbar-actions">
                {comparable && <div className="cu-comparison-filters">
                    <button type="button" className="cu-match-filter" aria-label={`Show matching fields (${comparison.matched} ${comparison.matched === 1 ? "value" : "values"})`}
                        style={{ background: FIELD_VALUE_COLORS.matched }}
                        aria-pressed={filter === "matched"} title="Matching leaf values in this content; array cells count individually."
                        onClick={() => toggleFilter("matched")}><ViewerIcon name="checkCircle" />{comparison.matched}</button>
                    <button type="button" className="cu-error-filter" aria-label={`Show incorrect fields (${comparison.errors} ${comparison.errors === 1 ? "value" : "values"})`}
                        style={{ background: FIELD_VALUE_COLORS.error }}
                        aria-pressed={filter === "errors"} title="Incorrect leaf values in this content; arrays with any error stay together."
                        onClick={() => toggleFilter("errors")}><ViewerIcon name="close" />{comparison.errors}</button>
                </div>}
                <button type="button" className="cu-icon-button" ref={settingsButton}
                    aria-label="Fields settings" aria-haspopup="dialog" aria-expanded={settingsOpen}
                    onClick={() => setSettingsOpen(open => !open)}><ViewerIcon name="settings" /></button>
            </div>
            {settingsOpen && settingsButton.current && <FieldsSettings id={`${id}-settings`} anchor={settingsButton.current}
                hideConfidence settings={props.settings} onSettings={props.onSettings} onResetOrder={() => props.onOrder({})}
                resetOrderDisabledReason={props.resetOrderDisabledReason} customizedFieldOrder={props.customizedFieldOrder}
                onObjectExpansion={props.onExpansion}
                objectExpansionDisabledReason={filtering ? "Clear search and filters before changing object expansion." : null}
                onClose={restore => { if (restore) settingsButton.current?.focus({ preventScroll: true }); setSettingsOpen(false); }} />}
        </footer>
    </>;
}
