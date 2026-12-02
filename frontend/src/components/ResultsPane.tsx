import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CuApiVersion, CuContent, CuField, CuParseIssue } from "../model/types";
import { fieldLabel, fieldRegions, flattenFields } from "../interaction/interaction";
import { applyObjectExpansion, defaultReviewSettings, copyValue } from "../interaction/reviewFields";
import { unavailableSourcePageMessage } from "../source/source";
import type { ValueWorkflow } from "../interaction/useValueWorkflow";
import { tableLocationMessage } from "../interaction/tableFields";
import type { TableFieldLocation } from "../interaction/tableFields";
import type { useReviewPreferences } from "../interaction/useReviewPreferences";
import { availableResultTabs, isFieldView } from "../model/resultViews";
import type { ResultView } from "../model/resultViews";
import type { LoadedSource } from "../source/source";
import { ResultTabs } from "./ResultTabs";
import { FieldsPane, initialFieldsReview } from "./FieldsPane";
import type { FieldsReviewState } from "./FieldsPane";
import { ActionMenu } from "./ActionMenu";
import { ValueDetails } from "./ValueActions";
import { revealFieldTarget } from "../interaction/fieldNavigation";
import { useMarkdownDocument } from "../markdown/client";
import type { FieldComparison } from "../model/fieldComparison";
import type { JsonPaneState } from "./JsonPane";
import type { JsonSourceNavigation } from "./PagedJsonTree";

const MarkdownPane = lazy(() => import("./MarkdownPane").then(module => ({ default: module.MarkdownPane })));
const JsonPane = lazy(() => import("./JsonPane").then(module => ({ default: module.JsonPane })));
const ParagraphsPane = lazy(() => import("./ParagraphsPane").then(module => ({ default: module.ParagraphsPane })));
const FiguresPane = lazy(() => import("./FiguresPane").then(module => ({ default: module.FiguresPane })));
const SignaturesPane = lazy(() => import("./SignaturesPane").then(module => ({ default: module.SignaturesPane })));
const InfoPane = lazy(() => import("./InfoPane").then(module => ({ default: module.InfoPane })));

interface ResultsPaneProps {
    result: unknown;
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
    apiVersion?: CuApiVersion | undefined;
    content: CuContent | undefined;
    issues: CuParseIssue[];
    error: string | null;
    selected: CuField | null;
    hovered: CuField | null;
    sourceReady: boolean;
    isPageAvailable: (pageNumber: number) => boolean;
    contents: CuContent[];
    contentIndex: number;
    onContentChange: (index: number) => void;
    onHover: (field: CuField, navigate?: boolean) => void;
    onLeave: (field: CuField) => void;
    onSelect: (field: CuField) => void;
    onClear: () => void;
    workflow: ValueWorkflow;
    preferences?: ReturnType<typeof useReviewPreferences>;
    selectionRequest?: number | null;
    sourceSelection?: boolean;
    sourceTableSelection?: boolean;
    tableLocation?: TableFieldLocation | null;
    tableScope?: TableFieldLocation | null;
    onShowAllFields?: () => void;
    onLocate?: (field: CuField, regionIndex: number) => void;
    onDismissPreview?: () => void;
}

export function ResultsPane(props: ResultsPaneProps) {
    const jsonState = useMemo<JsonPaneState>(() => ({
        tree: { nodes: new Map(), expansion: "root" }, scroll: { top: 0, left: 0 }, validation: null,
    }), [props.result, props.jsonContext]);
    const [jsonFieldReveal, setJsonFieldReveal] = useState<{ context: object; field: CuField; path: string } | null>(null);
    const fieldSelectionForResult = useRef<CuField | null>(null);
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
    const markdownContext = useMemo(() => ({}), [props.result, props.content, props.source]);
    const markdownClient = useMarkdownDocument(props.content?.markdown, markdownContext);
    const markdownPage = markdownChoice.context === props.workflow.context ? markdownChoice.page : 0;
    const { view } = props;
    useEffect(() => {
        // Parse in parallel with loading the lazy Markdown UI.
        if (view === "markdown") markdownClient?.ensure(markdownPage);
    }, [view, markdownClient, markdownPage]);
    const settings = props.preferences?.settings ?? localSettings;
    const restoringFocus = useRef(false);
    const panel = useRef<HTMLDivElement>(null);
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
    const tabs = useMemo(() => availableResultTabs(props.content, props.result, props.apiVersion, props.hasLabels && props.contentIndex === 0),
        [props.content, props.result, props.apiVersion, props.hasLabels, props.contentIndex]);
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
            const field = isFieldView(view) && next === "result" && props.selected === fieldSelectionForResult.current &&
                !props.sourceSelection && !props.sourceTableSelection ? props.selected : null;
            const extracted = field?.origin === "label" ? props.comparison?.byFieldId.get(field.id)?.extracted : field;
            setJsonFieldReveal(field && extracted && !extracted.detailView ?
                { context: props.workflow.context, field, path: extracted.path } : null);
            fieldSelectionForResult.current = null;
        }
        if (view !== "result") {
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
        if (!element || !view || view === "result") return;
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
    const contentSelector = props.contents.length > 1 && <label className="cu-content-selector">Content
        <select aria-label="Result content" value={props.contentIndex} onChange={event => props.onContentChange(Number(event.target.value))}>
            {props.contents.map((content, index) => <option key={content.id} value={index}>
                {index + 1}: {content.kind}{content.startPageNumber ? ` · p. ${content.startPageNumber}` : ""}
            </option>)}
        </select>
    </label>;
    return <section className="cu-fields-pane" aria-label="Extraction results">
        {contentSelector}
        <ResultTabs tabs={tabs} view={view} baseId={tabBaseId} panelId={panelId} onViewChange={changeView} />
        <span className="cu-visually-hidden" role="status">{props.selected ? `Pinned: ${fieldLabel(props.selected)}` : "No field selected"}</span>
        <div
            id={panelId}
            role="tabpanel"
            aria-labelledby={view ? `${tabBaseId}-${view}` : undefined}
            aria-label={view ? undefined : "Result status"}
            tabIndex={0}
            className="cu-result-panel"
            ref={panel}
            onScrollCapture={event => {
                if (view === "result" || !(event.target instanceof HTMLElement)) return;
                const elements = [...event.currentTarget.querySelectorAll(".cu-fields-scroll, .cu-rich-result-scroll, .cu-table-scroll")];
                const index = elements.indexOf(event.target);
                if (index >= 0) scrollPositions.set(`${view}:${index}`, { top: event.target.scrollTop, left: event.target.scrollLeft });
            }}
        >
            {props.error && <div className="cu-state cu-error" role="alert">
                <h2>{props.hasLabels ? "Labels could not be read" : "Result could not be read"}</h2><p>{props.error}</p>
            </div>}
            {props.warning && <div className="cu-inline-error" role="alert">{props.warning}</div>}
            {view === "fields" && props.labelLoading && <div className="cu-state" role="status">Loading labels and PDF geometry...</div>}
            {!props.error && !content && view !== "info" && !props.hasLabels && <div className="cu-state">
                <h2>No extracted fields</h2><p>The source can still be inspected. Inspect the original data in Result.</p>
            </div>}
            {props.issues.length > 0 && <details className="cu-issues"><summary>{props.issues.length} {props.hasLabels ? "label" : "result"} warnings</summary>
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
                restoringFocus={restoringFocus} tableScroll={tableScroll} selectionRequest={props.selectionRequest ?? null} handledReveal={fieldsReveal}
                sourceSelection={(props.sourceSelection || props.sourceTableSelection) ?? false} tableLocation={props.tableLocation ?? null}
                tableSelection={props.sourceTableSelection ?? false} tableScope={props.tableScope ?? null}
                onShowAllFields={props.onShowAllFields}
                preferenceError={Boolean(props.preferences?.storageError)} />}
            {view === "markdown" && <Suspense fallback={<div className="cu-state" role="status">Loading Markdown view…</div>}>
                <MarkdownPane markdown={props.content?.markdown} content={props.content} source={props.source ?? null}
                    {...(markdownClient ? { client: markdownClient } : {})}
                    pageIndex={markdownPage}
                    onPageChange={page => setMarkdownChoice({ context: props.workflow.context, page })} />
            </Suspense>}
            {view === "result" && <Suspense fallback={<div className="cu-state" role="status">Loading Result view…</div>}>
                <JsonPane value={props.result} viewState={jsonState} sourceNavigation={props.jsonSourceNavigation}
                    fieldPath={jsonFieldReveal?.context === props.workflow.context && jsonFieldReveal.field === props.selected ?
                        jsonFieldReveal.path : undefined} />
            </Suspense>}
            {view && !isFieldView(view) && view !== "markdown" && view !== "result" && <Suspense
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
