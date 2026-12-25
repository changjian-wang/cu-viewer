import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { CuContent, CuField, CuParseIssue } from "../model/types";
import { fieldLabel, fieldRegions, flattenFields } from "../interaction/interaction";
import { applyObjectExpansion, defaultReviewSettings, copyValue } from "../interaction/reviewFields";
import { unavailableSourcePageMessage } from "../source/source";
import type { ValueWorkflow } from "../interaction/useValueWorkflow";
import { tableLocationMessage } from "../interaction/tableFields";
import type { TableFieldLocation } from "../interaction/tableFields";
import type { useReviewPreferences } from "../interaction/useReviewPreferences";
import { isFieldView } from "../model/resultViews";
import type { ResultTab, ResultView } from "../model/resultViews";
import { indexSchemaFields, resultFieldValuePath, schemaResultInstance } from "../model/schemaFields";
import type { AnalyzerDefinitionLoader, SchemaOnlyField } from "../model/schemaFields";
import type { LoadedSource } from "../source/source";
import { LazyMarkdownPane } from "./LazyMarkdownPane";
import type { MarkdownLineBreaks } from "../interaction/useMarkdownLineBreaks";
import type { MarkdownSourceNavigation } from "../model/markdownSources";
import type { TextRange } from "../model/textSearch";
import { ResultTabs } from "./ResultTabs";
import { FieldsPane, initialFieldsReview } from "./FieldsPane";
import type { FieldsReviewState } from "./FieldsPane";
import { ActionMenu } from "./ActionMenu";
import { ValueDetails } from "./ValueActions";
import { revealFieldTarget } from "../interaction/fieldNavigation";
import { arrowDirection, focusAdjacentNavigationTarget, focusFirstTabStop, focusNavigationTarget, isUnmodifiedKey,
    toggleDisclosureOnArrow } from "../interaction/keyboardNavigation";
import { useMarkdownDocument } from "../markdown/client";
import type { FieldComparison } from "../model/fieldComparison";
import type { JsonPaneState } from "./JsonPane";
import type { JsonSourceNavigation } from "./PagedJsonTree";
import { ContentsPicker } from "./ContentsPicker";

const JsonPane = lazy(() => import("./JsonPane").then(module => ({ default: module.JsonPane })));
const ParagraphsPane = lazy(() => import("./ParagraphsPane").then(module => ({ default: module.ParagraphsPane })));
const FiguresPane = lazy(() => import("./FiguresPane").then(module => ({ default: module.FiguresPane })));
const SignaturesPane = lazy(() => import("./SignaturesPane").then(module => ({ default: module.SignaturesPane })));
const InfoPane = lazy(() => import("./InfoPane").then(module => ({ default: module.InfoPane })));
const detailControls = "button[data-detail-group]:enabled, button[data-detail-id]";
const infoControls = ".cu-info-expander, .cu-info-token-summary";

interface ResultsPaneProps {
    result: unknown;
    loadAnalyzerDefinition?: AnalyzerDefinitionLoader | undefined;
    linkedFieldRequest?: number | undefined;
    onSelectLinkedField?: (field: CuField) => void;
    schemaOnlyField?: SchemaOnlyField | undefined;
    onSelectSchemaOnlyField?: (field: SchemaOnlyField) => void;
    tabs: readonly ResultTab[];
    entryRef?: ((entry: HTMLElement | null) => void) | undefined;
    onFocusSource?: () => boolean;
    jsonContext?: object;
    jsonSourceNavigation?: JsonSourceNavigation | undefined;
    hasLabels?: boolean;
    labelContent?: CuContent | undefined;
    labelLoading?: boolean;
    fieldContent?: CuContent | undefined;
    comparison?: FieldComparison | undefined;
    referenceMode?: boolean;
    fieldReview?: boolean;
    warning?: string | null;
    view: ResultView | undefined;
    onViewChange: (view: ResultView) => void;
    previewId: string | undefined;
    source?: LoadedSource | null | undefined;
    content: CuContent | undefined;
    issues: CuParseIssue[];
    error: string | null;
    selected: CuField | null;
    sourceLocation?: { pageNumber: number; request: number; status: "loading" | "ready" | "error" } | undefined;
    hovered: CuField | null;
    sourceReady: boolean;
    isPageAvailable: (pageNumber: number) => boolean;
    contents: CuContent[];
    contentIndex: number;
    onContentChange: (index: number) => void;
    hasContentPreview?: (content: CuContent) => boolean;
    onHover: (field: CuField, navigate?: boolean) => void;
    onLeave: (field: CuField) => void;
    onSelect: (field: CuField) => void;
    workflow: ValueWorkflow;
    preferences?: ReturnType<typeof useReviewPreferences>;
    markdownLineBreaks?: MarkdownLineBreaks | undefined;
    markdownSourceNavigation?: MarkdownSourceNavigation | undefined;
    onMarkdownSearchSource?: ((ranges: readonly TextRange[] | null) => void) | undefined;
    selectionRequest?: number | null;
    sourceSelection?: boolean;
    sourceTableSelection?: boolean;
    tableLocation?: TableFieldLocation | null;
    tableScope?: TableFieldLocation | null;
    onShowAllFields?: () => void;
    onLocate?: (field: CuField, regionIndex: number) => void;
    onDismissPreview?: () => void;
}

type SchemaEntry = { status: "loading"; controller: AbortController } |
    { status: "ready"; definition: object; viewState: JsonPaneState } |
    { status: "error"; message: string };

function initialJsonView(): JsonPaneState {
    return { tree: { nodes: new Map(), expansion: "root" }, scroll: { top: 0, left: 0 }, validation: null };
}

export function ResultsPane(props: ResultsPaneProps) {
    const { selected, sourceLocation } = props;
    const { pageNumber: locatedPage, request: locationRequest, status: locationStatus } = sourceLocation ?? {};
    const [selectionStatus, setSelectionStatus] = useState<{
        field: CuField | null; pageNumber?: number; request?: number;
    }>(() => ({ field: selected }));
    useEffect(() => {
        if (selected && locationStatus === "loading") return;
        setSelectionStatus(current => {
            if (selected && locationStatus === "ready" && locatedPage !== undefined && locationRequest !== undefined) {
                return current.request === locationRequest ? current :
                    { field: selected, pageNumber: locatedPage, request: locationRequest };
            }
            return current.field === selected ? current : { field: selected };
        });
    }, [selected, locatedPage, locationRequest, locationStatus]);
    const selectionText = selectionStatus.field
        ? `${selectionStatus.pageNumber === undefined ? "" : `Source page ${selectionStatus.pageNumber}. `}Pinned: ${fieldLabel(selectionStatus.field)}`
        : "No field selected";
    const jsonState = useMemo(initialJsonView, [props.result, props.jsonContext]);
    const [jsonFieldReveal, setJsonFieldReveal] = useState<{ context: object; field: CuField; path: string } | null>(null);
    const fieldSelectionForResult = useRef<CuField | null>(null);
    const { loadAnalyzerDefinition, contentIndex, linkedFieldRequest } = props;
    const schemaEntries = useMemo(() => new Map<number, SchemaEntry>(), [loadAnalyzerDefinition, props.result]);
    const panel = useRef<HTMLDivElement>(null);
    const [, refreshSchema] = useReducer((version: number) => version + 1, 0);
    useEffect(() => () => {
        for (const entry of schemaEntries.values()) if (entry.status === "loading") entry.controller.abort();
    }, [schemaEntries]);
    const schema = schemaEntries.get(contentIndex);
    const definition = schema?.status === "ready" ? schema.definition : undefined;
    const schemaFields = useMemo(() => definition ? indexSchemaFields(definition, props.content?.fields ?? []) : undefined,
        [definition, props.content]);
    const resultFields = useMemo(() => loadAnalyzerDefinition && props.content
        ? new Map(flattenFields(props.content.fields).map(field => [resultFieldValuePath(field), field])) : undefined,
    [loadAnalyzerDefinition, props.content]);
    const extracted = props.selected?.origin === "label" ? props.comparison?.byFieldId.get(props.selected.id)?.extracted ?? null : props.selected;
    const missingPath = props.schemaOnlyField && props.schemaOnlyField.definition === definition && !props.selected ?
        props.schemaOnlyField.path : undefined;
    const schemaPath = extracted ? schemaFields?.byResult.get(extracted.path) : missingPath;
    let schemaNotice: string | undefined;
    if (props.view === "schema" && definition) {
        if (missingPath) schemaNotice = "This schema field has no extracted instance in the current content.";
        else if (props.selected && !props.selected.detailView && !schemaPath) {
            schemaNotice = "The selected field has no matching extracted field definition.";
        } else if (schemaPath && extracted) {
            if (!extracted.hasValue) schemaNotice = "No value was extracted for this field.";
            else if (!fieldRegions(extracted).some(region => props.isPageAvailable(region.pageNumber))) {
                schemaNotice = "This field has no available source region in the current preview.";
            }
        }
    }
    const fetchAnalyzerConfig = (trigger: HTMLButtonElement): void => {
        const current = schemaEntries.get(contentIndex);
        if (!loadAnalyzerDefinition || current?.status === "loading" || current?.status === "ready") return;
        const controller = new AbortController();
        schemaEntries.set(contentIndex, { status: "loading", controller });
        refreshSchema();
        void loadAnalyzerDefinition(contentIndex, controller.signal).then(definition => {
            if (!controller.signal.aborted) {
                if (trigger.ownerDocument.activeElement === trigger && trigger.matches(":focus-visible")) {
                    panel.current?.focus({ preventScroll: true });
                }
                schemaEntries.set(contentIndex, { status: "ready", definition, viewState: initialJsonView() });
                refreshSchema();
            }
        }).catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                schemaEntries.set(contentIndex, { status: "error", message: failure instanceof Error ?
                    failure.message : "The analyzer definition could not be loaded." });
                refreshSchema();
            }
        });
    };
    const selectSchemaField = (path: string): void => {
        const candidates = schemaFields?.byDefinition.get(path);
        if (!definition || !candidates || !props.onSelectLinkedField || !props.onSelectSchemaOnlyField) {
            throw new Error("The selected analyzer field is not available.");
        }
        const field = schemaResultInstance(candidates, extracted, props.isPageAvailable);
        if (field) props.onSelectLinkedField(field);
        else props.onSelectSchemaOnlyField({ definition, path });
    };
    const content = isFieldView(props.view) ? props.fieldContent ?? props.content : props.content;
    const fieldTree = (props.fieldContent ?? props.content)?.fields;
    const customization = props.preferences?.customizedFieldOrder;
    const useCustomizedOrder = customization?.enabled ?? true;
    const resetOrderDisabledReason = (props.preferences?.orderReadOnly ?? true) ?
        "Field order is read-only. Check the configuration; controlled order requires onFieldOrderChange." :
        props.tableScope ? "Show all fields before reordering." :
            useCustomizedOrder ? null : "Turn on Use Customized Field Order before reordering.";
    const createReview = () => initialFieldsReview(fieldTree, props.preferences?.objectExpansion);
    const [review, setReview] = useState(createReview);
    const [reviewUsesCustomization, setReviewUsesCustomization] = useState(useCustomizedOrder);
    if (reviewUsesCustomization !== useCustomizedOrder) {
        setReviewUsesCustomization(useCustomizedOrder);
        setReview({ ...review, expanded: applyObjectExpansion(fieldTree ?? [], review.expanded, props.preferences?.objectExpansion) });
    }
    const [localSettings, setLocalSettings] = useState({ ...defaultReviewSettings });
    const [markdownChoice, setMarkdownChoice] = useState({ context: props.workflow.context, page: 0 });
    const { tabs, view } = props;
    const markdownContext = useMemo(() => ({}), [props.result, props.content, props.source]);
    const markdownClient = useMarkdownDocument(tabs.some(tab => tab.id === "markdown") ? props.content?.markdown : undefined,
        markdownContext);
    const markdownPage = markdownChoice.context === props.workflow.context ? markdownChoice.page : 0;
    useEffect(() => {
        // Parse in parallel with loading the lazy Markdown UI.
        if (view === "markdown") markdownClient?.ensure(markdownPage);
    }, [view, markdownClient, markdownPage]);
    const settings = props.preferences?.settings ?? localSettings;
    const restoringFocus = useRef(false);
    const pendingContentFocus = useRef<MutationObserver | null>(null);
    const scrollPositions = useMemo(() => new Map<string, { top: number; left: number }>(), [props.workflow.context]);
    const tableScroll = useMemo(() => new Map<string, number>(), [props.workflow.context]);
    const fieldsReveal = useRef<number | null>(null);
    const paragraphsReveal = useRef<number | null>(null);
    const figuresReveal = useRef<number | null>(null);
    const tableViewRequest = useRef<number | null>(null);
    const skipFieldsRestore = useRef<number | null>(null);
    const scopeSnapshot = useRef<{
        expanded: FieldsReviewState["expanded"]; focused: string | null;
        position: { top: number; left: number }; arrays: Map<string, number>;
    } | null>(null);
    const pendingScopeRestore = useRef<typeof scopeSnapshot.current>(null);
    const fieldsContext = useRef(props.workflow.context);
    if (fieldsContext.current !== props.workflow.context) {
        fieldsContext.current = props.workflow.context; fieldsReveal.current = null;
        paragraphsReveal.current = null;
        figuresReveal.current = null;
        tableViewRequest.current = null; skipFieldsRestore.current = null;
        fieldSelectionForResult.current = null;
        scopeSnapshot.current = null; pendingScopeRestore.current = null;
    }
    if (props.tableScope && !scopeSnapshot.current) {
        pendingScopeRestore.current = null;
        const scroll = panel.current?.querySelector<HTMLElement>(".cu-fields-scroll");
        const arrays = new Map(tableScroll);
        panel.current?.querySelectorAll<HTMLElement>("[data-array-id]").forEach(element => {
            if (element.dataset.arrayId) arrays.set(element.dataset.arrayId, element.scrollLeft);
        });
        scopeSnapshot.current = { expanded: new Set(review.expanded), focused: review.focused, arrays,
            position: scroll ? { top: scroll.scrollTop, left: scroll.scrollLeft } :
                scrollPositions.get("fields:0") ?? { top: 0, left: 0 } };
    } else if (!props.tableScope && scopeSnapshot.current) {
        const snapshot = scopeSnapshot.current;
        scopeSnapshot.current = null;
        tableScroll.clear();
        snapshot.arrays.forEach((value, key) => tableScroll.set(key, value));
        scrollPositions.set("fields:0", snapshot.position);
        pendingScopeRestore.current = props.sourceSelection ? null : snapshot;
        // Restore base expansion before Fields can consume a fresh source-selection request.
        setReview({ ...review, expanded: snapshot.expanded, focused: snapshot.focused });
    }
    const tabBaseId = useId();
    const hasFieldsTab = tabs.some(tab => tab.id === "fields");
    const tableMessage = !hasFieldsTab && props.tableLocation ? tableLocationMessage(props.tableLocation) : null;
    const activeTab = tabs.find(tab => tab.id === view);
    useEffect(() => {
        setReview(createReview());
    }, [props.workflow.context]);
    const changeExpansion = (open: boolean, group?: CuField): void => {
        const groups = group ? [group] : flattenFields([...(fieldTree ?? [])])
            .filter(field => field.type === "object" && field.children.length);
        setReview(current => {
            const expanded = new Set(current.expanded);
            for (const field of groups) {
                if (open) expanded.add(field.id); else expanded.delete(field.id);
            }
            return { ...current, expanded };
        });
        // Related-table review restores its pre-scope expansion on exit.
        if (!props.tableScope) props.preferences?.changeObjectExpansion(groups, open);
    };
    const restoreFieldFocus = (field: CuField, trigger?: HTMLElement): void => {
        const controls = [...(panel.current?.querySelectorAll<HTMLElement>("[data-review-focus]") ?? [])];
        const direct = trigger?.isConnected ? trigger : controls.find(item => item.dataset.reviewFocus === field.id);
        const element = direct ?? controls.filter(item => field.id.startsWith(`${item.dataset.reviewFocus}/`)).at(-1) ??
            panel.current?.querySelector<HTMLInputElement>('input[type="search"]');
        restoringFocus.current = true;
        element?.focus({ preventScroll: true });
        const viewport = !direct && element?.closest<HTMLElement>(".cu-fields-scroll");
        if (viewport && element) revealFieldTarget(element, viewport);
        restoringFocus.current = false;
    };
    const closeMenu = (restore: boolean): void => {
        if (restore && props.workflow.menu) restoreFieldFocus(props.workflow.menu.field, props.workflow.menu.trigger);
        props.workflow.closeMenu();
    };
    const openMenu = (field: CuField, trigger: HTMLElement): void => {
        if (props.onDismissPreview) props.onDismissPreview(); else props.onLeave(field);
        props.workflow.openMenu(field, trigger);
    };
    const changeView = (next: ResultView): void => {
        if (next !== view) {
            const fromFields = isFieldView(view) && props.selected === fieldSelectionForResult.current &&
                !props.sourceSelection && !props.sourceTableSelection;
            setJsonFieldReveal(next === "result" && props.selected && extracted && !extracted.detailView &&
                (fromFields || (view === "schema" && schemaPath)) ?
                { context: props.workflow.context, field: props.selected, path: extracted.path } : null);
            if (next === "fields" && linkedFieldRequest !== undefined && linkedFieldRequest !== fieldsReveal.current) {
                skipFieldsRestore.current = linkedFieldRequest;
            }
            fieldSelectionForResult.current = null;
        }
        if (view !== "result" && view !== "schema") {
            panel.current?.querySelectorAll<HTMLElement>(".cu-fields-scroll, .cu-rich-result-scroll, .cu-table-scroll").forEach((element, index) => {
                scrollPositions.set(`${view}:${index}`, { top: element.scrollTop, left: element.scrollLeft });
            });
        }
        panel.current?.querySelectorAll<HTMLElement>("[data-array-id]").forEach(element => {
            if (element.dataset.arrayId) tableScroll.set(element.dataset.arrayId, element.scrollLeft);
        });
        props.onViewChange(next);
    };
    useLayoutEffect(() => {
        const request = props.selectionRequest;
        if (!hasFieldsTab || !props.sourceTableSelection || !props.tableLocation || !request ||
            request === tableViewRequest.current) return;
        tableViewRequest.current = request;
        if (view !== "fields") {
            skipFieldsRestore.current = request;
            changeView("fields");
        }
    }, [hasFieldsTab, props.selectionRequest, props.sourceTableSelection, props.tableLocation, view]);
    useLayoutEffect(() => {
        const element = panel.current;
        if (!element || !view || view === "result" || view === "schema") return;
        if (view === "fields" && skipFieldsRestore.current === props.selectionRequest && skipFieldsRestore.current !== null) {
            skipFieldsRestore.current = null;
            return;
        }
        let observer: MutationObserver | undefined;
        const restore = (): boolean => {
            const targets = element.querySelectorAll<HTMLElement>(".cu-fields-scroll, .cu-rich-result-scroll, .cu-table-scroll");
            targets.forEach((scroll, index) => {
                const position = scrollPositions.get(`${view}:${index}`);
                if (position) { scroll.scrollTop = position.top; scroll.scrollLeft = position.left; }
            });
            if (targets.length) observer?.disconnect();
            return targets.length > 0;
        };
        if (!restore()) {
            observer = new MutationObserver(restore);
            observer.observe(element, { childList: true, subtree: true });
        }
        return () => observer?.disconnect();
    }, [view, scrollPositions]);
    useLayoutEffect(() => {
        const snapshot = pendingScopeRestore.current, scroll = panel.current?.querySelector<HTMLElement>(".cu-fields-scroll");
        if (!snapshot || props.tableScope || !scroll) return;
        pendingScopeRestore.current = null;
        scroll.scrollTop = snapshot.position.top; scroll.scrollLeft = snapshot.position.left;
        scroll.querySelectorAll<HTMLElement>("[data-array-id]").forEach(element => {
            if (element.dataset.arrayId) element.scrollLeft = snapshot.arrays.get(element.dataset.arrayId) ?? 0;
        });
    });
    const panelId = `${tabBaseId}-panel`;
    const cancelContentFocus = (): void => {
        pendingContentFocus.current?.disconnect();
        pendingContentFocus.current = null;
    };
    useEffect(() => cancelContentFocus, [view, props.workflow.context]);
    const focusActiveTab = (): boolean => focusNavigationTarget(
        panel.current?.parentElement?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]'),
    );
    const leaveRows = (direction: -1 | 1): boolean => {
        if (direction < 0) return focusActiveTab();
        const footer = panel.current?.querySelector<HTMLElement>(".cu-fields-review-footer") ?? null;
        return focusNavigationTarget(footer?.querySelector<HTMLInputElement>('input[type="search"]')) || focusFirstTabStop(footer);
    };
    const focusContent = (): boolean => {
        cancelContentFocus();
        const element = panel.current;
        if (!element) return false;
        const hasJsonTree = view === "result" || (view === "schema" && schema?.status === "ready");
        const selector = view === "fields" ? ".cu-field-name" : view === "markdown" ? '[aria-label="Markdown content"]' :
            hasJsonTree ? ".cu-json-toggle, .cu-json-tree > [role='treeitem'][tabindex]" : view === "info" ?
                `${infoControls}, .cu-info-footer button` : detailControls;
        const focusPreferred = (): boolean => focusNavigationTarget(element.querySelector<HTMLElement>(selector));
        if (focusPreferred()) return true;
        if ((hasJsonTree || view === "markdown" || view === "paragraphs" || view === "figures" || view === "signatures" || view === "info") &&
            focusNavigationTarget(element)) {
            const observer = new MutationObserver(() => {
                if (element.ownerDocument.activeElement !== element || focusPreferred() ||
                    element.querySelector(".cu-state.cu-error")) cancelContentFocus();
            });
            pendingContentFocus.current = observer;
            observer.observe(element, { childList: true, subtree: true });
            return true;
        }
        return focusFirstTabStop(element) || focusNavigationTarget(element);
    };
    return <section className="cu-fields-pane" aria-label="Extraction results" ref={props.entryRef}
        tabIndex={props.entryRef ? -1 : undefined} aria-keyshortcuts={props.entryRef ? "ArrowLeft ArrowDown" : undefined}
        onKeyDown={event => {
            if (event.target === event.currentTarget && isUnmodifiedKey(event, "ArrowDown") && focusContent()) {
                event.preventDefault();
            }
        }}>
        {props.contents.length > 1 && <ContentsPicker contents={props.contents} index={props.contentIndex}
            hasPreview={props.hasContentPreview} onChange={props.onContentChange} />}
        <ResultTabs tabs={tabs} view={view} baseId={tabBaseId} panelId={panelId} onViewChange={changeView}
            onFocusSource={props.onFocusSource} onFocusContent={focusContent} />
        <span className="cu-visually-hidden" role="status" aria-atomic="true">
            <span key={selectionStatus.request}>{selectionText}</span>
        </span>
        <div
            id={panelId}
            role="tabpanel"
            aria-labelledby={view ? `${tabBaseId}-${view}` : undefined}
            aria-label={view ? undefined : "Result status"}
            tabIndex={0}
            className="cu-result-panel"
            ref={panel}
            onBlur={event => {
                if (event.target === event.currentTarget) cancelContentFocus();
            }}
            onKeyDown={event => {
                const { target, currentTarget } = event;
                if (event.defaultPrevented || !(target instanceof HTMLElement) || !currentTarget.contains(target) ||
                    target.closest('dialog, [role="dialog"], [role="menu"]')) return;
                const button = target instanceof HTMLButtonElement ? target : null;
                const toolbar = button?.closest(".cu-fields-review-footer, .cu-markdown-toolbar, .cu-result-pagination");
                const rowSelector = target.matches(detailControls) ? detailControls :
                    view === "info" && target.matches(infoControls) ? infoControls : null;
                if (button?.matches("[data-detail-group], .cu-info-expander") && toggleDisclosureOnArrow(event, button)) return;
                const vertical = arrowDirection(event, "vertical");
                if (vertical) {
                    const up = vertical < 0;
                    if (up && target instanceof HTMLInputElement && target.type === "search" &&
                        !target.value && target.closest(".cu-fields-review-footer")) {
                        const rows = currentTarget.querySelectorAll<HTMLElement>(isFieldView(view) ?
                            ".cu-fields-scroll [data-review-focus]" : detailControls);
                        const last = rows[rows.length - 1];
                        if (last && focusNavigationTarget(last)) {
                            const scroll = last.closest<HTMLElement>(".cu-fields-scroll");
                            if (scroll) revealFieldTarget(last, scroll);
                            event.preventDefault();
                        } else if (focusActiveTab()) event.preventDefault();
                        return;
                    }
                    if ((target === currentTarget && (up ? focusActiveTab() : focusContent())) ||
                        (rowSelector && (focusAdjacentNavigationTarget(currentTarget.querySelectorAll<HTMLElement>(rowSelector), target, vertical) ||
                            leaveRows(vertical))) ||
                        (up && (toolbar || target.matches(".cu-issues > summary, .cu-table-scope button, .cu-state button") ||
                            (view === "markdown" && target.matches('[aria-label="Markdown content"]') && target.scrollTop <= 0)) &&
                            focusActiveTab())) event.preventDefault();
                    return;
                }
                const horizontal = arrowDirection(event, "horizontal");
                if (toolbar && horizontal && focusAdjacentNavigationTarget(
                    [...toolbar.querySelectorAll<HTMLElement>("button, input, select")].filter(control => !control.closest('[role="dialog"]')),
                    target, horizontal,
                )) { event.preventDefault(); return; }
                if ((view !== "paragraphs" && view !== "figures") || event.defaultPrevented ||
                    event.nativeEvent.isComposing || event.altKey || event.shiftKey ||
                    !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f" ||
                    (event.target instanceof Element && event.target.closest('[role="dialog"]'))) return;
                const search = event.currentTarget.querySelector<HTMLInputElement>('input[type="search"]');
                if (!search) return;
                event.preventDefault();
                search.focus();
            }}
            onScrollCapture={event => {
                if (view === "result" || view === "schema" || !(event.target instanceof HTMLElement)) return;
                const elements = [...event.currentTarget.querySelectorAll(".cu-fields-scroll, .cu-rich-result-scroll, .cu-table-scroll")];
                const index = elements.indexOf(event.target);
                if (index >= 0) scrollPositions.set(`${view}:${index}`, { top: event.target.scrollTop, left: event.target.scrollLeft });
            }}
        >
            {view !== "schema" && props.error && <div className="cu-state cu-error" role="alert">
                <h2>{props.hasLabels ? "Labels could not be read" : "Result could not be read"}</h2><p>{props.error}</p>
            </div>}
            {view !== "schema" && props.warning && <div className="cu-inline-error" role="alert">{props.warning}</div>}
            {view === "fields" && props.labelLoading && <div className="cu-state" role="status">Loading labels and PDF geometry...</div>}
            {!props.error && !content && view !== "info" && !props.hasLabels && <div className="cu-state">
                <h2>No extracted fields</h2><p>The source can still be inspected. Inspect the original data in Result.</p>
            </div>}
            {view !== "schema" && props.issues.length > 0 && <details className="cu-issues"><summary>{props.issues.length} {props.hasLabels ? "label" : "result"} warnings</summary>
                <ul>{props.issues.map((issue, index) => <li key={index}><strong>{issue.code}</strong>: {issue.message} <code>{issue.path}</code></li>)}</ul>
            </details>}
            {isFieldView(view) && content && !props.labelLoading && <FieldsPane fields={content.fields}
                settings={props.referenceMode ? { ...settings, columns: 2 } : settings} labelMode={Boolean(props.referenceMode)}
                comparison={props.comparison} fieldReview={props.fieldReview}
                onSettings={props.preferences?.changeSettings ?? setLocalSettings}
                order={props.preferences?.order ?? {}} onOrder={props.preferences?.changeOrder ?? (() => {})}
                resetOrderDisabledReason={resetOrderDisabledReason}
                customizedFieldOrder={customization && props.tableScope ?
                    { ...customization, disabledReason: "Show all fields before changing field customization." } : customization}
                review={review} setReview={setReview} onExpansion={changeExpansion}
                selected={props.selected} hovered={props.hovered} workflow={props.workflow} menuId={`${tabBaseId}-value-menu`}
                onMenu={openMenu} onHover={props.onHover} onLeave={props.onLeave} onSelect={field => {
                    fieldSelectionForResult.current = field;
                    props.onSelect(field);
                }}
                onLeaveRows={leaveRows}
                restoringFocus={restoringFocus} tableScroll={tableScroll} selectionRequest={props.selectionRequest ?? null} handledReveal={fieldsReveal}
                sourceSelection={Boolean(props.sourceSelection || props.sourceTableSelection || linkedFieldRequest)} tableLocation={props.tableLocation ?? null}
                tableSelection={props.sourceTableSelection ?? false} tableScope={props.tableScope ?? null}
                onShowAllFields={props.onShowAllFields}
                preferenceError={Boolean(props.preferences?.storageError)} />}
            {view === "markdown" && <LazyMarkdownPane markdown={props.content?.markdown} content={props.content} source={props.source ?? null}
                {...(markdownClient ? { client: markdownClient } : {})}
                lineBreaks={props.markdownLineBreaks}
                sourceNavigation={props.markdownSourceNavigation}
                onSearchSource={props.onMarkdownSearchSource}
                pageIndex={markdownPage}
                onPageChange={page => setMarkdownChoice({ context: props.workflow.context, page })} />}
            {view === "result" && <Suspense fallback={<div className="cu-state" role="status">Loading Result view…</div>}>
                <JsonPane value={props.result} viewState={jsonState} sourceNavigation={props.jsonSourceNavigation} onLeaveRows={leaveRows}
                    fieldPath={linkedFieldRequest !== undefined && extracted ? resultFieldValuePath(extracted) :
                        jsonFieldReveal?.context === props.workflow.context && jsonFieldReveal.field === props.selected ?
                            jsonFieldReveal.path : undefined}
                    fieldRequest={linkedFieldRequest}
                    fieldActions={resultFields && props.onSelectLinkedField ? {
                        label: "Select extracted field for Config", icon: "link", paths: resultFields, select: path => {
                            const field = resultFields.get(path);
                            if (!field) throw new Error("The selected extracted field is not available.");
                            props.onSelectLinkedField?.(field);
                        },
                    } : undefined} />
            </Suspense>}
            {view === "schema" && (schema?.status === "ready" ? <>
                {schemaNotice && <div className="cu-json-location-status" role="status">{schemaNotice}</div>}
                <Suspense fallback={<div className="cu-state" role="status">Loading Config view…</div>}>
                    <JsonPane key={contentIndex} value={schema.definition} viewState={schema.viewState} schema onLeaveRows={leaveRows}
                        fieldPath={schemaPath} fieldRequest={linkedFieldRequest}
                        fieldActions={schemaFields ? { label: "Select schema field", paths: schemaFields.byDefinition,
                            select: selectSchemaField } : undefined} />
                </Suspense>
            </> : <div className="cu-state">
                {schema?.status === "error" && <p role="alert">{schema.message}</p>}
                {schema?.status === "loading" && <p role="status">Loading analyzer configuration…</p>}
                <button type="button" onClick={event => fetchAnalyzerConfig(event.currentTarget)}
                    aria-disabled={schema?.status === "loading" || undefined}>
                    {props.content?.fields.length ? "Extract schema" : "Get Analyzer Configuration"}
                </button>
            </div>)}
            {view && !isFieldView(view) && view !== "markdown" && view !== "result" && view !== "schema" && <Suspense
                fallback={<div className="cu-state" role="status">Loading {activeTab?.label} view…</div>}>
                {view === "paragraphs" && <ParagraphsPane paragraphs={props.content?.paragraphs ?? []}
                    selected={props.selected} hovered={props.hovered} previewId={props.previewId}
                    selectionRequest={props.selectionRequest ?? null} sourceSelection={props.sourceSelection ?? false}
                    handledReveal={paragraphsReveal}
                    onHover={props.onHover} onLeave={props.onLeave} onSelect={props.onSelect} />}
                {view === "figures" && props.content && <FiguresPane figures={props.content.figures ?? []}
                    content={props.content} source={props.source ?? null} selected={props.selected} hovered={props.hovered}
                    onHover={props.onHover} onLeave={props.onLeave} onSelect={props.onSelect}
                    selectionRequest={props.selectionRequest ?? null} sourceSelection={props.sourceSelection ?? false}
                    handledReveal={figuresReveal} />}
                {view === "signatures" && props.content && <SignaturesPane signatures={props.content.signatures ?? []}
                    content={props.content} source={props.source ?? null} selected={props.selected} onSelect={props.onSelect} />}
                {view === "info" && <InfoPane result={props.result} />}
            </Suspense>}
            {tableMessage && <div className="cu-fields-status" role="status">{tableMessage}</div>}
            <ValueDetails workflow={props.workflow} threshold={settings.threshold} onClose={() => {
                if (props.workflow.inspected) restoreFieldFocus(props.workflow.inspected);
                props.workflow.closeDetails();
            }} />
            {props.workflow.feedback && <div className={`cu-copy-feedback${props.workflow.feedback.status === "error" ? " cu-inline-error" : ""}`}
                role={props.workflow.feedback.status === "error" ? "alert" : "status"}>
                {props.workflow.feedback.message}
                {props.workflow.feedback.status === "error" && <pre tabIndex={0}>{copyValue(props.workflow.feedback.field)}</pre>}
            </div>}
        </div>
        {props.workflow.menu && <ActionMenu id={`${tabBaseId}-value-menu`} label="Value actions" kind="value"
            anchor={props.workflow.menu.trigger} onClose={closeMenu}
            actions={[
                ...(fieldRegions(props.workflow.menu.field).length ?
                    [...new Set(fieldRegions(props.workflow.menu.field).map(region => region.pageNumber))].map(pageNumber => ({
                        label: `Locate on page ${pageNumber}`,
                        icon: "locate" as const,
                        disabled: !props.sourceReady || !props.isPageAvailable(pageNumber),
                        title: !props.sourceReady ? "Source is not ready for navigation." :
                            !props.isPageAvailable(pageNumber) ? unavailableSourcePageMessage(pageNumber) : undefined,
                        run: () => {
                            const field = props.workflow.menu?.field;
                            if (field) {
                                const index = fieldRegions(field).findIndex(region => region.pageNumber === pageNumber);
                                if (props.onLocate) props.onLocate(field, index); else props.onSelect(field);
                            }
                        },
                    })) : [{ label: "No source region", icon: "locate" as const, disabled: true, run: () => {} }]),
                { label: "View full value and confidence", icon: "info", run: () => { if (props.workflow.menu) props.workflow.inspect(props.workflow.menu.field); } },
                { label: "Copy value", icon: "copy", disabled: !props.workflow.menu.field.hasValue,
                    run: () => { if (props.workflow.menu) void props.workflow.copy(props.workflow.menu.field); } },
            ]} />}
    </section>;
}
