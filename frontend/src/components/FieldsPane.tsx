import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, KeyboardEvent, ReactNode, SetStateAction } from "react";
import type { ViewerFieldOrder } from "../index";
import { displayValue, fieldDisplayName, fieldLabel, fieldRegions } from "../interaction/interaction";
import { emphasizeFieldTarget, fieldAfterArray, fieldValueFocusTarget, focusFieldRowOnClick, navigateArrayOnArrow,
    navigateFieldOnArrow, revealFieldTarget } from "../interaction/fieldNavigation";
import { leaveRowsAtBoundary, toggleDisclosureOnArrow } from "../interaction/keyboardNavigation";
import { useFieldDragAutoScroll } from "../interaction/useFieldDragAutoScroll";
import { appearance, collapsedReturnedValue, confidenceDescription, extractedValueTitle, fieldEntries, formatScore, initialExpandedFields, inlineArrayProjection, isFieldGroup,
    isTableValue, leafFields, matchingLeaves, moveField, orderedFields, orderedVisibleFields, SOURCE_REVIEW_DESCRIPTION, standaloneFieldAppearance,
    visibleFieldIds } from "../interaction/reviewFields";
import type { ObjectExpansion, ReviewSettings } from "../interaction/reviewFields";
import type { ValueWorkflow } from "../interaction/useValueWorkflow";
import { tableFieldIds, tableLocationMessage } from "../interaction/tableFields";
import type { TableFieldLocation } from "../interaction/tableFields";
import type { CuField } from "../model/types";
import { ResizeHandle } from "./ResizeHandle";
import { ValueMenuTrigger } from "./ValueActions";
import { SourceReviewIcon, ViewerIcon } from "./ViewerIcon";
import { FieldsSettings } from "./FieldsSettings";
import type { CustomizedFieldOrderControl } from "./FieldsSettings";
import type { FieldComparison } from "../model/fieldComparison";
import { ComparisonFieldsPane } from "./ComparisonFieldsPane";

export interface FieldsReviewState {
    expanded: Set<string>;
    query: string;
    focused: string | null;
}

export const initialFieldsReview = (fields: readonly CuField[] = [], objectExpansion?: ObjectExpansion): FieldsReviewState =>
    ({ expanded: initialExpandedFields(fields, objectExpansion), query: "", focused: null });

export interface FieldsPaneProps {
    comparison?: FieldComparison | undefined;
    labelMode?: boolean;
    fieldReview?: boolean | undefined;
    fields: readonly CuField[];
    settings: ReviewSettings;
    onSettings: (settings: ReviewSettings) => void;
    order: ViewerFieldOrder;
    onOrder: (order: ViewerFieldOrder) => void;
    resetOrderDisabledReason: string | null;
    customizedFieldOrder?: CustomizedFieldOrderControl | undefined;
    review: FieldsReviewState;
    setReview: Dispatch<SetStateAction<FieldsReviewState>>;
    onExpansion: (open: boolean, group?: CuField) => void;
    selected: CuField | null;
    hovered: CuField | null;
    workflow: ValueWorkflow;
    menuId: string;
    onMenu: (field: CuField, trigger: HTMLElement) => void;
    onHover: (field: CuField, navigate?: boolean) => void;
    onLeave: (field: CuField) => void;
    onSelect: (field: CuField) => void;
    restoringFocus: { current: boolean };
    tableScroll: Map<string, number>;
    selectionRequest: number | null;
    sourceSelection: boolean;
    tableLocation: TableFieldLocation | null;
    tableSelection: boolean;
    tableScope: TableFieldLocation | null;
    onShowAllFields?: (() => void) | undefined;
    onLeaveRows?: ((direction: -1 | 1) => boolean) | undefined;
    handledReveal: { current: number | null };
    preferenceError: boolean;
}

export function FieldsPane(props: FieldsPaneProps) {
    return props.comparison ? <ComparisonFieldsPane {...props} comparison={props.comparison} /> :
        <StandardFieldsPane {...props} />;
}

function StandardFieldsPane(props: FieldsPaneProps) {
    const { settings, fields, review } = props;
    const related = useMemo(() => new Set(props.tableLocation?.match.fields.map(field => field.id) ?? []), [props.tableLocation]);
    const relatedTargets = useMemo(() => new Set(props.tableLocation?.match.targets.map(field => field.id) ?? []), [props.tableLocation]);
    const relatedBlock = useMemo(() => props.tableLocation ? tableFieldIds(props.tableLocation.match) : new Set<string>(), [props.tableLocation]);
    const scopeIds = useMemo(() => props.tableScope ? tableFieldIds(props.tableScope.match) : null, [props.tableScope]);
    const id = useId();
    const descriptionId = (field: CuField): string => `${id}-value-${encodeURIComponent(field.id)}`;
    const description = (field: CuField, summary?: string, hasSource = fieldRegions(field).length > 0): string => {
        const value = summary ?? displayValue(field);
        return `${value ? `${value} · ` : ""}${isFieldGroup(field) ? `Group of descendant ${props.labelMode ? "labels" : "fields"}` :
            props.labelMode ? "Reference label (not compared)" : confidenceDescription(field, settings.threshold)}${hasSource ? "" : " · No source region"}${
                relatedBlock.has(field.id) ? " · Related to the current source table" : ""}${
                field.needsSourceReview ? ` · ${SOURCE_REVIEW_DESCRIPTION}` : ""}`;
    };
    const viewport = useRef<HTMLDivElement>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const nameButtons = useRef(new Map<string, HTMLButtonElement>());
    const pendingFocus = useRef<{ id: string; force: boolean } | null>(null);
    const emphasis = useRef<Animation[]>([]);
    const dragging = useRef<string | null>(null);
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ id: string; placement: "before" | "after" } | null>(null);
    const [size, setSize] = useState({ width: 440, height: 0 });
    const [notice, setNotice] = useState<string | null>(null);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const settingsButton = useRef<HTMLButtonElement>(null);
    const closeSettings = (restore: boolean): void => {
        if (restore) settingsButton.current?.focus({ preventScroll: true });
        setSettingsOpen(false);
    };
    useEffect(() => {
        setSettingsOpen(false);
        dragging.current = null; setDragId(null); setDropTarget(null);
    }, [props.workflow.context]);
    const entries = useMemo(() => fieldEntries(fields), [fields]);
    const byId = useMemo(() => new Map(entries.map(entry => [entry.field.id, entry])), [entries]);
    const matches = useMemo(() => {
        const found = matchingLeaves(fields, review.query, false, false, settings.threshold, scopeIds ?? undefined);
        return scopeIds ? new Set([...found].filter(id => scopeIds.has(id))) : found;
    }, [fields, review.query, settings.threshold, scopeIds]);
    const visible = useMemo(() => visibleFieldIds(fields, matches), [fields, matches]);
    const filtering = Boolean(review.query.trim());
    const navigation = useMemo(() => orderedVisibleFields(fields, props.order, visible, filtering ? visible : review.expanded),
        [fields, props.order, visible, filtering, review.expanded]);
    const tabStop = useMemo(() => {
        let fallback = navigation[0]?.id;
        if (review.focused === null) return fallback;
        for (const { id } of navigation) {
            if (review.focused === id) return id;
            if (review.focused.startsWith(`${id}/`)) fallback = id;
        }
        return fallback;
    }, [navigation, review.focused]);
    const currentIndex = navigation.findIndex(field => field.id === props.selected?.id ||
        (!filtering && isFieldGroup(field) && !review.expanded.has(field.id) && props.selected?.id.startsWith(`${field.id}/`)));
    const reorderReason = props.resetOrderDisabledReason ?? (filtering ? "Clear search and filters to reorder fields." : null);
    useFieldDragAutoScroll(viewport, dragId !== null && !reorderReason);
    const columnWidth = size.width * (settings.columns === 3 ? 0.83 : 1);
    const selectedGroup = props.selected && isFieldGroup(props.selected) ? props.selected : null;
    const highlightedBlock = props.fieldReview && selectedGroup?.type === "object" ? null : selectedGroup;
    const hiddenGroupCount = props.tableLocation ? props.tableLocation.match.fields.filter(field => !visible.has(field.id)).length :
        selectedGroup ? leafFields([selectedGroup]).filter(field => !matches.has(field.id)).length :
        props.selected && byId.has(props.selected.id) && !matches.has(props.selected.id) ? 1 : 0;
    const tableMessage = props.tableLocation ? tableLocationMessage(props.tableLocation) : null;
    useLayoutEffect(() => {
        const element = viewport.current;
        if (!element) return;
        const measure = (): void => setSize(current => {
            const width = element.clientWidth || 440, height = element.clientHeight;
            return current.width === width && current.height === height ? current : { width, height };
        });
        const observer = new ResizeObserver(measure);
        measure();
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useLayoutEffect(() => () => { emphasis.current.forEach(animation => animation.cancel()); }, []);
    const revealButton = (button: HTMLElement, comfortable = false): HTMLElement | null => {
        if (!viewport.current) return null;
        const target = revealFieldTarget(button, viewport.current, comfortable);
        const wrapper = button.closest<HTMLElement>("[data-array-id]");
        if (wrapper?.dataset.arrayId) props.tableScroll.set(wrapper.dataset.arrayId, wrapper.scrollLeft);
        return target;
    };
    useLayoutEffect(() => {
        const request = pendingFocus.current;
        if (!request) return;
        pendingFocus.current = null;
        const button = (request.force ? fieldValueFocusTarget(viewport.current, request.id) : undefined) ??
            nameButtons.current.get(request.id);
        if (!button) return;
        const active = button.ownerDocument.activeElement;
        if (!request.force && active !== button.ownerDocument.body &&
            active?.closest("[data-field-id]")?.getAttribute("data-field-id") !== request.id) return;
        props.restoringFocus.current = true;
        button.focus({ preventScroll: true });
        props.restoringFocus.current = false;
    }, [props.order, props.selectionRequest, review.expanded, props.restoringFocus]);
    useLayoutEffect(() => {
        if (!props.selectionRequest || !props.selected) {
            emphasis.current.forEach(animation => animation.cancel()); emphasis.current = []; return;
        }
        if (props.handledReveal.current === props.selectionRequest) return;
        emphasis.current.forEach(animation => animation.cancel()); emphasis.current = [];
        const targets = props.tableSelection && props.tableLocation ? props.tableLocation.match.targets : [props.selected];
        const ids = new Set(targets.filter(field => visible.has(field.id)).map(field => field.id));
        const groups = entries.filter(entry => isFieldGroup(entry.field) && targets.some(field => visible.has(field.id) &&
            (field.id.startsWith(`${entry.field.id}/`) || (props.tableSelection && field === entry.field))));
        const displayed = !props.tableSelection &&
            (fieldValueFocusTarget(viewport.current, props.selected.id) || nameButtons.current.has(props.selected.id));
        if (!filtering && !displayed && groups.some(entry => !review.expanded.has(entry.field.id))) {
            props.setReview(current => ({ ...current, expanded: new Set([...current.expanded, ...groups.map(entry => entry.field.id)]) }));
            return;
        }
        const buttons = [...(viewport.current?.querySelectorAll<HTMLButtonElement>("[data-review-focus]") ?? [])]
            .filter(button => ids.has(button.dataset.reviewFocus ?? ""));
        const button = buttons[0];
        const target = button ? revealButton(button, props.sourceSelection) : null;
        if (button && !target) return;
        if (target && props.tableSelection && viewport.current && target.nextElementSibling?.classList.contains("cu-inline-detail-row")) {
            const header = viewport.current.querySelector(".cu-fields-table > thead th")?.getBoundingClientRect();
            if (header) viewport.current.scrollTop += target.getBoundingClientRect().top - header.bottom - 8;
        }
        props.handledReveal.current = props.selectionRequest;
        if (target && props.sourceSelection) for (const button of buttons) {
            const element = button.closest<HTMLElement>(button.closest(".cu-inline-table-wrap") ? "td" : "tr");
            if (element) {
                const animation = emphasizeFieldTarget(element);
                if (animation) emphasis.current.push(animation);
            }
        }
    }, [props.selectionRequest, props.sourceSelection, props.selected, props.tableLocation, props.tableSelection, review.expanded, visible, filtering, entries, props.handledReveal, size]);
    const setFocus = (id: string): void => props.setReview(current => current.focused === id ? current : { ...current, focused: id });
    const move = (from: string, to: string, placement?: "before" | "after"): void => {
        try {
            pendingFocus.current = { id: from, force: false };
            props.onOrder(moveField(entries, props.order, from, to, placement));
            setNotice("Field display order updated.");
        } catch (error) {
            setNotice(`Reorder failed: ${error instanceof Error ? error.message : String(error)}`);
        }
    };
    const onFieldKey = (event: KeyboardEvent<HTMLElement>, field: CuField): void => {
        if (event.key === "Escape" && dragging.current) {
            event.preventDefault(); event.stopPropagation();
            dragging.current = null; setDragId(null); setDropTarget(null); setNotice("Reorder cancelled."); return;
        }
        if (!filtering && !dragging.current && event.currentTarget instanceof HTMLButtonElement &&
            toggleDisclosureOnArrow(event, event.currentTarget)) return;
        if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault(); event.stopPropagation();
            const entry = byId.get(field.id);
            if (!entry || entry.inArray || reorderReason) { setNotice(reorderReason ?? "Array rows and cells cannot be reordered."); return; }
            const siblings = orderedFields(entries.filter(item => item.parent === entry.parent).map(item => item.field), entry.parent, props.order);
            const index = siblings.findIndex(item => item.id === field.id);
            const next = siblings[index + (event.key === "ArrowUp" ? -1 : 1)];
            if (next) move(field.id, next.id);
            return;
        }
        if (event.key === "F2") { event.preventDefault(); props.workflow.inspect(field); return; }
        if (event.shiftKey && event.key === "F10") { event.preventDefault(); props.onMenu(field, event.currentTarget); return; }
        if (event.key === "Home" || event.key === "End") {
            const buttons = [...(viewport.current?.querySelectorAll<HTMLButtonElement>("[data-review-focus]") ?? [])];
            const next = event.key === "Home" ? buttons[0] : buttons.at(-1);
            if (next) { event.preventDefault(); next.focus({ preventScroll: true }); revealButton(next); }
        }
    };
    const selectForNavigation = (field: CuField, moveFocus: boolean): void => {
        pendingFocus.current = moveFocus ? { id: field.id, force: true } : null;
        props.setReview(current => ({ ...current, focused: field.id }));
        props.onSelect(field);
    };
    const chooseNext = (direction: -1 | 1, focusedId?: string | null, trigger?: HTMLElement): void => {
        const focusedIndex = focusedId ? navigation.findIndex(field => field.id === focusedId) : -1;
        if (leaveRowsAtBoundary(focusedIndex, navigation.length, direction, props.onLeaveRows)) return;
        const index = focusedIndex >= 0 ? focusedIndex : currentIndex;
        const field = navigation[index < 0 ? direction > 0 ? 0 : navigation.length - 1 :
            (index + direction + navigation.length) % navigation.length];
        if (field) selectForNavigation(field, trigger !== undefined);
    };
    const valueTitle = (field: CuField): string => props.labelMode ? "Reference label value" :
        props.fieldReview ? extractedValueTitle(field, settings.threshold) : confidenceDescription(field, settings.threshold);
    const value = (field: CuField, inline = false): ReactNode => {
        const style = appearance(field, inline || isTableValue(field), settings, props.labelMode);
        return <span className={`cu-value-chip${!field.hasValue ? " is-missing" : ""}`}
            style={!props.fieldReview && style.low ? {
                background: field.needsSourceReview ? undefined : `var(--cu-field-error-fill, ${style.background})`,
                color: `var(--cu-field-value-text, ${style.color})`,
            } : undefined}
            title={valueTitle(field)}>{displayValue(field)}</span>;
    };
    const valueStyle = (field: CuField) => {
        const needsReview = field.needsSourceReview && !props.labelMode;
        if (!props.fieldReview && !needsReview) return undefined;
        const { background, color, boxShadow } = standaloneFieldAppearance(field, settings, props.labelMode);
        return { background, color: field.hasValue ? color : undefined, boxShadow };
    };
    const reviewClass = props.fieldReview ? " cu-comparison-value" : "";
    const cell = (field: CuField): ReactNode => <div
        className={`cu-cell-content${reviewClass}${field.needsSourceReview ? " cu-array-review-value" : ""}`} style={valueStyle(field)}
        data-field-id={field.id} data-field-type={field.type}
        onPointerMove={() => { if (!props.workflow.menuOpen.current) props.onHover(field); }}
        onPointerLeave={() => props.onLeave(field)}
        onFocus={() => { if (!props.restoringFocus.current && !props.workflow.menuOpen.current) { setFocus(field.id); props.onHover(field, false); } }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) props.onLeave(field); }}>
        {field.needsSourceReview && <SourceReviewIcon />}
        <button type="button" className="cu-cell-value" aria-label={`Select value of ${fieldLabel(field)}`}
            aria-keyshortcuts={fieldRegions(field).length ? "Shift+ArrowLeft" : undefined}
            aria-describedby={descriptionId(field)}
            title={props.fieldReview && !props.labelMode ? valueTitle(field) :
                field.needsSourceReview ? SOURCE_REVIEW_DESCRIPTION : undefined}
            aria-pressed={props.selected?.id === field.id} data-review-focus={matches.has(field.id) ? field.id : undefined}
            data-field-value-focus={field.id}
            tabIndex={tabStop === field.id ? 0 : -1}
            ref={button => { if (button) nameButtons.current.set(field.id, button); else nameButtons.current.delete(field.id); }}
            onKeyDown={event => onFieldKey(event, field)} onClick={() => props.onSelect(field)}>{value(field, true)}</button>
        <ValueMenuTrigger field={field} workflow={props.workflow} menuId={props.menuId} onOpen={props.onMenu} />
        <span className="cu-visually-hidden" id={descriptionId(field)}>{description(field)}</span>
    </div>;
    const renderArray = (field: CuField): ReactNode | null => {
        const projection = inlineArrayProjection(field);
        if (!projection || field.children.length === 0) return null;
        const selectedRow = projection.rows.find(row => [...row.cells.values()].some(child => child.id === props.selected?.id));
        const selectedColumn = selectedRow && [...selectedRow.cells].find(([, child]) => child.id === props.selected?.id)?.[0];
        const groupMember = highlightedBlock && (field.id === highlightedBlock.id || field.id.startsWith(`${highlightedBlock.id}/`));
        return <tr className={`cu-inline-detail-row${relatedBlock.has(field.id) ? " is-table-block" : ""}${groupMember ? " is-group-member" : ""}`} key={`${field.id}:grid`}><td colSpan={settings.columns}>
            <div className="cu-inline-table-wrap" data-array-id={field.id} ref={element => { if (element) element.scrollLeft = props.tableScroll.get(field.id) ?? 0; }}
                onScroll={event => { props.tableScroll.set(field.id, event.currentTarget.scrollLeft); }}
                onKeyDown={event => navigateArrayOnArrow(event, projection, next => {
                    if (!matches.has(next.id)) return false;
                    selectForNavigation(next, true);
                    return true;
                }, ({ axis, direction }) => {
                    if (axis === "horizontal") return;
                    const next = direction < 0 ? field : fieldAfterArray(navigation, field.id, item => item.id);
                    if (next) selectForNavigation(next, true);
                    else props.onLeaveRows?.(direction);
                })}>
                <table className="cu-items-table" aria-label={`${fieldLabel(field)} values`}>
                    <thead><tr><th scope="col">#</th>{projection.columns.map(column => <th key={column.key} scope="col"
                        className={column.key === selectedColumn ? "is-location-column" : undefined}>{column.label}</th>)}</tr></thead>
                    <tbody>{projection.rows.map(row => {
                        if (![...row.cells.values()].some(child => matches.has(child.id))) return null;
                        return <tr key={row.field.id} data-array-row={row.index}><th scope="row"
                            className={[row === selectedRow ? "is-location-row" : "",
                                groupMember ? "is-group-member" : "",
                                relatedBlock.has(row.field.id) ? "is-table-context" : ""].filter(Boolean).join(" ")}>{row.index + 1}</th>{projection.columns.map(column => {
                            const child = row.cells.get(column.key);
                            return <td key={column.key} className={[child && !matches.has(child.id) ? "is-context-value" : "",
                                child && child.id === props.selected?.id ? "is-selected-cell" : "",
                                child && child.id === props.hovered?.id ? "is-hovered-cell" : "",
                                groupMember ? "is-group-member" : "",
                                child && relatedBlock.has(child.id) ? "is-table-related-cell" : ""].filter(Boolean).join(" ")}
                                onClick={event => {
                                    if (child && !(event.target instanceof Element && event.target.closest("button"))) props.onSelect(child);
                                }}>
                                {child ? cell(child) : <span className="cu-value-chip is-missing cu-missing-cell">{displayValue()}</span>}
                            </td>;
                        })}</tr>;
                    })}</tbody>
                </table>
            </div>
        </td></tr>;
    };
    const renderRows = (siblings: readonly CuField[], depth: number, parent: string, inArray: boolean): ReactNode[] => {
        const sorted = inArray ? [...siblings] : orderedFields(siblings, parent, props.order);
        return sorted.flatMap((field): ReactNode[] => {
            if (!visible.has(field.id)) return [];
            const entry = byId.get(field.id)!;
            const group = isFieldGroup(field);
            const open = filtering || review.expanded.has(field.id);
            const collapsed = group && (!open || !field.children.length);
            const summary = group ? collapsed ? collapsedReturnedValue(field, scopeIds ?? undefined) : displayValue(field) : undefined;
            const name = fieldDisplayName(field);
            const hasSource = fieldRegions(field).length > 0;
            const shortcuts = [group && field.children.length && !filtering ? "ArrowLeft ArrowRight" : "",
                hasSource ? "Shift+ArrowLeft" : ""].filter(Boolean).join(" ");
            const member = highlightedBlock && field.id.startsWith(`${highlightedBlock.id}/`);
            const selectedProxy = Boolean(group && !open && props.selected?.id.startsWith(`${field.id}/`));
            const hovered = props.hovered?.id === field.id ||
                (group && !open && props.hovered?.id.startsWith(`${field.id}/`));
            const selected = props.selected?.id === field.id || relatedTargets.has(field.id) ||
                (group && !open && (props.selected?.id.startsWith(`${field.id}/`) ||
                    props.tableLocation?.match.fields.some(child => child.id.startsWith(`${field.id}/`))));
            const expand = (): void => {
                if (!field.children.length) { props.workflow.inspect(field); return; }
                if (!filtering) props.onExpansion(!open, field);
            };
            const row = <tr key={field.id} aria-level={depth + 1} aria-expanded={group && field.children.length ? open : undefined}
                data-field-id={field.id} data-field-depth={depth} data-field-type={field.type}
                className={[group ? "is-group" : "", selected ? "is-selected" : "", member ? "is-group-member" : "",
                    selectedGroup?.id === field.id ? "is-group-selected" : "", related.has(field.id) ? "is-table-related" : "",
                    selectedProxy ? "is-selection-proxy" : "",
                    relatedBlock.has(field.id) ? "is-table-block" : "", props.selected?.id === field.id && !group ? "is-current-value" : "",
                    dragId === field.id ? "is-dragging" : "",
                    dropTarget?.id === field.id ? `cu-drop-${dropTarget.placement}` : "",
                    hovered ? "is-hovered" : ""].filter(Boolean).join(" ")}
                onPointerMove={() => { if (!props.workflow.menuOpen.current) props.onHover(field); }}
                onPointerLeave={() => props.onLeave(field)}
                onFocus={event => {
                    if (!props.restoringFocus.current && !props.workflow.menuOpen.current && !event.currentTarget.contains(event.relatedTarget)) props.onHover(field, false);
                }}
                onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) props.onLeave(field); }}
                onClick={event => { if (focusFieldRowOnClick(event)) props.onSelect(field); }}
                onDragOver={event => {
                    const from = entries.find(item => item.field.id === dragging.current);
                    if (!reorderReason && from?.parent === entry.parent && !entry.inArray && !from.inArray && from.field.id !== field.id) {
                        event.preventDefault();
                        const bounds = event.currentTarget.getBoundingClientRect();
                        const placement = event.clientY < bounds.y + bounds.height / 2 ? "before" : "after";
                        setDropTarget(current => current?.id === field.id && current.placement === placement ? current : { id: field.id, placement });
                    } else setDropTarget(null);
                }}
                onDrop={event => {
                    event.preventDefault();
                    if (dragging.current && !reorderReason) {
                        const bounds = event.currentTarget.getBoundingClientRect();
                        move(dragging.current, field.id, event.clientY < bounds.y + bounds.height / 2 ? "before" : "after");
                    }
                    dragging.current = null; setDragId(null); setDropTarget(null);
                }}>
                <td><div className="cu-field-name-content" style={{ paddingLeft: 5 + Math.min(depth, 10) * 15 }}>
                    <button type="button" className="cu-drag-handle" tabIndex={-1}
                        aria-label={`Reorder ${fieldLabel(field)}`} title={reorderReason ?? (entry.inArray ? "Array business rows and cells cannot be reordered." : "Drag among siblings; Alt+Up/Down on the field also reorders.")}
                        disabled={Boolean(reorderReason || entry.inArray)} draggable={!reorderReason && !entry.inArray}
                        onKeyDown={event => onFieldKey(event, field)}
                        onDragStart={event => {
                            dragging.current = field.id; setDragId(field.id);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", entry.path);
                            event.dataTransfer.setDragImage(event.currentTarget.closest("tr") ?? event.currentTarget, 12, 12);
                        }} onDragEnd={() => { dragging.current = null; setDragId(null); setDropTarget(null); }}><ViewerIcon name="grip" /></button>
                    {group && field.children.length ? <button type="button" className="cu-expand" tabIndex={-1}
                        aria-label={`${open ? "Collapse" : "Expand"} ${name}`} aria-expanded={open} disabled={filtering}
                        title={filtering ? "Automatically expanded while filtering." : undefined} onClick={expand}
                        onKeyDown={event => onFieldKey(event, field)}><ViewerIcon name={open ? "down" : "right"} /></button> :
                        <span className="cu-expand-spacer" />}
                    <button type="button" className={`cu-field-name${field.needsSourceReview ? " needs-source-review" : ""}`} data-review-focus={field.id}
                        aria-describedby={descriptionId(field)}
                        aria-keyshortcuts={shortcuts || undefined}
                        aria-pressed={group ? undefined : props.selected?.id === field.id}
                        aria-expanded={group && field.children.length ? open : undefined}
                        aria-label={name} title={field.needsSourceReview ? `${fieldLabel(field)} — ${SOURCE_REVIEW_DESCRIPTION}` : fieldLabel(field)}
                        tabIndex={tabStop === field.id ? 0 : -1}
                        ref={button => { if (button) nameButtons.current.set(field.id, button); else nameButtons.current.delete(field.id); }}
                        onFocus={() => setFocus(field.id)} onKeyDown={event => onFieldKey(event, field)}
                        onClick={() => group ? expand() : props.onSelect(field)}>
                        {field.needsSourceReview && <SourceReviewIcon />}
                        <span className={field.needsSourceReview ? "cu-source-review-name" : undefined}>{name}</span>
                    </button>
                </div></td>
                <td><div className={`cu-field-value-content${reviewClass}`} style={valueStyle(field)}>
                    {collapsed ? <button type="button" className="cu-field-value cu-summary-value" tabIndex={-1}
                        data-field-value-focus={field.id} onKeyDown={event => onFieldKey(event, field)}
                        aria-label={`View full value of ${fieldLabel(field)}`} aria-describedby={descriptionId(field)}
                        title="View full value and confidence (F2)"
                        onClick={() => props.workflow.inspect(field, true)}>{field.hasValue ?
                            summary ?? <span className="cu-value-chip is-missing cu-summary-placeholder">{displayValue()}</span> : value(field)}</button> :
                        group ? <span className="cu-summary-value">{summary}</span> :
                        <button type="button" className="cu-field-value" tabIndex={-1} aria-label={`Select value of ${fieldLabel(field)}`}
                            aria-keyshortcuts={hasSource ? "Shift+ArrowLeft" : undefined}
                            aria-describedby={descriptionId(field)} data-field-value-focus={field.id}
                            onKeyDown={event => onFieldKey(event, field)}
                            aria-pressed={props.selected?.id === field.id} onClick={() => props.onSelect(field)}>{value(field)}</button>}
                    {(!group || !hasSource) && <ValueMenuTrigger field={field} workflow={props.workflow} menuId={props.menuId} onOpen={props.onMenu} />}
                    <span className="cu-visually-hidden" id={descriptionId(field)}>{description(field, collapsed ? summary ?? displayValue() : undefined, hasSource)}</span>
                </div></td>
                {settings.columns === 3 && <td className="cu-confidence" title={group ? undefined : confidenceDescription(field, settings.threshold)}>
                    {group ? null : field.confidence !== undefined ? formatScore(field.confidence, settings.threshold) : "N/A"}</td>}
            </tr>;
            const grid = group && open && field.type === "array" ? renderArray(field) : null;
            return [row, ...(group && open ? grid ? [grid] : renderRows(field.children, depth + 1, entry.path, inArray || field.type === "array") : [])];
        });
    };
    const rows = renderRows(fields, 0, "$root", false);
    return <>
        {props.tableScope && <div className="cu-table-scope" role="status">
                <span title="Only related fields are shown. Existing search and filters still apply.">{props.tableScope.table.name} · Related fields only</span>
                <button type="button" className="cu-text-button" aria-label="Show all fields" disabled={!props.onShowAllFields}
                    title={props.onShowAllFields ? undefined : "Scope exit is unavailable in this host."} onClick={() => {
                    props.onShowAllFields?.();
                    searchInput.current?.focus({ preventScroll: true });
                }}>Show all</button>
        </div>}
        <div className="cu-fields-scroll" ref={viewport} onKeyDown={event => navigateFieldOnArrow(event, chooseNext)}>
            <table className={`cu-fields-table${props.fieldReview ? " cu-field-review-fields" : ""}`} role="treegrid" aria-label={props.labelMode ? "Labels" : "Extracted fields"}>
                <colgroup><col style={{ width: `${settings.fieldRatio * (settings.columns === 3 ? 83 : 100)}%` }} /><col />
                    {settings.columns === 3 && <col style={{ width: "17%" }} />}</colgroup>
                <thead><tr><th scope="col">Field<ResizeHandle label="Field column width" className="cu-column-resizer"
                    value={columnWidth * settings.fieldRatio} min={columnWidth * 0.25} max={columnWidth * 0.7}
                    step={12} defaultValue={columnWidth * 0.46}
                    onChange={next => props.onSettings({ ...settings, fieldRatio: next / columnWidth })} /></th>
                    <th scope="col">{props.labelMode ? "Label Value" : "Value"}</th>{settings.columns === 3 && <th scope="col">Confidence</th>}</tr></thead>
                <tbody>{rows}</tbody>
            </table>
            {fields.length === 0 ? <div className="cu-state"><h2>{props.labelMode ? "No labels" : "No extracted fields"}</h2>
                <p>{props.labelMode ? "The local label file has no fields." : "This content has no extracted fields. Original table data remains available in Result."}</p></div> :
            matches.size === 0 && <div className="cu-state"><h2>{props.labelMode ? "No matching labels" : "No matching fields"}</h2><p>No values match the current search and filters.</p>
                <button type="button" onClick={() => {
                    searchInput.current?.focus({ preventScroll: true });
                    props.setReview(current => ({ ...current, query: "" }));
                }}>Clear filters</button></div>}
        </div>
        {(tableMessage || hiddenGroupCount > 0 || notice || props.preferenceError) && <div className="cu-fields-status"
            role="status">
            {props.preferenceError ? "Preferences were not saved. See the warning above." : tableMessage}
            {hiddenGroupCount > 0 && <span>{hiddenGroupCount} selected {props.labelMode ? "labels" : "fields"} are hidden by filters.</span>}
            {notice && <span>{notice}</span>}
        </div>}
        <footer className="cu-fields-review-footer cu-aligned-search-footer" role="group"
            aria-label={props.labelMode ? "Label toolbar" : "Fields toolbar"} onKeyDown={event => {
            if (event.key === "Escape" && settingsOpen) {
                event.preventDefault(); event.stopPropagation(); closeSettings(true);
            }
        }}>
            <label className="cu-search-box" title={props.labelMode ? "Search label names or values" : "Search field names or values"}><ViewerIcon name="search" />
                <input ref={searchInput} type="search" aria-label={props.labelMode ? "Search labels or values" : "Search fields or values"}
                    aria-keyshortcuts={review.query ? undefined : "ArrowUp"}
                    placeholder={props.labelMode ? "Search label names or values..." : "Search field names or values..."} value={review.query}
                    onChange={event => props.setReview(current => ({ ...current, query: event.target.value }))} /></label>
            <div className="cu-field-navigation" role="group" aria-label={props.labelMode ? "Label navigation" : "Field navigation"}>
                <button type="button" className="cu-icon-button" aria-label={props.labelMode ? "Previous label" : "Previous field"} disabled={!navigation.length}
                    title={navigation.length ? props.labelMode ? "Previous label" : "Previous field" :
                        props.labelMode ? "No matching labels" : "No matching fields"}
                    onClick={() => chooseNext(-1)}><ViewerIcon name="left" /></button>
                <span aria-label={props.labelMode ? "Current label position" : "Current field position"} aria-live="polite"
                    title={`${navigation.length} visible ${props.labelMode ? "labels" : "fields"} in this navigation range.${
                        currentIndex < 0 ? " No field selected in this navigation range." : ""}`}>
                    {currentIndex < 0 ? "—" : currentIndex + 1} / {navigation.length} {props.labelMode ? "labels" : "fields"}
                </span>
                <button type="button" className="cu-icon-button" aria-label={props.labelMode ? "Next label" : "Next field"} disabled={!navigation.length}
                    title={navigation.length ? props.labelMode ? "Next label" : "Next field" :
                        props.labelMode ? "No matching labels" : "No matching fields"}
                    onClick={() => chooseNext(1)}><ViewerIcon name="right" /></button>
            </div>
            <div className="cu-fields-toolbar-actions">
                <button type="button" className="cu-icon-button cu-fields-settings-trigger"
                    ref={settingsButton} aria-label={props.labelMode ? "Label settings" : "Fields settings"} aria-haspopup="dialog" aria-expanded={settingsOpen}
                    aria-controls={settingsOpen ? `${id}-settings` : undefined}
                    title={props.labelMode ? "Label settings" : "Fields settings"}
                    onClick={() => setSettingsOpen(current => !current)}><ViewerIcon name="settings" /></button>
            </div>
            {settingsOpen && settingsButton.current && <FieldsSettings id={`${id}-settings`} anchor={settingsButton.current}
                hideConfidence={Boolean(props.labelMode)}
                labelMode={Boolean(props.labelMode)}
                settings={settings} onSettings={props.onSettings}
                onResetOrder={() => props.onOrder({})}
                resetOrderDisabledReason={props.resetOrderDisabledReason} customizedFieldOrder={props.customizedFieldOrder}
                onObjectExpansion={props.onExpansion}
                objectExpansionDisabledReason={filtering ? "Clear search before expanding or collapsing object fields." : null}
                onClose={closeSettings} />}
        </footer>
    </>;
}
