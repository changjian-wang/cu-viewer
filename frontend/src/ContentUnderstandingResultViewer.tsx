import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { ContentUnderstandingResultViewerProps } from "./index";
import { LazyMarkdownPane } from "./components/LazyMarkdownPane";
import { useMarkdownLineBreaks } from "./interaction/useMarkdownLineBreaks";
import type { MarkdownLineBreaks } from "./interaction/useMarkdownLineBreaks";
import { useViewerTheme, ViewerColorSchemeContext } from "./interaction/viewerTheme";
import type { ViewerThemePreference } from "./interaction/viewerTheme";
import { ViewerThemeSetting } from "./components/ViewerThemeSetting";
import { ResultsPane } from "./components/ResultsPane";
import { SourcePane } from "./components/SourcePane";
import { ResizeHandle } from "./components/ResizeHandle";
import { fieldRegion, fieldRegions, initialInteraction, interaction, isFieldGroup, selectableFields } from "./interaction/interaction";
import { fieldValueFocusTarget, focusedFieldId } from "./interaction/fieldNavigation";
import { focusFirstTabStop, focusNavigationTarget, isUnmodifiedKey } from "./interaction/keyboardNavigation";
import { CuResultParseError, parseCuResult } from "./model/parseCuResult";
import { parseLabels } from "./model/parseLabels";
import { compareFields } from "./model/fieldComparison";
import type { JsonSourceTarget } from "./model/jsonSources";
import { indexMarkdownSourceText, indexMarkdownWords, sameMarkdownSourceHover } from "./model/markdownSources";
import type { MarkdownSourceHover, MarkdownSourceNavigation, MarkdownSourceTarget } from "./model/markdownSources";
import type { TextRange } from "./model/textSearch";
import { inspectJson, validateLargeJson } from "./model/resultLimits";
import type { JsonValidation } from "./model/resultLimits";
import type { LoadedSource } from "./source/source";
import { hasSourcePage, loadSource, unavailableSourcePageMessage } from "./source/source";
import type { SourceRenderStatus } from "./source/useSourceRendering";
import type { CuField, CuParseIssue } from "./model/types";
import { availableResultTabs, isFieldView } from "./model/resultViews";
import type { ResultView } from "./model/resultViews";
import type { AnalyzerDefinitionLoader, SchemaOnlyField } from "./model/schemaFields";
import { availableRegionPages, sourceOutlines } from "./source/sourceOverlays";
import { useReviewPreferences } from "./interaction/useReviewPreferences";
import { defaultReviewSettings, FIELD_REVIEW_COLORS, FIELD_VALUE_COLORS } from "./interaction/reviewFields";
import { useValueWorkflow } from "./interaction/useValueWorkflow";
import { matchTableFields, tableFieldIds } from "./interaction/tableFields";
import type { TableFieldLocation } from "./interaction/tableFields";
import "./styles.css";

const comparisonReviewSettings = { ...defaultReviewSettings, paneRatio: 0.45 };
const escapePointerFocusAttribute = "data-escape-pointer-focus";
const jsonSourceHoverDelay = 300;

function sourceFocusTarget(viewer: HTMLElement, fieldId: string, regionIndex: number): SVGElement | undefined {
    const regions = [...viewer.querySelectorAll<SVGElement>(".cu-source-regions [data-outline-id]")]
        .filter(region => region.getAttribute("data-outline-id") === fieldId);
    return regions.find(region => region.getAttribute("data-region-index") === String(regionIndex)) ?? regions[0];
}

interface JsonSourceInteraction {
    context: object;
    preview: { path: string; target: JsonSourceTarget | null; page?: { number: number; ready: boolean } } | null;
    selection: { target: JsonSourceTarget; request: number | null } | null;
}

type FieldSelectionOrigin = "source" | "source-table" | "results" | "json-field";

export function ContentUnderstandingResultViewer(props: ContentUnderstandingResultViewerProps) {
    return <ResultViewer {...props} />;
}

export function ResultViewer(props: Omit<ContentUnderstandingResultViewerProps, "source"> & {
    source: ContentUnderstandingResultViewerProps["source"] | null;
    contentSources?: ReadonlyMap<string, string>;
    reconcileSavedOrder?: boolean;
    markdownLineBreaks?: MarkdownLineBreaks;
    theme?: ViewerThemePreference;
    showThemeSetting?: boolean;
    pendingAnalysis?: ReactNode;
    loadAnalyzerDefinition?: AnalyzerDefinitionLoader | undefined;
    resultsEntryRef?: ((entry: HTMLElement | null) => void) | undefined;
    sourceEntryRef?: ((entry: HTMLElement | null) => void) | undefined;
}) {
    const { scheme, preference: theme } = useViewerTheme(props.theme);
    const [sourceState, setSourceState] = useState<{
        input: ContentUnderstandingResultViewerProps["source"]; source: LoadedSource | null; error: string | null;
    } | null>(null);
    const parsed = useMemo(() => {
        if (props.result === undefined) return { model: null, error: null };
        try {
            return { model: parseCuResult(props.result), error: null };
        } catch (error) {
            if (!(error instanceof CuResultParseError)) throw error;
            return { model: null, error: `${error.message} (${error.code}${error.path ? ` at ${error.path}` : ""})` };
        }
    }, [props.result, props.labels]);
    const [contentChoice, setContentChoice] = useState<{ result: unknown; index: number }>({ result: props.result, index: 0 });
    const contentIndex = contentChoice.result === props.result ? contentChoice.index : 0;
    const analysisContent = parsed.model?.contents[contentIndex];
    const sourceFor = (entry: typeof analysisContent) => props.contentSources
        ? (entry?.path === undefined ? null : props.contentSources.get(entry.path) ?? null)
        : props.source;
    const sourceInput = sourceFor(analysisContent);
    const [sourceInstance, setSourceInstance] = useState({ input: sourceInput, key: 0 });
    if (sourceInstance.input !== sourceInput) {
        setSourceInstance({ input: sourceInput, key: sourceInstance.key + 1 });
    }
    const [previewedSource, setPreviewedSource] = useState<ContentUnderstandingResultViewerProps["source"] | null>(null);
    const onPreviewSettled = useCallback(() => setPreviewedSource(sourceInput), [sourceInput]);
    const awaitingAnalysis = props.pendingAnalysis !== undefined;
    const matchingSource = sourceState?.input === sourceInput ? sourceState : null;
    const source = matchingSource?.source ?? null;
    const previewUnavailable = sourceInput === null;
    const labelInspection = useMemo(() => props.labels === undefined ? null : inspectJson(props.labels), [props.labels]);
    const [labelValidation, setLabelValidation] = useState<{ input: unknown; result: JsonValidation } | null>(null);
    const validatedLabels = labelValidation?.input === props.labels ? labelValidation?.result : null;
    const labelPending = labelInspection?.status === "limit" && validatedLabels?.status !== "ready" && validatedLabels?.status !== "invalid";
    useEffect(() => {
        if (labelInspection?.status !== "limit") return;
        const controller = new AbortController();
        void validateLargeJson(props.labels, controller.signal).then(result => {
            if (!controller.signal.aborted) setLabelValidation({ input: props.labels, result });
        }).catch((failure: unknown) => {
            if (!controller.signal.aborted) setLabelValidation({ input: props.labels, result: {
                status: "invalid", message: failure instanceof Error ? failure.message : String(failure),
            } });
        });
        return () => controller.abort();
    }, [props.labels, labelInspection]);
    const labelData = useMemo(() => {
        if (labelInspection?.status === "invalid") return { model: null, error: labelInspection.message };
        if (validatedLabels?.status === "invalid") return { model: null, error: validatedLabels.message };
        if (labelPending) return { model: null, error: null };
        if (props.labels === undefined || !matchingSource) return { model: null, error: null };
        try {
            return { model: parseLabels(props.labels, source, true), error: null };
        } catch (error) {
            if (!(error instanceof CuResultParseError)) throw error;
            return { model: null, error: `${error.message} (${error.code}${error.path ? ` at ${error.path}` : ""})` };
        }
    }, [props.labels, matchingSource, source, labelInspection, labelPending, validatedLabels]);
    const [state, dispatch] = useReducer(interaction, initialInteraction);
    const [requestedView, setView] = useState<ResultView | undefined>("fields");
    const hasLabels = props.labels !== undefined;
    const boundLabels = hasLabels && contentIndex === 0;
    const apiVersion = parsed.model?.apiVersion;
    const hasSchema = Boolean(props.loadAnalyzerDefinition && analysisContent);
    const tabs = useMemo(() => availableResultTabs(analysisContent, props.result, apiVersion, boundLabels, previewUnavailable, hasSchema),
        [analysisContent, props.result, apiVersion, boundLabels, previewUnavailable, hasSchema]);
    const view = (tabs.find(tab => tab.id === requestedView) ?? tabs[0])?.id;
    const comparison = useMemo(() => boundLabels && labelData.model ?
        compareFields(labelData.model.content.fields, analysisContent?.fields ?? [], Boolean(analysisContent?.fieldsDeclared)) : undefined,
    [boundLabels, labelData.model, analysisContent]);
    const fieldReview = view === "fields" && (source?.kind === "pdf" || comparison !== undefined);
    const unlabeledPdfFields = fieldReview && source?.kind === "pdf" && !hasLabels;
    const referenceMode = comparison !== undefined && !comparison.comparable;
    const fieldContent = useMemo(() => comparison?.comparable && analysisContent ?
        { ...analysisContent, fields: comparison.fields } : (boundLabels ? labelData.model?.content : undefined) ?? analysisContent,
    [comparison, analysisContent, boundLabels, labelData.model]);
    const content = view === "fields" && referenceMode ? labelData.model?.content : analysisContent;
    const fields = useMemo(() => [...selectableFields(analysisContent),
        ...(boundLabels ? selectableFields(labelData.model?.content) : [])], [analysisContent, boundLabels, labelData.model]);
    const reviewDefaults = comparison?.comparable ? comparisonReviewSettings : defaultReviewSettings;
    const preferences = useReviewPreferences(props, fieldContent,
        boundLabels ? undefined : parsed.model?.apiVersion, boundLabels ? undefined : parsed.model?.analyzerId, reviewDefaults,
        props.reconcileSavedOrder);
    const context = useMemo(() => ({}), [sourceInput, props.result, props.labels, analysisContent, labelData.model]);
    const [schemaOnlySelection, setSchemaOnlySelection] = useState<{ context: object; field: SchemaOnlyField } | null>(null);
    const jsonContext = useMemo(() => ({}), [props.source, props.result, props.labels]);
    const [jsonSourceState, setJsonSource] = useState<JsonSourceInteraction | null>(null);
    const jsonSource = view === "result" && jsonSourceState?.context === jsonContext ? jsonSourceState : null;
    const findMarkdownWords = useMemo(() => view === "markdown" && analysisContent && source ?
        indexMarkdownWords(analysisContent, parsed.model?.stringEncoding, page => hasSourcePage(source.pages, page)) : undefined,
    [view, analysisContent, source, parsed.model?.stringEncoding]);
    const findMarkdownSourceText = useMemo(() => view === "markdown" && analysisContent && source ?
        indexMarkdownSourceText(analysisContent, parsed.model?.stringEncoding) : undefined,
    [view, analysisContent, source, parsed.model?.stringEncoding]);
    const markdownLineBreaks = useMarkdownLineBreaks(props.markdownLineBreaks);
    const [markdownPreviewState, setMarkdownPreview] = useState<MarkdownSourceTarget | null>(null);
    const [sourceHoverState, setMarkdownSourceHover] = useState<{
        find: NonNullable<typeof findMarkdownSourceText>; hover: MarkdownSourceHover;
    } | null>(null);
    const previewMarkdownSource = useCallback((hover: MarkdownSourceHover | null) => {
        setMarkdownSourceHover(current => !findMarkdownSourceText || !hover ? null :
            current?.find === findMarkdownSourceText && sameMarkdownSourceHover(current.hover, hover) ? current :
                { find: findMarkdownSourceText, hover });
    }, [findMarkdownSourceText]);
    const sourceHover = sourceHoverState?.find === findMarkdownSourceText ? sourceHoverState?.hover : undefined;
    const sourceMatch = markdownLineBreaks.enabled ? sourceHover?.line : sourceHover?.paragraph;
    const markdownSourceHover = sourceMatch?.regions.some(region => region.pageNumber === state.pageNumber) ? sourceMatch : undefined;
    const [markdownPinnedState, setMarkdownPinned] = useState<{ target: MarkdownSourceTarget; request: number | null } | null>(null);
    const [markdownSearchState, setMarkdownSearch] = useState<{ target: MarkdownSourceTarget; request: number | null } | null>(null);
    const markdownPreview = view === "markdown" && markdownPreviewState?.content === analysisContent ? markdownPreviewState : null;
    const markdownPinned = view === "markdown" && markdownPinnedState?.target.content === analysisContent ? markdownPinnedState : null;
    const markdownSearch = view === "markdown" && markdownSearchState?.target.content === analysisContent ? markdownSearchState : null;
    const [markdownVisibility, setMarkdownVisibility] = useState<{
        target: MarkdownSourceTarget; page: number; offscreen: boolean;
    } | null>(null);
    const reportMarkdownVisibility = useCallback((target: MarkdownSourceTarget, page: number, offscreen: boolean | null) => {
        setMarkdownVisibility(current => offscreen === null ? null :
            current?.target === target && current.page === page && current.offscreen === offscreen ? current : { target, page, offscreen });
    }, []);
    const clearMarkdown = (): void => {
        setMarkdownPreview(null); setMarkdownSourceHover(null); setMarkdownPinned(null); setMarkdownVisibility(null);
    };
    const jsonPreview = jsonSource?.preview;
    const jsonPreviewPage = jsonPreview?.page?.ready ? jsonPreview.page.number : undefined;
    useEffect(() => {
        const page = jsonPreview?.page;
        if (!jsonPreview || !page || page.ready) return;
        const timer = window.setTimeout(() => {
            setJsonSource(current => current?.preview === jsonPreview ?
                { ...current, preview: { ...jsonPreview, page: { ...page, ready: true } } } : current);
        }, jsonSourceHoverDelay);
        return () => window.clearTimeout(timer);
    }, [jsonPreview]);
    const previewJsonSource = useCallback((path: string, target: JsonSourceTarget | null, hoverPage?: number) => {
        setJsonSource(current => current?.context === jsonContext && current.preview?.path === path &&
            current.preview.target === target && current.preview.page?.number === hoverPage ? current : {
                context: jsonContext,
                preview: { path, target, ...(hoverPage === undefined ? {} : {
                    page: { number: hoverPage, ready: hoverPage === state.pageNumber },
                }) },
                selection: current?.context === jsonContext ? current.selection : null,
            });
    }, [jsonContext, state.pageNumber]);
    const leaveJsonSource = useCallback((path: string) => {
        setJsonSource(current => current?.context === jsonContext && current.preview?.path === path ?
            { ...current, preview: null } : current);
    }, [jsonContext]);
    const workflow = useValueWorkflow(context);
    useEffect(() => {
        if (view !== requestedView) setView(view);
    }, [view, requestedView]);
    const outlineContent = view === "fields" && referenceMode ? labelData.model?.content : analysisContent;
    const outlines = useMemo(() => sourceOutlines(outlineContent, view, state.pageNumber, false, preferences.settings, comparison,
        boundLabels ? labelData.model?.content : undefined, fieldReview),
    [outlineContent, view, state.pageNumber, preferences.settings, comparison, boundLabels, labelData.model, fieldReview]);
    const previewId = useId();
    const viewer = useRef<HTMLDivElement>(null);
    const sourceEntry = useRef<HTMLElement>(null);
    const pendingEntry = useRef<HTMLElement>(null);
    const enterPendingAnalysis = useRef(false);
    useLayoutEffect(() => {
        if (!enterPendingAnalysis.current || previewedSource !== sourceInput) return;
        enterPendingAnalysis.current = false;
        const entry = pendingEntry.current;
        if (entry && entry.ownerDocument.activeElement === entry) focusFirstTabStop(entry);
    }, [previewedSource, sourceInput]);
    const attachSourceEntry = useCallback((element: HTMLElement | null): void => {
        sourceEntry.current = element;
        props.sourceEntryRef?.(element);
    }, [props.sourceEntryRef]);
    const sourceEntryShortcuts = props.sourceEntryRef ? "ArrowLeft ArrowRight ArrowDown" : "ArrowRight ArrowDown";
    const pointerFieldFocus = useRef<Element | null>(null);
    const previewOrigin = useRef<"pointer" | "focus">("pointer");
    const dismissPreview = useCallback(() => {
        dispatch({ type: "dismiss-preview" });
        setJsonSource(current => current?.preview ? { ...current, preview: null } : current);
    }, []);
    const [width, setWidth] = useState(1280);
    useLayoutEffect(() => {
        const element = viewer.current;
        if (!element) return;
        const update = (): void => setWidth(Math.max(1018, element.clientWidth));
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const [renderStatus, setRenderStatus] = useState<SourceRenderStatus | null>(null);
    const pendingSourceFocus = useRef<{ trigger: Element; pageNumber: number; fieldId: string; regionIndex: number } | null>(null);
    const [evidenceNavigationMessage, setEvidenceNavigationMessage] = useState("");
    const [reveal, setReveal] = useState<{
        sequence: number; origin: FieldSelectionOrigin; revealSource: boolean; announcementPage: number | null;
    } | null>(null);
    const [tableLocationState, setTableLocation] = useState<(TableFieldLocation & { context: object; focused: boolean }) | null>(null);
    const revealRequest = reveal?.sequence ?? null;
    const revealSequence = useRef(0);
    useEffect(() => {
        setSourceState(null);
        setRenderStatus(null);
        setReveal(null);
        setJsonSource(null);
        clearMarkdown();
        setMarkdownSearch(null);
        dispatch({ type: "clear" });
        dispatch({ type: "page", pageNumber: 1 });
        const input = sourceInput;
        if (input === null) return;
        const controller = new AbortController();
        let loaded: LoadedSource | null = null;
        void loadSource(input, controller.signal).then(value => {
            loaded = value;
            if (controller.signal.aborted) {
                void value.dispose().catch((error: unknown) => console.error("Obsolete source disposal failed.", error));
                return;
            }
            setSourceState({ input, source: value, error: null });
        }).catch((error: unknown) => {
            if (controller.signal.aborted) return;
            setSourceState({ input, source: null, error: error instanceof Error ? error.message : String(error) });
        });
        return () => {
            controller.abort();
            if (loaded) void loaded.dispose().catch((error: unknown) => console.error("Source disposal failed.", error));
        };
    }, [sourceInput]);
    useEffect(() => {
        dispatch({ type: "clear" });
        setReveal(null);
        setJsonSource(null);
        clearMarkdown();
        setMarkdownSearch(null);
    }, [props.result, props.labels]);
    const isPageAvailable = (pageNumber: number | undefined): boolean => hasSourcePage(source?.pages, pageNumber);
    const available = (field: CuField | null, regionIndex = 0): boolean =>
        isPageAvailable(fieldRegion(field, regionIndex)?.pageNumber);
    const sourceIssues: CuParseIssue[] = source && content ? content.pages.flatMap((page, index) =>
        isPageAvailable(page.pageNumber) ? [] : [{
            code: "unavailable-source-page",
            path: `${content.id}/pages/${index}`,
            message: unavailableSourcePageMessage(page.pageNumber),
        }]) : [];
    const selected = state.selected && fields.includes(state.selected) ? state.selected : null;
    const tableLocation = tableLocationState?.context === context ? tableLocationState : null;
    const hovered = state.hovered && fields.includes(state.hovered) ? state.hovered : null;
    const candidate = hovered ?? selected;
    const linkedField = selected && reveal?.origin === "json-field" ? reveal.sequence : undefined;
    const showsField = (field: CuField): boolean => {
        if (isFieldView(view)) return !field.detailView || field === tableLocation?.table;
        if (view === "schema" || (view === "result" && linkedField !== undefined)) return field === selected && !field.detailView;
        return field.detailView === view;
    };
    const active = candidate && showsField(candidate) ? candidate : null;
    const pinned = selected && showsField(selected) ? selected : null;
    const activeRegions = fieldRegions(active);
    const activeRegionIndex = hovered ? state.hoveredRegionIndex ??
        Math.max(0, activeRegions.findIndex(region => region.pageNumber === state.pageNumber)) : state.selectedRegionIndex;
    const leavePreview = (field: CuField): void => {
        const focused = viewer.current?.ownerDocument.activeElement;
        if (previewOrigin.current === "focus" && viewer.current?.contains(focused ?? null) &&
            focusedFieldId(focused) === field.id) return;
        dispatch({ type: "leave", fieldId: field.id, restorePageAvailable: available(selected) });
    };
    const chooseContent = (index: number): void => {
        const next = parsed.model?.contents[index];
        if (!next) throw new Error("The chosen result content does not exist.");
        setContentChoice({ result: props.result, index });
        setReveal(null);
        setJsonSource(null);
        clearMarkdown();
        setMarkdownSearch(null);
        dispatch({ type: "clear" });
        workflow.clear();
        const firstPage = sourceFor(next) === sourceInput && next.pages.find(page => isPageAvailable(page.pageNumber));
        if (firstPage) dispatch({ type: "page", pageNumber: firstPage.pageNumber });
    };
    const resetPointerFieldFocus = (): void => {
        pointerFieldFocus.current?.removeAttribute(escapePointerFocusAttribute);
        pointerFieldFocus.current = null;
    };
    const selectField = (field: CuField, regionIndex?: number, origin: FieldSelectionOrigin = "results", revealSource = false): void => {
        setSchemaOnlySelection(null);
        if (origin !== "source-table" && !(tableLocation && origin !== "json-field" &&
            ((tableLocation.focused && origin === "results") || tableFieldIds(tableLocation.match).has(field.id)))) setTableLocation(null);
        if (origin === "source-table") workflow.clear();
        else workflow.select(field);
        const regions = fieldRegions(field);
        const currentIndex = regions.findIndex(region => region.pageNumber === state.pageNumber && isPageAvailable(region.pageNumber));
        const index = regionIndex ?? Math.max(0, currentIndex >= 0 ? currentIndex : regions.findIndex(region => isPageAvailable(region.pageNumber)));
        const destination = regions[index]?.pageNumber;
        const pageAvailable = isPageAvailable(destination);
        const focused = viewer.current?.ownerDocument.activeElement;
        const fieldFocus = focused && viewer.current?.contains(focused) && focusedFieldId(focused) === field.id ? focused : null;
        const retainPreview = Boolean(!isFieldGroup(field) && fieldFocus?.matches(":focus-visible"));
        resetPointerFieldFocus();
        // Escape can make an already focused pointer target match :focus-visible.
        if (origin === "results" && fieldFocus?.matches("button:is(.cu-field-name, [data-field-value-focus]):not(:focus-visible)")) {
            pointerFieldFocus.current = fieldFocus;
        }
        if (retainPreview) previewOrigin.current = "focus";
        dispatch({ type: "select", field, regionIndex: index, pageAvailable, retainPreview });
        const announcementPage = origin === "results" && isFieldView(view) && pageAvailable && destination !== state.pageNumber
            ? destination ?? null : null;
        setReveal({ sequence: ++revealSequence.current, origin, revealSource, announcementPage });
    };
    const focusSourceRegion = useCallback((pageNumber: number): void => {
        const request = pendingSourceFocus.current, element = viewer.current;
        if (!request || !element || request.pageNumber !== pageNumber) return;
        pendingSourceFocus.current = null;
        if (element.ownerDocument.activeElement !== request.trigger) return;
        const region = sourceFocusTarget(element, request.fieldId, request.regionIndex);
        if (region) region.focus();
        else setEvidenceNavigationMessage("The matching source region is unavailable.");
    }, []);
    useLayoutEffect(() => {
        const request = pendingSourceFocus.current;
        if (request && renderStatus?.pageNumber === request.pageNumber && renderStatus.status === "error") {
            pendingSourceFocus.current = null;
            setEvidenceNavigationMessage("The matching source region is unavailable.");
        }
    }, [renderStatus]);
    const selectTable = (field: CuField, index: number, revealSource = false): void => {
        if (!content) throw new Error("Source table navigation requires a current result content.");
        const match = matchTableFields(content, field);
        setTableLocation({ context, table: field, match, focused: match.targets.length > 0 });
        selectField(field, index, "source-table", revealSource);
    };
    const clearSelection = (): void => {
        workflow.clear(); setReveal(null); setJsonSource(null); clearMarkdown(); setTableLocation(null); dispatch({ type: "clear" });
        setSchemaOnlySelection(null);
    };
    const locateJsonSource = (target: JsonSourceTarget, pageNumber?: number): void => {
        let destination = pageNumber;
        if (destination === undefined) {
            const pages = availableRegionPages(target.regions, isPageAvailable);
            destination = pages.includes(state.pageNumber) ? state.pageNumber : pages[0];
        }
        const request = destination === undefined ? null : ++revealSequence.current;
        setJsonSource({ context: jsonContext, preview: request === null ? null : { path: target.path, target },
            selection: { target, request } });
        setReveal(null);
        if (destination !== undefined) dispatch({ type: "page", pageNumber: destination });
    };
    const pinMarkdown = (target: MarkdownSourceTarget, request: number | null = null): void => {
        setMarkdownPreview(null);
        setMarkdownSearch(current => current && current.request !== null ? { ...current, request: null } : current);
        setMarkdownPinned({ target, request });
        setReveal(null);
    };
    const locateMarkdown = (target: MarkdownSourceTarget, pageNumber?: number): void => {
        const pages = availableRegionPages(target.regions, isPageAvailable);
        const destination = pageNumber ?? (pages.includes(state.pageNumber) ? state.pageNumber : pages[0]);
        if (destination === undefined || !pages.includes(destination)) return;
        pinMarkdown(target, ++revealSequence.current);
        if (destination !== state.pageNumber) dispatch({ type: "page", pageNumber: destination });
    };
    const followMarkdownSearch = (ranges: readonly TextRange[] | null): void => {
        setMarkdownSourceHover(null);
        setMarkdownPinned(current => current && current.request !== null ? { ...current, request: null } : current);
        const target = ranges?.length ? findMarkdownWords?.(ranges) : null;
        const pages = target ? availableRegionPages(target.regions, isPageAvailable) : [];
        const destination = pages.includes(state.pageNumber) ? state.pageNumber : pages[0];
        if (!target || destination === undefined) { setMarkdownSearch(null); return; }
        setMarkdownSearch({ target, request: ++revealSequence.current });
        if (destination !== state.pageNumber) dispatch({ type: "page", pageNumber: destination });
    };
    const markdownSearchRevealed = markdownSearch?.request != null &&
        (markdownPinned?.request == null || markdownSearch.request > markdownPinned.request);
    const markdownNavigation: MarkdownSourceNavigation | undefined = findMarkdownWords || findMarkdownSourceText ? {
        pageNumber: state.pageNumber, preview: markdownPreview, pinned: markdownPinned?.target ?? null, find: findMarkdownWords,
        sourceHover: markdownSourceHover?.range,
        offscreen: markdownVisibility?.target === markdownPreview && markdownVisibility.page === state.pageNumber ?
            markdownVisibility.offscreen : null,
        onPreview: setMarkdownPreview, onPin: pinMarkdown, onLocate: locateMarkdown, onClear: clearMarkdown,
    } : undefined;
    const previewField = (field: CuField, regionIndex?: number, origin: "pointer" | "focus" = "pointer"): void => {
        previewOrigin.current = origin;
        if (!workflow.menuOpen.current) dispatch({ type: "hover", field, pageAvailable: false,
            groupPreview: field.origin === "label" || (view === "fields" && comparison !== undefined),
            ...(regionIndex === undefined ? {} : { regionIndex }) });
    };
    const handleEscape = (): void => {
        if (workflow.menu) workflow.closeMenu();
        else if (workflow.inspected) workflow.closeDetails();
        else {
            const pointerFocus = pointerFieldFocus.current;
            if (selected && pointerFocus && pointerFocus === viewer.current?.ownerDocument.activeElement) {
                pointerFocus.setAttribute(escapePointerFocusAttribute, "");
            }
            clearSelection();
        }
    };
    const escapeAction = useRef(handleEscape);
    escapeAction.current = handleEscape;
    useEffect(() => {
        const element = viewer.current;
        if (!element) return;
        const escape = (event: KeyboardEvent): void => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !element.matches(":hover")) return;
            if (event.target instanceof Element && event.target.closest(".cu-viewer, dialog[open], [role='menu']")) return;
            event.preventDefault(); escapeAction.current();
        };
        element.ownerDocument.addEventListener("keydown", escape);
        return () => element.ownerDocument.removeEventListener("keydown", escape);
    }, []);
    const layout: CSSProperties & {
        "--cu-pane-ratio": number;
        "--cu-default-review-fill": string;
        "--cu-default-field-fill": string;
        "--cu-source-review-value": string;
        "--cu-hover-stroke"?: string;
        "--cu-selected-stroke"?: string;
    } = {
        "--cu-pane-ratio": preferences.settings.paneRatio,
        // Reset each instance so labeled or nested viewers cannot inherit the green override.
        "--cu-default-review-fill": unlabeledPdfFields ? FIELD_REVIEW_COLORS.matched : "initial",
        "--cu-default-field-fill": unlabeledPdfFields ? FIELD_VALUE_COLORS.matched : "initial",
        "--cu-source-review-value": FIELD_REVIEW_COLORS.sourceReviewValue,
        ...(fieldReview ? {
            "--cu-hover-stroke": FIELD_REVIEW_COLORS.hoverStroke,
            "--cu-selected-stroke": FIELD_REVIEW_COLORS.selectedStroke,
        } : {}),
    };
    return <ViewerColorSchemeContext.Provider value={scheme}><div className="cu-viewer" data-cu-theme={scheme}
        data-pending-analysis={awaitingAnalysis || undefined}
        ref={viewer} style={layout} onBlurCapture={event => {
        if (event.target === pointerFieldFocus.current) resetPointerFieldFocus();
        if (event.target === pendingSourceFocus.current?.trigger) pendingSourceFocus.current = null;
        if (event.target === pendingEntry.current) enterPendingAnalysis.current = false;
    }} onKeyDownCapture={event => {
        if (event.key !== "Escape" && !event.nativeEvent.isComposing) resetPointerFieldFocus();
    }} onKeyDown={event => {
        const { target, key, currentTarget: element } = event;
        if ((target === sourceEntry.current || (target instanceof SVGElement && target.matches("polygon[data-table-id]") &&
            target.closest(".cu-viewer") === element)) && isUnmodifiedKey(event, "ArrowRight")) {
            const firstTab = element.querySelector<HTMLButtonElement>(".cu-result-tablist > [role='tab']");
            if (firstTab) {
                event.preventDefault();
                firstTab.click();
                return;
            }
            if (focusNavigationTarget(pendingEntry.current ?? element.querySelector<HTMLElement>(".cu-result-panel"))) {
                event.preventDefault();
                return;
            }
        }
        if (isUnmodifiedKey(event, "ArrowDown")) {
            if (target === pendingEntry.current) {
                if (focusFirstTabStop(pendingEntry.current)) {
                    event.preventDefault();
                    return;
                }
                if (previewedSource !== sourceInput) {
                    enterPendingAnalysis.current = true;
                    event.preventDefault();
                    return;
                }
            } else if (previewUnavailable && target === sourceEntry.current && focusFirstTabStop(sourceEntry.current)) {
                event.preventDefault();
                return;
            }
        }
        if (target === pendingEntry.current && isUnmodifiedKey(event, "ArrowLeft") && focusNavigationTarget(sourceEntry.current)) {
            event.preventDefault();
            return;
        }
        if (!event.defaultPrevented && !event.nativeEvent.isComposing && event.shiftKey &&
            !event.altKey && !event.ctrlKey && !event.metaKey && target instanceof Element &&
            target.closest(".cu-viewer") === element) {
            const id = focusedFieldId(target);
            if (id && key === "ArrowLeft" && target.closest(".cu-result-panel")) {
                event.preventDefault();
                setEvidenceNavigationMessage("");
                const field = active?.id === id ? active : fields.find(candidate => candidate.id === id);
                const regions = fieldRegions(field ?? null);
                const selectedIndex = selected?.id === id ? state.selectedRegionIndex : -1;
                const index = isPageAvailable(regions[selectedIndex]?.pageNumber) ? selectedIndex :
                    regions.findIndex(region => region.pageNumber === state.pageNumber && isPageAvailable(region.pageNumber));
                const destinationIndex = index >= 0 ? index : regions.findIndex(region => isPageAvailable(region.pageNumber));
                const region = regions[destinationIndex];
                if (!field || !region) {
                    setEvidenceNavigationMessage("No available source region for this result.");
                    return;
                }
                if (region.pageNumber === state.pageNumber && renderStatus?.status === "ready" &&
                    renderStatus.pageNumber === region.pageNumber) {
                    const targetRegion = sourceFocusTarget(element, id, destinationIndex);
                    if (targetRegion) targetRegion.focus();
                    else setEvidenceNavigationMessage("The matching source region is unavailable.");
                } else {
                    pendingSourceFocus.current = {
                        trigger: target, pageNumber: region.pageNumber, fieldId: id, regionIndex: destinationIndex,
                    };
                    selectField(field, destinationIndex);
                }
                return;
            }
            if (id && key === "ArrowRight" && target.matches("polygon[data-outline-id]")) {
                event.preventDefault();
                setEvidenceNavigationMessage("");
                const results = element.querySelector<HTMLElement>(".cu-result-panel");
                const field = fieldValueFocusTarget(results, id) ??
                    [...(results?.querySelectorAll<HTMLElement>("[data-review-focus]") ?? [])]
                        .find(control => control.dataset.reviewFocus === id);
                if (field) field.focus();
                else setEvidenceNavigationMessage("The matching result is not visible. Select the source region first.");
                return;
            }
        }
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing ||
            (event.target instanceof Element && event.target.closest("dialog[open], .cu-pending-analysis"))) return;
        const leaveSource = isUnmodifiedKey(event, "Escape") && target instanceof Element &&
            target.closest(".cu-viewer") === element && target.closest(".cu-document-container") &&
            !workflow.menu && !workflow.inspected && !selected && !hovered && !jsonSource &&
            !markdownPreview && !markdownPinned && !tableLocation && !pendingSourceFocus.current;
        event.preventDefault();
        pendingSourceFocus.current = null;
        handleEscape();
        if (leaveSource) focusNavigationTarget(sourceEntry.current);
    }}>
        {preferences.error && <div className="cu-preference-error cu-inline-error" role="alert">{preferences.error}
            {preferences.storageError ? <button type="button" onClick={preferences.reset}>Reset browser preferences</button> :
                <span>Update fieldOrder or defaultFieldOrder in the host.</span>}</div>}
        {previewUnavailable ? <section className="cu-source-pane" aria-label="Source document"
            ref={attachSourceEntry} tabIndex={-1} aria-keyshortcuts={sourceEntryShortcuts}>
            <p className="cu-source-unavailable" role="status">
                Source preview unavailable.{analysisContent?.markdown?.trim() ? " Showing Markdown." : ""}
            </p>
            <LazyMarkdownPane key={analysisContent?.id} markdown={analysisContent?.markdown} content={analysisContent}
                lineBreaks={markdownLineBreaks} />
            {props.showThemeSetting !== false && <footer className="cu-source-theme-footer">
                <ViewerThemeSetting preference={theme} />
            </footer>}
        </section> : <SourcePane
            key={sourceInstance.key}
            entryRef={attachSourceEntry} entryShortcuts={sourceEntryShortcuts}
            onFocusResults={awaitingAnalysis ? undefined : () => focusNavigationTarget(
                viewer.current?.querySelector<HTMLButtonElement>('.cu-result-tablist > [role="tab"][aria-selected="true"]'),
            )}
            source={source} loading={!matchingSource} error={matchingSource?.error ?? null}
            onPreviewSettled={awaitingAnalysis ? onPreviewSettled : undefined}
            content={content} labelContent={boundLabels ? labelData.model?.content : undefined}
            pageNumber={state.pageNumber} active={active} preview={Boolean(hovered)}
            pointerPreview={previewOrigin.current === "pointer"}
            pinned={pinned} pinnedRegions={fieldRegions(pinned)}
            hasSelection={Boolean(selected || jsonSource?.selection || markdownPinned)}
            view={view} hasFieldsTab={tabs.some(tab => tab.id === "fields")} outlines={outlines} previewId={previewId}
            jsonSource={jsonSource?.preview ? jsonSource.preview.target : jsonSource?.selection?.target}
            jsonSourceToReveal={jsonSource?.selection?.target}
            jsonPreviewPage={jsonPreviewPage}
            onSpanContinue={locateJsonSource}
            markdownPreview={markdownPreview} markdownPinned={markdownPinned?.target}
            markdownSearch={markdownSearch?.target} revealMarkdownSearch={markdownSearchRevealed}
            onMarkdownVisibility={reportMarkdownVisibility} onMarkdownContinue={locateMarkdown}
            findMarkdownSourceText={findMarkdownSourceText} onMarkdownSourceHover={previewMarkdownSource}
            markdownHoverRegions={markdownSourceHover?.regions}
            fieldReview={fieldReview}
            unlabeledPdfFields={unlabeledPdfFields}
            comparison={view === "fields" ? comparison : undefined} referenceMode={view === "fields" && referenceMode}
            onDismissPreview={dismissPreview}
            regions={activeRegions} regionIndex={activeRegionIndex}
            summaryFieldIds={tableLocation?.focused ? tableFieldIds(tableLocation.match) : undefined}
            revealRequest={view === "markdown" ? markdownSearchRevealed ? markdownSearch.request : markdownPinned?.request ?? null :
                jsonSource?.selection?.request ??
                ((reveal?.origin === "source-table" || reveal?.origin === "json-field") && !reveal.revealSource ? null : revealRequest)}
            onHover={(field, index, keyboard) => previewField(field, index, keyboard ? "focus" : "pointer")}
            onLeave={leavePreview} onSelect={(field, index) => selectField(field, index, "source")} onClear={clearSelection}
            onSelectTable={selectTable}
            settings={preferences.settings} onSettings={preferences.changeSettings}
            theme={props.showThemeSetting === false ? undefined : theme}
            onPage={pageNumber => {
                setReveal(current => current?.origin === "json-field" ? { ...current, revealSource: false } : null);
                setMarkdownSourceHover(null);
                setJsonSource(current => current?.selection && current.selection.target.mode !== "source" ?
                    { ...current, preview: null } : null);
                setMarkdownPinned(current => current?.request === null || !current ? current : { ...current, request: null });
                setMarkdownSearch(current => !current || current.request === null ? current : { ...current, request: null });
                dispatch({ type: "page", pageNumber });
            }} onRenderStatus={setRenderStatus} onSourceRegionsReady={focusSourceRegion}
        />}
        {awaitingAnalysis ? <section ref={pendingEntry} className="cu-pending-analysis" aria-label="File analysis"
            tabIndex={-1} aria-keyshortcuts="ArrowLeft ArrowDown"
            aria-busy={previewedSource !== sourceInput}>
            {previewedSource === sourceInput ? props.pendingAnalysis : null}
        </section> : <ResizeHandle label="Source and results width" className="cu-pane-resizer"
            value={Math.max(570, Math.min(width - 448, (width - 8) * preferences.settings.paneRatio))}
            min={570} max={width - 448} step={24} defaultValue={(width - 8) * reviewDefaults.paneRatio}
            onChange={next => preferences.changeSettings({ ...preferences.settings, paneRatio: next / (width - 8) })} />}
        {!awaitingAnalysis && <ResultsPane
            result={props.result}
            entryRef={props.resultsEntryRef}
            onFocusSource={() => focusNavigationTarget(sourceEntry.current)}
            loadAnalyzerDefinition={props.loadAnalyzerDefinition}
            linkedFieldRequest={linkedField}
            onSelectLinkedField={field => {
                setJsonSource(null);
                selectField(field, undefined, "json-field", true);
            }}
            schemaOnlyField={schemaOnlySelection?.context === context ? schemaOnlySelection.field : undefined}
            onSelectSchemaOnlyField={field => {
                clearSelection();
                setSchemaOnlySelection({ context, field });
            }}
            markdownLineBreaks={markdownLineBreaks}
            markdownSourceNavigation={markdownNavigation}
            onMarkdownSearchSource={followMarkdownSearch}
            tabs={tabs}
            jsonContext={jsonContext}
            jsonSourceNavigation={view === "result" ? {
                contents: parsed.model?.contents ?? [], content: analysisContent, pageNumber: state.pageNumber, sourceReady: Boolean(source),
                memberScoped: Boolean(props.contentSources),
                previewPath: jsonPreview?.path ?? null, previewPage: jsonPreviewPage, selection: jsonSource?.selection?.target ?? null,
                isPageAvailable,
                onPreview: previewJsonSource, onLeave: leaveJsonSource, onLocate: locateJsonSource,
                onClearLocation: () => setJsonSource(null),
            } : undefined}
            hasLabels={hasLabels} labelContent={labelData.model?.content} labelLoading={hasLabels && (!matchingSource || labelPending)}
            fieldContent={fieldContent} comparison={comparison} referenceMode={referenceMode} fieldReview={fieldReview}
            warning={boundLabels && parsed.error ? `Comparison unavailable: ${parsed.error}. Showing reference labels without comparison.` :
                hasLabels && contentIndex > 0 ? "Labels are associated with the first result content. This content is not compared." : null}
            view={view} onViewChange={next => {
                if (view === "schema" && next !== view) setSchemaOnlySelection(null);
                if (next !== view) setReveal(current => current?.announcementPage != null ? { ...current, announcementPage: null } : current);
                setView(next); setJsonSource(null); clearMarkdown(); setMarkdownSearch(null); dismissPreview();
            }}
            workflow={workflow} preferences={preferences} selectionRequest={revealRequest}
            sourceSelection={reveal?.origin === "source"} sourceTableSelection={reveal?.origin === "source-table"}
            tableLocation={tableLocation} tableScope={tableLocation?.focused ? tableLocation : null}
            onShowAllFields={() => setTableLocation(current => current ? { ...current, focused: false } : current)} onLocate={selectField}
            sourceLocation={reveal && reveal.announcementPage !== null ? {
                pageNumber: reveal.announcementPage,
                request: reveal.sequence,
                status: renderStatus?.pageNumber === reveal.announcementPage ? renderStatus.status : "loading",
            } : undefined}
            previewId={hovered && active && renderStatus?.status === "ready" && available(active) &&
                activeRegions.some(region => region.pageNumber === state.pageNumber) ? previewId : undefined}
            source={source}
            content={analysisContent} issues={[...(boundLabels ? labelData.model?.issues ?? [] : []), ...(parsed.model?.issues ?? []), ...sourceIssues]}
            error={boundLabels ? labelData.error : parsed.error}
            contents={parsed.model?.contents ?? []} contentIndex={contentIndex} onContentChange={chooseContent}
            hasContentPreview={entry => sourceFor(entry) !== null}
            selected={selected} hovered={hovered} sourceReady={Boolean(source)} isPageAvailable={isPageAvailable}
            onHover={(field, navigate) => previewField(field, undefined, navigate === false ? "focus" : "pointer")} onDismissPreview={dismissPreview}
            onLeave={leavePreview}
            onSelect={selectField}
        />}
        <span className="cu-visually-hidden" role="status">{evidenceNavigationMessage}</span>
    </div></ViewerColorSchemeContext.Provider>;
}
