import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { PageSize } from "../source/geometry";
import { createPageGeometry, getFitZoom, getRevealOffset, getScrollablePageLayout, pointInPolygon, polygonContainsPolygon, projectRegion, transformPoint, wheelZoomFactor } from "../source/geometry";
import type { LoadedSource } from "../source/source";
import { hasSourcePage, unavailableSourcePageMessage } from "../source/source";
import type { CuContent, CuField, CuPoint, CuRegion } from "../model/types";
import type { JsonSourceTarget, SourceLocationTarget } from "../model/jsonSources";
import { sameMarkdownRanges } from "../model/markdownSources";
import type { indexMarkdownSourceText, MarkdownSourceHover, MarkdownSourceTarget } from "../model/markdownSources";
import { fieldLabel, fieldRegions, isFieldGroup } from "../interaction/interaction";
import type { ReviewSettings } from "../interaction/reviewFields";
import type { ViewerThemePreference } from "../interaction/viewerTheme";
import { FIELD_REVIEW_COLORS, isLowConfidence } from "../interaction/reviewFields";
import type { FieldComparison } from "../model/fieldComparison";
import type { ResultView } from "../model/resultViews";
import type { SourceOutline } from "../source/sourceOverlays";
import { availableRegionPages, getResultRevealOffset, isValueSourceField, monetarySourcePairs, outsetSourceFrame, SOURCE_POPOVER_GAP, sourceObjectPreviewFrame, sourcePopoverPoints, sourceSelectionFrames } from "../source/sourceOverlays";
import { SourcePopover } from "./SourcePopover";
import { useSourceRendering } from "../source/useSourceRendering";
import type { SourceRenderStatus } from "../source/useSourceRendering";
import { SourceToolbar } from "./SourceToolbar";
import { SourceDocumentControls } from "./SourceDocumentControls";
import { ViewerIcon } from "./ViewerIcon";
import { arrowDirection, focusAdjacentNavigationTarget, focusNavigationTarget, isUnmodifiedKey } from "../interaction/keyboardNavigation";

const spanGroupPadding = 4;
const sourceRegionControls = ".cu-source-tables > polygon, .cu-source-regions > polygon";

interface SourcePaneProps {
    comparison?: FieldComparison | undefined;
    referenceMode?: boolean;
    fieldReview?: boolean;
    unlabeledPdfFields: boolean;
    source: LoadedSource | null;
    loading: boolean;
    error: string | null;
    onPreviewSettled?: (() => void) | undefined;
    entryRef?: ((element: HTMLElement | null) => void) | undefined;
    entryShortcuts?: string | undefined;
    onFocusResults?: (() => boolean) | undefined;
    content: CuContent | undefined;
    labelContent?: CuContent | undefined;
    pageNumber: number;
    active: CuField | null;
    preview: boolean;
    pointerPreview: boolean;
    pinned: CuField | null;
    hasSelection: boolean;
    pinnedRegions: readonly CuRegion[];
    view: ResultView | undefined;
    hasFieldsTab: boolean;
    jsonSource?: JsonSourceTarget | null | undefined;
    jsonSourceToReveal?: JsonSourceTarget | undefined;
    jsonPreviewPage?: number | undefined;
    onSpanContinue: (target: JsonSourceTarget, pageNumber: number) => void;
    markdownPreview?: MarkdownSourceTarget | null | undefined;
    markdownPinned?: MarkdownSourceTarget | undefined;
    markdownSearch?: MarkdownSourceTarget | undefined;
    revealMarkdownSearch?: boolean;
    onMarkdownVisibility: (target: MarkdownSourceTarget, pageNumber: number, offscreen: boolean | null) => void;
    onMarkdownContinue: (target: MarkdownSourceTarget, pageNumber: number) => void;
    findMarkdownSourceText?: ReturnType<typeof indexMarkdownSourceText>;
    onMarkdownSourceHover: (hover: MarkdownSourceHover | null) => void;
    markdownHoverRegions?: readonly CuRegion[] | undefined;
    outlines: readonly SourceOutline[];
    previewId: string;
    onDismissPreview: () => void;
    onHover: (field: CuField, regionIndex: number, keyboard?: boolean) => void;
    onLeave: (field: CuField) => void;
    onSelect: (field: CuField, regionIndex: number) => void;
    onSelectTable: (field: CuField, regionIndex: number) => void;
    onClear: () => void;
    regions: readonly CuRegion[];
    summaryFieldIds?: ReadonlySet<string> | undefined;
    regionIndex: number;
    revealRequest: number | null;
    onPage: (pageNumber: number) => void;
    onRenderStatus: (status: SourceRenderStatus) => void;
    onSourceRegionsReady?: (pageNumber: number) => void;
    settings: ReviewSettings;
    onSettings: (settings: ReviewSettings) => void;
    theme: ViewerThemePreference | undefined;
}

interface ProjectedOutline extends SourceOutline { polygon: CuPoint[] }
interface ProjectedTable {
    key: string;
    field: CuField;
    regionIndex: number;
    polygon: CuPoint[];
}

export function SourcePane(props: SourcePaneProps) {
    const fieldReview = props.view === "fields" && (props.fieldReview || props.comparison !== undefined);
    const entry = useRef<HTMLElement>(null);
    const enterOnReady = useRef(false);
    const bindEntry = props.entryRef;
    const attachEntry = useCallback((element: HTMLElement | null) => {
        entry.current = element;
        bindEntry?.(element);
    }, [bindEntry]);
    const container = useRef<HTMLDivElement>(null), toolbar = useRef<HTMLElement>(null);
    const documentControls = useRef<HTMLDivElement>(null);
    const pendingFocus = useRef<HTMLElement | null>(null);
    const handledReveal = useRef<number | null>(null);
    const previousView = useRef<{ pageNumber: number; zoom: number; source: LoadedSource | null } | null>(null);
    const [pageReset, setPageReset] = useState(props.pageNumber);
    const previewScroll = useRef<{ pageNumber: number; source: LoadedSource | null; left: number; top: number } | null>(null);
    const zoomAnchor = useRef<{ point: CuPoint; client: CuPoint; page: LoadedSource["pages"][number];
        rotation: number; request: number | null } | null>(null);
    const sourceId = useId();
    const [available, setAvailable] = useState<PageSize & { frame: PageSize }>({
        width: 800, height: 650, frame: { width: 864, height: 710 },
    });
    const [fit, setFit] = useState<"page" | "width" | null>("page");
    const [manualZoom, setManualZoom] = useState(1);
    const [rotation, setRotation] = useState(0);
    const [pan, setPan] = useState<CuPoint | null>(null);
    const pendingPanScroll = useRef(false);
    const [reserve, setReserve] = useState(0);
    const [popupSize, setPopupSize] = useState<(PageSize & { fieldId: string }) | null>(null);
    const [navigationError, setNavigationError] = useState<string | null>(null);
    const drag = useRef<{ client: CuPoint; pan: CuPoint; moved: boolean; target: ProjectedOutline | ProjectedTable | undefined } | null>(null);
    const pageNumber = props.jsonPreviewPage ?? props.pageNumber;
    const currentPage = props.source?.pages.find(value => value.pageNumber === props.pageNumber);
    const page = pageNumber === props.pageNumber ? currentPage : props.source?.pages.find(value => value.pageNumber === pageNumber);
    const zoom = currentPage && fit ? getFitZoom(currentPage, available, rotation, fit) : manualZoom;
    const fitPageZoom = currentPage ? getFitZoom(currentPage, available, rotation, "page") : 1;
    const minZoom = Math.min(0.25, fitPageZoom, zoom), maxZoom = Math.max(3, fitPageZoom, zoom);
    const { canvas, renderedPage, renderKey, dpr, ready, hasPreview, renderError, layerFrame, layersReady, projectionSize, size, displayedPageNumber } =
        useSourceRendering({ source: props.source, page, pageNumber, zoom, rotation, available,
            loading: props.loading, error: props.error, onRenderStatus: props.onRenderStatus });
    const loading = !ready && !props.error && !renderError;
    useLayoutEffect(() => {
        if (!enterOnReady.current || loading) return;
        enterOnReady.current = false;
        const element = entry.current;
        if (ready && element && element.ownerDocument.activeElement === element) focusNavigationTarget(container.current);
    }, [loading, ready]);
    const temporaryPage = pageNumber !== props.pageNumber;
    const markdownPinned = props.markdownPinned;
    const markdownSearch = props.markdownSearch;
    const searchCoveredByPin = markdownPinned && markdownSearch && sameMarkdownRanges(markdownPinned.ranges, markdownSearch.ranges);
    const markdownPreview = props.markdownPreview === markdownPinned ? null : props.markdownPreview;
    const markdownTarget = markdownPreview ?? markdownPinned;
    const [previewPan, setPreviewPan] = useState<{ frame: typeof layerFrame; target: JsonSourceTarget; position: CuPoint } | null>(null);
    const display = size ?? (page ? {
        width: (rotation % 180 ? page.height : page.width) * zoom,
        height: (rotation % 180 ? page.width : page.height) * zoom,
    } : { width: 0, height: 0 });
    const currentPreviewPan = temporaryPage && ready && previewPan?.frame === layerFrame &&
        previewPan.target === props.jsonSource ? previewPan.position : null;
    const layout = getScrollablePageLayout(display, { width: available.width + 64, height: available.height + 60 },
        currentPreviewPan ?? pan, currentPreviewPan ? 0 : reserve, available.frame);
    const paperPosition = useCallback((): CuPoint | null => {
        const viewport = container.current, paper = renderedPage.current;
        if (!viewport || !paper) return null;
        const bounds = viewport.getBoundingClientRect(), frame = paper.getBoundingClientRect();
        return { x: frame.x - bounds.x - viewport.clientLeft, y: frame.y - bounds.y - viewport.clientTop };
    }, [renderedPage]);
    const movePaper = useCallback((position: CuPoint): void => {
        pendingPanScroll.current = true;
        setManualZoom(zoom); setFit(null); setPan(position);
    }, [zoom]);
    const shiftPaper = useCallback((offset: CuPoint): void => {
        const current = paperPosition();
        if (current) movePaper({ x: current.x + offset.x, y: current.y + offset.y });
    }, [paperPosition, movePaper]);
    useLayoutEffect(() => {
        const viewport = container.current;
        if (!viewport) return;
        // ResizeObserver cannot settle scrollbar changes during synchronous anchor corrections.
        const bounds = viewport.getBoundingClientRect();
        const width = bounds.width - viewport.offsetWidth + viewport.clientWidth - 64;
        const height = bounds.height - viewport.offsetHeight + viewport.clientHeight - 60;
        if (width > 0 && height > 0 && (Math.abs(width - available.width) > 0.01 || Math.abs(height - available.height) > 0.01 ||
            Math.abs(bounds.width - available.frame.width) > 0.01 || Math.abs(bounds.height - available.frame.height) > 0.01)) {
            if (zoomAnchor.current) pendingPanScroll.current = true;
            setAvailable({ width, height, frame: { width: bounds.width, height: bounds.height } });
            return;
        }
        if (!pendingPanScroll.current) return;
        pendingPanScroll.current = false;
        viewport.scrollLeft = layout.scroll.x;
        viewport.scrollTop = layout.scroll.y;
    });
    const group = props.active ? isFieldGroup(props.active) : false;
    const pinnedGroup = props.pinned ? isFieldGroup(props.pinned) : false;
    const wholeTable = props.content?.tables?.some(table => table.id === props.active?.id);
    const objectPreview = props.preview && props.view === "fields" &&
        (props.active?.type === "object" || (group && (props.active?.origin === "label" || Boolean(props.comparison))));
    const showCard = Boolean(props.preview && props.active && (!group || objectPreview) && !wholeTable &&
        (!props.active.detailView || props.active.detailView === "paragraphs"));
    const valuePreview = props.preview && isValueSourceField(props.view, props.active);
    const previewInSelection = Boolean(props.pinned && props.active && (props.pinned.id === props.active.id ||
        (pinnedGroup && props.active.id.startsWith(`${props.pinned.id}/`))));
    const captureControlFocus = (requested?: HTMLElement): void => {
        const target = requested ?? container.current?.ownerDocument.activeElement;
        if (target instanceof HTMLElement &&
            (toolbar.current?.contains(target) || documentControls.current?.contains(target))) pendingFocus.current = target;
    };
    useLayoutEffect(() => {
        const previous = previousView.current;
        if (props.revealRequest !== null && props.revealRequest !== handledReveal.current &&
            previous?.source === props.source && previous.pageNumber !== props.pageNumber && fit !== null && previous.zoom !== zoom) {
            setManualZoom(previous.zoom); setFit(null);
        }
        previousView.current = { pageNumber: props.pageNumber, zoom, source: props.source };
    }, [props.revealRequest, props.source, props.pageNumber, fit, zoom]);
    useLayoutEffect(() => {
        if (!ready || !pendingFocus.current) return;
        const target = pendingFocus.current;
        pendingFocus.current = null;
        if (!target.isConnected || (target.ownerDocument.activeElement !== target.ownerDocument.body && target.ownerDocument.activeElement !== target)) return;
        const next = target.matches(":disabled") ? target.closest(".cu-page-controls, .cu-view-controls")
            ?.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled)") : target;
        next?.focus({ preventScroll: true });
    }, [ready, props.regionIndex, props.pageNumber]);
    useEffect(() => {
        const element = container.current;
        if (!element) return;
        const observer = new ResizeObserver(entries => {
            const bounds = entries[0]?.contentRect;
            if (bounds && bounds.width > 64 && bounds.height > 60) {
                const frame = element.getBoundingClientRect();
                setAvailable({ width: bounds.width - 64, height: bounds.height - 60,
                    frame: { width: frame.width, height: frame.height } });
            }
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        zoomAnchor.current = null; pendingPanScroll.current = false; setPan(null); setReserve(0); container.current?.scrollTo(0, 0);
        setPageReset(props.pageNumber);
    }, [props.pageNumber]);
    useEffect(() => { if (!props.hasSelection) setReserve(0); }, [props.hasSelection]);
    useEffect(captureControlFocus, [props.source, props.pageNumber, zoom, rotation, renderKey, dpr]);
    const geometry = useMemo(() => {
        const cuPage = props.content?.pages.find(value => value.pageNumber === pageNumber) ??
            props.labelContent?.pages.find(value => value.pageNumber === pageNumber);
        if (!ready || !projectionSize || !cuPage) return { value: null, error: null };
        try { return { value: createPageGeometry(cuPage, projectionSize, { zoom: 1, rotation, pan: { x: 0, y: 0 } }), error: null }; }
        catch (error) { return { value: null, error: error instanceof Error ? error.message : String(error) }; }
    }, [props.content, props.labelContent, pageNumber, ready, projectionSize, rotation]);
    const { findMarkdownSourceText, onMarkdownSourceHover } = props;
    useLayoutEffect(() => {
        if (findMarkdownSourceText) onMarkdownSourceHover(null);
    }, [findMarkdownSourceText, onMarkdownSourceHover, pageNumber, layerFrame]);
    const markdownHoverPolygons = useMemo(() => {
        const frame = geometry.value;
        return frame ? (props.markdownHoverRegions ?? []).flatMap(region =>
            region.pageNumber === pageNumber ? [projectRegion(region, frame).polygon] : []) : [];
    }, [geometry.value, pageNumber, props.markdownHoverRegions]);
    const background = useMemo(() => {
        const outlines: ProjectedOutline[] = [], tables: ProjectedTable[] = [];
        if (!geometry.value) return { outlines, tables, error: geometry.error };
        try {
            for (const outline of props.outlines) {
                const ownGeometry = outline.page && projectionSize ? createPageGeometry(outline.page, projectionSize,
                    { zoom: 1, rotation, pan: { x: 0, y: 0 } }) : geometry.value;
                outlines.push({ ...outline, polygon: projectRegion(outline.region, ownGeometry).polygon });
            }
            for (const table of props.content?.tables ?? []) table.field.regions.forEach((region, index) => {
                if (region.pageNumber !== pageNumber) return;
                tables.push({ key: `${table.id}:${index}`, field: table.field, regionIndex: index,
                    polygon: projectRegion(region, geometry.value).polygon });
            });
            return { outlines, tables, error: null };
        } catch (error) { return { outlines: [], tables: [], error: error instanceof Error ? error.message : String(error) }; }
    }, [props.outlines, props.content, pageNumber, geometry, projectionSize, rotation]);
    const monetaryPairs = useMemo(() => monetarySourcePairs(background.outlines, props.comparison),
        [background.outlines, props.comparison]);
    const selectedPolygons = useMemo(() => {
        const project = (content: CuContent | undefined, regions: readonly CuRegion[]) => {
            if (!projectionSize || !regions.length) return [];
            const cuPage = content?.pages.find(value => value.pageNumber === pageNumber);
            if (!cuPage) return [];
            const ownGeometry = createPageGeometry(cuPage, projectionSize, { zoom: 1, rotation, pan: { x: 0, y: 0 } });
            return regions.flatMap((region, regionIndex) => region.pageNumber === pageNumber ?
                [{ regionIndex, polygon: projectRegion(region, ownGeometry).polygon }] : []);
        };
        const fieldContent = (field: CuField | null) => field?.origin === "label" ? props.labelContent ?? props.content : props.content;
        try {
            const pinned = props.pinned ? project(fieldContent(props.pinned), props.pinnedRegions) : [];
            const preview = props.preview && props.active ? project(fieldContent(props.active), props.regions) : [];
            const json = props.jsonSource ? project(props.jsonSource.content, props.jsonSource.regions) : [];
            const spanGroups = props.jsonSource?.spanGroups;
            const jsonGroups = props.jsonSource && spanGroups ? project(props.jsonSource.content, spanGroups).map(item => ({
                entryIndex: spanGroups[item.regionIndex]!.entryIndex, polygon: outsetSourceFrame(item.polygon, spanGroupPadding),
            })) : [];
            const jsonReveal = !props.jsonSourceToReveal ? [] : props.jsonSourceToReveal === props.jsonSource ? json :
                project(props.jsonSourceToReveal.content, props.jsonSourceToReveal.regions);
            const markdown = markdownPreview ? project(markdownPreview.content, markdownPreview.regions) : [];
            const markdownSelection = markdownPinned ? project(markdownPinned.content, markdownPinned.regions) : [];
            const markdownMatches = markdownSearch ? project(markdownSearch.content, markdownSearch.regions) : [];
            const framesFor = (field: CuField | null, regions: typeof pinned) => {
                const compared = field && props.comparison?.byFieldId.get(field.id);
                const related = monetaryPairs.filter(pair => pair.amount.field.id === compared?.extracted?.id);
                const extractedGroup = field?.type === "object" ? compared?.extracted : undefined;
                const groupPairs = extractedGroup && (field?.origin === "label" || field === extractedGroup) ?
                    monetaryPairs.filter(pair => extractedGroup.children.includes(pair.amount.field) &&
                        extractedGroup.children.includes(pair.currency.field)) : [];
                if (field && groupPairs.length) {
                    if (field.origin === "label") {
                        const monetaryNodes = compared?.children.filter(node => groupPairs.some(pair =>
                            node.extracted === pair.amount.field || node.extracted === pair.currency.field)) ?? [];
                        const monetaryRegions = monetaryNodes.flatMap(node => fieldRegions(node.label ?? null));
                        if (fieldRegions(field).every(region => monetaryRegions.includes(region))) {
                            return sourceSelectionFrames(regions, background.outlines.filter(outline =>
                                !monetaryNodes.some(node => node === props.comparison?.byFieldId.get(outline.field.id)) &&
                                !groupPairs.some(pair => pair.currency === outline)).map(outline => outline.polygon), true);
                        }
                    } else {
                        const originals = fieldRegions(field);
                        const grouped = groupPairs.flatMap(pair => {
                            const amount = regions.find(region => region.regionIndex === originals.indexOf(pair.amount.region));
                            const currency = regions.find(region => region.regionIndex === originals.indexOf(pair.currency.region));
                            const frame = amount && currency && sourceObjectPreviewFrame([amount, currency]);
                            return frame ? [frame] : [];
                        });
                        if (grouped.length) return regions.flatMap(region => {
                            const frame = grouped.find(item => item.regionIndices.includes(region.regionIndex));
                            return frame ? frame.regionIndices[0] === region.regionIndex ? [frame] : [] :
                                [{ regionIndices: [region.regionIndex], polygon: region.polygon }];
                        });
                    }
                }
                const display = field?.origin === "label" ? regions : regions.map(region => {
                    const pair = related.find(item => item.amount.regionIndex === region.regionIndex);
                    return pair ? { ...region, polygon: sourceObjectPreviewFrame([
                        region, { regionIndex: region.regionIndex, polygon: pair.currency.polygon },
                    ])!.polygon } : region;
                });
                const merge = isValueSourceField(props.view, field) && display.length > 1;
                const counterpartId = field?.origin === "label" ? compared?.extracted?.id : undefined;
                const counterpartPolygons = counterpartId ? background.outlines
                    .filter(outline => outline.field.id === counterpartId).map(outline => outline.polygon) : [];
                return merge ? sourceSelectionFrames(display,
                    background.outlines.filter(outline => outline.field.id !== field.id &&
                        (!compared || props.comparison?.byFieldId.get(outline.field.id) !== compared) &&
                        !related.some(pair => pair.currency === outline) &&
                        !(props.view === "fields" && (regions.some(region => polygonContainsPolygon(region.polygon, outline.polygon)) ||
                            counterpartPolygons.some(polygon => polygonContainsPolygon(polygon, outline.polygon) &&
                                polygonContainsPolygon(outline.polygon, polygon))))).map(outline => outline.polygon),
                    field.origin === "label") :
                    display.map(item => ({ regionIndices: [item.regionIndex], polygon: item.polygon }));
            };
            const decorate = (frames: ReturnType<typeof sourceSelectionFrames>, field: CuField | null) => {
                const extracted = field && (props.comparison?.byFieldId.get(field.id)?.extracted ??
                    (fieldReview && field.origin !== "label" ? field : undefined));
                const confidenceFrame = extracted && background.outlines.some(outline =>
                    outline.field.hasValue && isLowConfidence(outline.field, props.settings.threshold) &&
                    (outline.field.id === extracted.id || outline.field.id.startsWith(`${extracted.id}/`) ||
                        monetaryPairs.some(pair => (pair.amount.field.id === extracted.id || pair.currency.field.id === extracted.id) &&
                            (pair.amount === outline || pair.currency === outline))));
                // Leave room for both strokes and their antialiased edges.
                const padding = confidenceFrame ? 3 : field?.origin === "label" ? 1 : 0;
                return padding ? frames.map(frame => ({ ...frame, polygon: outsetSourceFrame(frame.polygon, padding) })) : frames;
            };
            const previewRegions = valuePreview || objectPreview || props.active?.detailView ? preview :
                preview.filter(item => item.regionIndex === props.regionIndex);
            const objectFrame = objectPreview ? sourceObjectPreviewFrame(preview) : undefined;
            return {
                pinned, preview, json, jsonGroups, jsonReveal, markdown, markdownSelection, markdownMatches,
                frames: decorate(framesFor(props.pinned, pinned), props.pinned),
                previewFrames: decorate(objectFrame ? [objectFrame] : framesFor(props.active, previewRegions), props.active),
                card: showCard ? objectFrame?.polygon ??
                    sourcePopoverPoints(props.preview ? preview : pinned, props.regionIndex, props.active?.origin === "label") : undefined,
                error: null,
            };
        } catch (error) { return { pinned: [], preview: [], json: [], jsonGroups: [], jsonReveal: [], markdown: [],
            markdownSelection: [], markdownMatches: [],
            frames: [], previewFrames: [], card: undefined, error: error instanceof Error ? error.message : String(error) }; }
    }, [background, monetaryPairs, projectionSize, rotation, props.content, props.labelContent, props.view, props.pinned, props.pinnedRegions,
        props.preview, props.active, props.regions, props.regionIndex, pageNumber, props.comparison, props.settings.threshold,
        props.jsonSource, props.jsonSourceToReveal, markdownPreview, markdownPinned, markdownSearch, showCard, valuePreview, objectPreview, fieldReview]);
    const coveredPinnedFrames = props.source?.kind === "pdf" && props.view === "fields" &&
        valuePreview && props.pointerPreview && !previewInSelection && !pinnedGroup ?
        selectedPolygons.frames.filter(frame => selectedPolygons.previewFrames.some(previewFrame =>
            frame.regionIndices.every(regionIndex => {
                // Compare real sources, not the fixed outline's decorative padding.
                const region = selectedPolygons.pinned.find(item => item.regionIndex === regionIndex);
                return region !== undefined && polygonContainsPolygon(previewFrame.polygon, region.polygon);
            }))) : [];
    const interactingReviewFields = [props.preview && props.pointerPreview ? props.active : null, props.pinned].flatMap(field => {
        if (!field) return [];
        const extracted = props.comparison?.byFieldId.get(field.id)?.extracted ??
            (fieldReview && field.origin !== "label" ? field : undefined);
        return extracted ? [extracted] : [];
    });
    const interactingMoney = monetaryPairs.filter(pair => interactingReviewFields.some(field =>
        [pair.amount.field.id, pair.currency.field.id].some(id => id === field.id || id.startsWith(`${field.id}/`))));
    const monetaryConfidenceFrames = monetaryPairs.flatMap(pair => {
        if (!(pair.amount.low || pair.currency.low)) return [];
        const frame = sourceObjectPreviewFrame([pair.amount, pair.currency]);
        return frame ? [{ pair, polygon: frame.polygon }] : [];
    });
    const pairedConfidenceOutlines = new Set(monetaryConfidenceFrames.flatMap(frame =>
        [frame.pair.amount, frame.pair.currency]));
    const interactingPolygons = background.outlines.filter(outline =>
        interactingReviewFields.some(field => outline.field.id === field.id || outline.field.id.startsWith(`${field.id}/`)) ||
        interactingMoney.some(pair => pair.amount === outline || pair.currency === outline)).map(outline => outline.polygon);
    const spanReveal = props.jsonSourceToReveal ?? (props.revealMarkdownSearch ? markdownSearch : markdownPinned);
    const activePolygons = props.jsonSourceToReveal ? selectedPolygons.jsonReveal : props.revealMarkdownSearch ? selectedPolygons.markdownMatches :
        markdownPinned ? selectedPolygons.markdownSelection :
        props.preview ? selectedPolygons.preview : selectedPolygons.pinned;
    const markdownPolygons = markdownPreview ? selectedPolygons.markdown : selectedPolygons.markdownSelection;
    const jsonSourceLocated = props.jsonSource && props.jsonSource.path === props.jsonSourceToReveal?.path;
    const jsonHoverActive = props.jsonPreviewPage !== undefined;
    const continuationPage = useMemo(() => {
        const target: SourceLocationTarget | undefined = markdownPinned ??
            (props.jsonSourceToReveal?.mode === "span" ? props.jsonSourceToReveal : undefined);
        const source = props.source;
        if (!target || source?.kind !== "pdf") return undefined;
        const pages = availableRegionPages(target.regions, number => hasSourcePage(source.pages, number));
        const index = pages.indexOf(props.pageNumber);
        return index < 0 ? (markdownPinned ? pages.find(number => number > props.pageNumber) : undefined) : pages[index + 1];
    }, [props.jsonSourceToReveal, markdownPinned, props.source, props.pageNumber]);
    const reportMarkdownVisibility = useCallback(() => {
        const viewport = container.current;
        if (!viewport || !markdownTarget?.regions.length) return;
        const hasCurrentPage = markdownTarget.regions.some(region => region.pageNumber === props.pageNumber);
        if (!hasCurrentPage) { props.onMarkdownVisibility(markdownTarget, props.pageNumber, true); return; }
        const origin = layersReady ? paperPosition() : null;
        const offscreen = origin && markdownPolygons.length ? markdownPolygons.some(({ polygon }) =>
            polygon.some(({ x, y }) => x + origin.x < 0 || y + origin.y < 0 ||
                x + origin.x > viewport.clientWidth || y + origin.y > viewport.clientHeight)) : null;
        props.onMarkdownVisibility(markdownTarget, props.pageNumber, offscreen);
    }, [markdownTarget, markdownPolygons, layersReady, paperPosition, props.onMarkdownVisibility, props.pageNumber]);
    useLayoutEffect(reportMarkdownVisibility, [reportMarkdownVisibility, layout.paper.x, layout.paper.y, available]);
    useLayoutEffect(() => {
        const viewport = container.current;
        if (!viewport) return;
        const saved = previewScroll.current;
        if (saved && (saved.source !== props.source || saved.pageNumber !== props.pageNumber)) previewScroll.current = null;
        const currentScroll = () => ({ pageNumber: props.pageNumber, source: props.source,
            left: viewport.scrollLeft, top: viewport.scrollTop });
        if (temporaryPage) {
            // Until the target raster is ready, the committed frame is still displayed.
            previewScroll.current ??= currentScroll();
            if (currentPreviewPan) viewport.scrollTo(layout.scroll.x, layout.scroll.y);
        } else if (jsonHoverActive && layersReady && selectedPolygons.json.length) {
            const origin = paperPosition();
            if (!origin || !viewport.clientWidth || !viewport.clientHeight) return;
            const current = currentScroll(), original = previewScroll.current ?? current;
            try {
                // Measure from the committed camera, not an earlier hover's scroll position.
                const x = origin.x + current.left - original.left, y = origin.y + current.top - original.top;
                const points = selectedPolygons.json.flatMap(item => item.polygon.map(point => ({ x: x + point.x, y: y + point.y })));
                const offset = getRevealOffset(points, { width: viewport.clientWidth, height: viewport.clientHeight });
                const left = original.left - offset.x, top = original.top - offset.y;
                if (Math.abs(left - current.left) < 0.5 && Math.abs(top - current.top) < 0.5) return;
                previewScroll.current ??= original;
                zoomAnchor.current = null;
                viewport.scrollTo(left, top);
                setNavigationError(null);
            } catch (error) { setNavigationError(error instanceof Error ? error.message : String(error)); }
        } else if (!jsonHoverActive && ready && previewScroll.current) {
            viewport.scrollTo(previewScroll.current.left, previewScroll.current.top);
            previewScroll.current = null;
        }
    }, [temporaryPage, jsonHoverActive, props.pageNumber, props.source, ready, layersReady, selectedPolygons.json,
        paperPosition, currentPreviewPan, layout.scroll.x, layout.scroll.y]);
    const previewTarget = props.jsonSource;
    useLayoutEffect(() => {
        if (!temporaryPage) { setPreviewPan(null); return; }
        const viewport = container.current;
        if (!layersReady || !layerFrame || !viewport || !previewTarget || !selectedPolygons.json.length ||
            (previewPan?.frame === layerFrame && previewPan.target === previewTarget)) return;
        try {
            const viewportSize = { width: viewport.clientWidth, height: viewport.clientHeight };
            const { paper } = getScrollablePageLayout(display, viewportSize, null);
            const points = selectedPolygons.json.flatMap(item => item.polygon.map(point => ({
                x: paper.x + point.x, y: paper.y + point.y,
            })));
            const offset = getRevealOffset(points, viewportSize);
            setPreviewPan({ frame: layerFrame, target: previewTarget, position: { x: paper.x + offset.x, y: paper.y + offset.y } });
            setNavigationError(null);
        } catch (error) { setNavigationError(error instanceof Error ? error.message : String(error)); }
    }, [temporaryPage, layersReady, layerFrame, previewTarget, selectedPolygons.json, display, previewPan]);
    const revealCard = !spanReveal && showCard;
    const cardPolygon = selectedPolygons.card;
    // An already-rendered preview can become the committed page before its camera reset runs.
    const revealReady = ready && !jsonHoverActive && pageReset === props.pageNumber;
    const measureCard = useCallback((next: PageSize): void => {
        const fieldId = props.active?.id;
        if (fieldId) setPopupSize(current => current?.fieldId === fieldId && current.width === next.width && current.height === next.height ?
            current : { ...next, fieldId });
    }, [props.active?.id]);
    useLayoutEffect(() => {
        const request = props.revealRequest, viewport = container.current;
        if (!revealReady || request === null || request === handledReveal.current || !viewport ||
            !activePolygons.length || (revealCard && !cardPolygon)) return;
        if (!spanReveal && props.preview && props.active?.id !== props.pinned?.id) return;
        if (revealCard && popupSize?.fieldId !== props.active?.id) return;
        const origin = paperPosition();
        if (!origin) return;
        try {
            const { x, y } = origin;
            const viewportSize = { width: viewport.clientWidth, height: viewport.clientHeight };
            let offset: CuPoint;
            if (spanReveal) {
                offset = getResultRevealOffset(activePolygons.map(item =>
                    item.polygon.map(point => ({ x: x + point.x, y: y + point.y }))), viewportSize);
            } else {
                const points = revealCard && cardPolygon ? cardPolygon : activePolygons.flatMap(item => item.polygon);
                let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
                for (const point of points) {
                    left = Math.min(left, point.x); right = Math.max(right, point.x);
                    top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
                }
                const height = revealCard ? popupSize?.height ?? 0 : 0;
                const space = height ? height + SOURCE_POPOVER_GAP + 8 : 8;
                const nextReserve = Math.max(0, bottom + space - display.height - 30);
                if (Math.abs(nextReserve - reserve) > 0.01) {
                    setManualZoom(zoom); setFit(null); setReserve(nextReserve); return;
                }
                const startY = bottom - top + space + 8 > viewportSize.height && height ? bottom : top - 8;
                offset = getRevealOffset([{ x: x + left - 8, y: y + startY },
                    { x: x + right + 8, y: y + bottom + space }], viewportSize);
            }
            if (Math.abs(offset.x) > 0.01 || Math.abs(offset.y) > 0.01) shiftPaper(offset);
            handledReveal.current = request;
            setNavigationError(null);
        } catch (error) { handledReveal.current = request; setNavigationError(error instanceof Error ? error.message : String(error)); }
    }, [props.revealRequest, props.preview, props.active, props.pinned, spanReveal, revealReady, activePolygons,
        cardPolygon, revealCard, popupSize, display.height, zoom, reserve, paperPosition, shiftPaper]);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const applyZoom = (value: number, client?: CuPoint): void => {
        const viewport = container.current, paper = renderedPage.current;
        if (!page || !viewport || !paper) return;
        try {
            const next = Math.max(minZoom, Math.min(maxZoom, value));
            if (next === zoomRef.current) return;
            const frame = paper.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
            if (frame.width <= 0 || frame.height <= 0) throw new Error("Wait for a visible source frame before zooming.");
            const anchor = client ?? { x: bounds.x + viewport.clientWidth / 2, y: bounds.y + viewport.clientHeight / 2 };
            const currentGeometry = createPageGeometry(page, rotation % 180 ? { width: frame.height, height: frame.width } : frame,
                { zoom: 1, rotation, pan: { x: 0, y: 0 } });
            zoomAnchor.current = { point: transformPoint(currentGeometry.inverse, { x: anchor.x - frame.x, y: anchor.y - frame.y }),
                client: anchor, page, rotation, request: props.revealRequest };
            zoomRef.current = next;
            handledReveal.current = props.revealRequest;
            props.onDismissPreview(); setReserve(0); setFit(null); setManualZoom(next); setNavigationError(null);
        } catch (error) { setNavigationError(error instanceof Error ? error.message : String(error)); }
    };
    const zoomHandler = useRef(applyZoom);
    zoomHandler.current = applyZoom;
    useEffect(() => {
        const viewport = container.current;
        if (!viewport) return;
        const wheel = (event: WheelEvent): void => {
            if (!event.ctrlKey && !event.metaKey) { zoomAnchor.current = null; return; }
            event.preventDefault();
            try { zoomHandler.current(zoomRef.current * wheelZoomFactor(event.deltaY, event.deltaMode, viewport.clientHeight),
                { x: event.clientX, y: event.clientY }); }
            catch (error) { setNavigationError(error instanceof Error ? error.message : String(error)); }
        };
        viewport.addEventListener("wheel", wheel, { passive: false });
        return () => viewport.removeEventListener("wheel", wheel);
    }, []);
    const maintainZoomAnchor = useCallback((): boolean => {
        const anchor = zoomAnchor.current, paper = renderedPage.current;
        if (!anchor || !paper || !page || pendingPanScroll.current) return false;
        if (anchor.page !== page || anchor.rotation !== rotation || anchor.request !== props.revealRequest) {
            zoomAnchor.current = null; return false;
        }
        const frame = paper.getBoundingClientRect();
        if (frame.width <= 0 || frame.height <= 0) return false;
        const nextGeometry = createPageGeometry(page, rotation % 180 ? { width: frame.height, height: frame.width } : frame,
            { zoom: 1, rotation, pan: { x: 0, y: 0 } });
        const point = transformPoint(nextGeometry.matrix, anchor.point);
        const dx = anchor.client.x - frame.x - point.x, dy = anchor.client.y - frame.y - point.y;
        const aligned = Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001;
        if (!aligned) shiftPaper({ x: dx, y: dy });
        return aligned;
    }, [page, rotation, props.revealRequest, renderedPage, shiftPaper]);
    useLayoutEffect(() => { maintainZoomAnchor(); },
        [maintainZoomAnchor, zoom, fit, ready, display.width, display.height, pan, reserve, available]);
    const { onSourceRegionsReady } = props;
    useLayoutEffect(() => {
        if (layersReady && !temporaryPage) onSourceRegionsReady?.(pageNumber);
    }, [layersReady, temporaryPage, pageNumber, onSourceRegionsReady]);
    // Native scrolling can outlive the rendered zoom frame.
    useEffect(() => {
        const anchor = zoomAnchor.current, viewport = container.current;
        const view = viewport?.ownerDocument.defaultView;
        if (!ready || !anchor || !viewport || !view) return;
        let frameId = 0, stableFrames = 0, previous = "";
        const settle = (): void => {
            if (zoomAnchor.current !== anchor) return;
            const aligned = maintainZoomAnchor(), frame = renderedPage.current?.getBoundingClientRect();
            if (!frame) return;
            const state = `${viewport.scrollLeft},${viewport.scrollTop},${frame.x},${frame.y},${frame.width},${frame.height}`;
            stableFrames = aligned && state === previous ? stableFrames + 1 : 0;
            previous = state;
            if (stableFrames >= 4) zoomAnchor.current = null;
            else frameId = view.requestAnimationFrame(settle);
        };
        frameId = view.requestAnimationFrame(settle);
        return () => view.cancelAnimationFrame(frameId);
    }, [ready, zoom, maintainZoomAnchor, renderedPage]);
    const sourcePoint = (clientX: number, clientY: number): CuPoint | undefined => {
        const frame = renderedPage.current?.getBoundingClientRect();
        return frame ? { x: clientX - frame.x, y: clientY - frame.y } : undefined;
    };
    const hit = (clientX: number, clientY: number): ProjectedOutline | ProjectedTable | undefined => {
        const point = sourcePoint(clientX, clientY);
        if (!point) return undefined;
        const currencyHits = monetaryPairs.filter(pair => pointInPolygon(point, pair.currency.polygon));
        if (currencyHits.length === 1) return currencyHits[0]!.amount;
        const outline = background.outlines.find(item => pointInPolygon(point, item.polygon));
        return outline ? monetaryPairs.find(pair => pair.currency === outline)?.amount ?? outline :
            background.tables.find(table => pointInPolygon(point, table.polygon));
    };
    const isTable = (field: CuField): boolean => props.content?.tables?.some(table => table.field === field) ?? false;
    const selectSource = (field: CuField, index: number): void => {
        if (isTable(field)) props.onSelectTable(field, index);
        else props.onSelect(field, index);
    };
    const resetView = (): void => {
        zoomAnchor.current = null; handledReveal.current = props.revealRequest;
        props.onDismissPreview(); pendingPanScroll.current = false; setReserve(0); setPan(null); container.current?.scrollTo(0, 0);
    };
    const region = props.regions[props.regionIndex];
    const unavailable = props.source && region && !hasSourcePage(props.source.pages, region.pageNumber);
    const error = props.error ?? renderError;
    useEffect(() => {
        if (hasPreview || error !== null) props.onPreviewSettled?.();
    }, [hasPreview, error, props.onPreviewSettled]);
    const sourceStyle: CSSProperties & { "--cu-source-viewport-height": string } = {
        "--cu-source-viewport-height": `${available.height + 60}px`,
    };
    const fitDocument = (value: "page" | "width"): void => { resetView(); setFit(value); };
    const rotateDocument = (): void => { resetView(); setRotation(value => (value + 90) % 360); };
    const sourceControls = () => [...(renderedPage.current?.querySelectorAll<SVGPolygonElement>(sourceRegionControls) ?? [])];
    const firstToolbarButton = () => toolbar.current?.querySelector<HTMLButtonElement>(
        'button:not(:disabled, [aria-disabled="true"], [tabindex="-1"])',
    );
    const viewport = (
        <div className="cu-document-container" ref={container} role="group" aria-label="Source viewport"
            aria-describedby={`${sourceId}-summary ${sourceId}-pan-help`} aria-disabled={!ready} tabIndex={ready ? 0 : -1}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Escape"
            onKeyDown={event => {
                if (event.key === "Escape" && drag.current) {
                    event.preventDefault(); event.stopPropagation();
                    if (drag.current.moved) movePaper(drag.current.pan);
                    drag.current = null; return;
                }
                if (!ready) return;
                if (event.target instanceof SVGPolygonElement && event.target.matches(sourceRegionControls)) {
                    const direction = arrowDirection(event, "vertical");
                    if (direction && (focusAdjacentNavigationTarget(sourceControls(), event.target, direction) ||
                        focusNavigationTarget(direction < 0 ? container.current : firstToolbarButton()))) event.preventDefault();
                    return;
                }
                if (event.target !== event.currentTarget) return;
                if (!["Control", "Meta", "Shift", "Alt"].includes(event.key)) zoomAnchor.current = null;
                const offset = event.key === "ArrowLeft" ? { x: -40, y: 0 } : event.key === "ArrowRight" ? { x: 40, y: 0 } :
                    event.key === "ArrowUp" ? { x: 0, y: -40 } : event.key === "ArrowDown" ? { x: 0, y: 40 } : undefined;
                if (offset) {
                    event.preventDefault(); props.onDismissPreview(); handledReveal.current = props.revealRequest;
                    shiftPaper(offset);
                }
            }}
            onPointerDown={event => {
                if (findMarkdownSourceText) onMarkdownSourceHover(null);
                if (!ready || event.button !== 0 || (event.target instanceof Element && event.target.closest(".cu-source-popover"))) return;
                zoomAnchor.current = null;
                // Native scrollbar presses target the viewport, not the document stage.
                if (event.target === event.currentTarget) return;
                const current = paperPosition();
                if (!current) return;
                event.preventDefault(); event.currentTarget.focus({ preventScroll: true });
                drag.current = { client: { x: event.clientX, y: event.clientY }, pan: current, moved: false, target: hit(event.clientX, event.clientY) };
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={event => {
                if (drag.current) {
                    const dx = event.clientX - drag.current.client.x, dy = event.clientY - drag.current.client.y;
                    if (Math.hypot(dx, dy) > 4) drag.current.moved = true;
                    if (drag.current.moved) {
                        props.onDismissPreview(); handledReveal.current = props.revealRequest;
                        movePaper({ x: drag.current.pan.x + dx, y: drag.current.pan.y + dy });
                    }
                    return;
                }
                if (findMarkdownSourceText && event.pointerType !== "touch" && event.buttons === 0) {
                    const point = layersReady && event.target instanceof Node && renderedPage.current?.contains(event.target) ?
                        sourcePoint(event.clientX, event.clientY) : undefined;
                    const hover = point && geometry.value ?
                        findMarkdownSourceText(pageNumber, transformPoint(geometry.value.inverse, point)) : null;
                    onMarkdownSourceHover(hover);
                }
                if (!ready) return;
                const target = hit(event.clientX, event.clientY);
                if (target && !isTable(target.field)) props.onHover(target.field, target.regionIndex);
                else if (target) props.onDismissPreview();
                else if (props.preview && props.active) props.onLeave(props.active);
            }}
            onPointerUp={event => {
                const current = drag.current;
                drag.current = null;
                if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                if (current && !current.moved) {
                    if (current.target) selectSource(current.target.field, current.target.regionIndex);
                    else props.onClear();
                }
            }}
            onScroll={() => {
                maintainZoomAnchor(); reportMarkdownVisibility();
                if (findMarkdownSourceText) onMarkdownSourceHover(null);
            }}
            onPointerLeave={() => {
                if (findMarkdownSourceText) onMarkdownSourceHover(null);
                if (props.preview && props.active && !drag.current) props.onLeave(props.active);
            }}
            onPointerCancel={() => { drag.current = null; }} onLostPointerCapture={() => { drag.current = null; }}
        >
            <div className="cu-document-stage" style={{
                minWidth: layout.stage.width, minHeight: layout.stage.height,
            }}>
                <div className="cu-rendered-page" ref={renderedPage} data-testid="rendered-page"
                    style={{ width: display.width, height: display.height, visibility: hasPreview ? "visible" : "hidden",
                        left: Math.floor(layout.paper.x), top: Math.floor(layout.paper.y),
                        transform: `translate(${layout.paper.x % 1}px, ${layout.paper.y % 1}px)` }}>
                    <canvas ref={canvas} role="img" aria-label={`Rendered source page ${displayedPageNumber ?? pageNumber}`} data-testid="source-canvas" />
                    {layersReady && background.tables.length > 0 && <svg className="cu-overlay cu-source-tables" data-testid="source-tables"
                        width={layerFrame?.size.width} height={layerFrame?.size.height} role="group" aria-label="Source tables" focusable="false">
                        {background.tables.map((table, index) => <polygon key={table.key} data-table-id={table.field.id}
                            data-region-index={table.regionIndex} points={table.polygon.map(point => `${point.x},${point.y}`).join(" ")}
                            role="button" aria-label={`Locate ${table.field.name} in results`}
                            aria-keyshortcuts="ArrowUp ArrowDown"
                            tabIndex={index === 0 ? 0 : -1} fill="transparent" stroke="none"
                            onFocus={props.onDismissPreview}
                            onKeyDown={event => {
                                if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault(); props.onSelectTable(table.field, table.regionIndex);
                                }
                            }} />)}
                    </svg>}
                    {layersReady && background.outlines.length > 0 && <svg className="cu-overlay cu-source-regions" data-testid="result-overlay"
                        data-result-view={props.view} role="group" aria-label="Extracted source regions" focusable="false"
                        width={layerFrame?.size.width} height={layerFrame?.size.height}>
                        <g className="cu-source-highlight-edges" aria-hidden="true" pointerEvents="none">
                            {background.outlines.filter(outline => outline.enabled && !outline.low &&
                                !pairedConfidenceOutlines.has(outline)).map(outline => <path key={outline.key} data-source-edge-id={outline.field.id}
                                d={`M ${outline.polygon.map(point => `${point.x},${point.y}`).join(" L ")} Z`}
                                fill="none" stroke={outline.color} strokeWidth={2} strokeLinejoin="round"
                                style={outline.field.hasValue ? { stroke: `var(--cu-default-review-fill, ${outline.color})` } : undefined}
                                vectorEffect="non-scaling-stroke" />)}
                        </g>
                        {background.outlines.map((outline, index) => <polygon key={outline.key} data-outline-id={outline.field.id}
                            data-region-index={outline.regionIndex}
                            role="button" aria-label={`Select source of ${fieldLabel(outline.field)}, region ${outline.regionIndex + 1}`}
                            aria-keyshortcuts="ArrowUp ArrowDown Shift+ArrowRight"
                            aria-describedby={props.active?.id === outline.field.id && showCard ? `${props.previewId}-content` : undefined}
                            tabIndex={index === 0 ? 0 : -1} points={outline.polygon.map(point => `${point.x},${point.y}`).join(" ")}
                            fill={outline.enabled ? outline.color : "none"} fillOpacity={1} stroke="none"
                            style={outline.enabled && outline.field.hasValue ?
                                { fill: `var(--cu-default-review-fill, ${outline.color})` } : undefined}
                            onFocus={() => isTable(outline.field) ? props.onDismissPreview() : props.onHover(outline.field, outline.regionIndex, true)}
                            onBlur={() => props.onLeave(outline.field)}
                            onKeyDown={event => {
                                if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault(); selectSource(outline.field, outline.regionIndex);
                                }
                            }} />)}
                        {/* Paint confidence strokes after every fill so pixel-snapped polygons cannot cover them. */}
                        {background.outlines.some(outline => outline.low) &&
                            <g className="cu-source-highlight-edges" aria-hidden="true" pointerEvents="none">
                                {background.outlines.filter(outline => outline.low &&
                                    !pairedConfidenceOutlines.has(outline) &&
                                    !interactingPolygons.some(polygon => polygonContainsPolygon(polygon, outline.polygon))).map(outline =>
                                    <path key={outline.key} data-source-edge-id={outline.field.id} data-low-confidence="true"
                                        d={`M ${outline.polygon.map(point => `${point.x},${point.y}`).join(" L ")} Z`}
                                        fill="none" stroke={FIELD_REVIEW_COLORS.lowStroke} strokeWidth={1.5} strokeLinejoin="round"
                                        vectorEffect="non-scaling-stroke" />)}
                                {monetaryConfidenceFrames.filter(frame => !interactingMoney.includes(frame.pair)).map(frame =>
                                    <path key={`money:${frame.pair.amount.key}:${frame.pair.currency.key}`}
                                        data-source-edge-id={frame.pair.amount.field.id}
                                        data-related-source-id={frame.pair.currency.field.id}
                                        data-low-confidence="true" data-monetary-confidence="true"
                                        d={`M ${frame.polygon.map(point => `${point.x},${point.y}`).join(" L ")} Z`}
                                        fill="none" stroke={FIELD_REVIEW_COLORS.lowStroke} strokeWidth={1.5} strokeLinejoin="round"
                                        vectorEffect="non-scaling-stroke" />)}
                            </g>}
                    </svg>}
                    {/* Avoid double-painted antialiasing inside the existing fixed selection. */}
                    {layersReady && !previewInSelection && selectedPolygons.previewFrames.length > 0 && <svg className="cu-overlay cu-source-interaction" data-testid="preview-overlay"
                        aria-hidden="true" focusable="false" width={layerFrame?.size.width} height={layerFrame?.size.height}>
                        {selectedPolygons.previewFrames.map(item => <polygon key={item.regionIndices.join(",")} data-source-id={props.active?.id}
                            data-region-index={item.regionIndices.length === 1 ? item.regionIndices[0] : undefined}
                            data-region-indices={item.regionIndices.join(" ")}
                            data-selection-frame={item.regionIndices.length > 1 ? "merged" : "region"}
                            points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")} fill="none"
                            stroke="var(--cu-source-hover-stroke, var(--cu-hover-stroke))"
                            strokeWidth={props.active?.origin === "label" ? 1 : valuePreview || objectPreview ? 1.8 : 1.5}
                            vectorEffect={props.active?.origin === "label" ? "non-scaling-stroke" : undefined}
                            strokeLinejoin={props.active?.origin === "label" ? "round" : undefined}
                            strokeDasharray={valuePreview || objectPreview ? undefined : "3 2"} />)}
                    </svg>}
                    {layersReady && selectedPolygons.pinned.length > 0 && <svg className="cu-overlay cu-source-interaction" data-testid="source-overlay"
                        aria-hidden="true" focusable="false" width={layerFrame?.size.width} height={layerFrame?.size.height}>
                        {selectedPolygons.frames.map(item => <polygon key={item.regionIndices.join(",")} data-source-id={props.pinned?.id}
                            data-region-index={item.regionIndices.length === 1 ? item.regionIndices[0] : undefined}
                            data-region-indices={item.regionIndices.join(" ")}
                            data-selection-frame={item.regionIndices.length > 1 ? "merged" : "region"}
                            points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")} fill="none"
                            visibility={coveredPinnedFrames.includes(item) ? "hidden" : undefined}
                            stroke="var(--cu-source-selected-stroke, var(--cu-selected-stroke))" strokeWidth={props.pinned?.origin === "label" ? 1 : 1.8}
                            vectorEffect={props.pinned?.origin === "label" ? "non-scaling-stroke" : undefined}
                            strokeLinejoin={props.pinned?.origin === "label" ? "round" : undefined} />)}
                    </svg>}
                    {layersReady && selectedPolygons.json.length > 0 && <svg className="cu-overlay cu-source-interaction cu-json-source-overlay"
                        data-testid="json-source-overlay" data-json-source-path={props.jsonSource?.path}
                        aria-hidden="true" focusable="false" width={layerFrame?.size.width} height={layerFrame?.size.height}>
                        {selectedPolygons.json.map(item => <polygon key={item.regionIndex} data-region-index={item.regionIndex}
                            points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")}
                            fill={jsonSourceLocated ? "var(--cu-source-selected-fill, var(--cu-selected-bg))" :
                                "var(--cu-source-hover-fill, var(--cu-hover-bg))"}
                            strokeWidth={jsonSourceLocated ? 2 : 1.5} strokeDasharray={jsonSourceLocated ? undefined : "3 2"}
                            stroke={jsonSourceLocated ? "var(--cu-source-selected-stroke, var(--cu-selected-stroke))" :
                                "var(--cu-source-hover-stroke, var(--cu-hover-stroke))"} />)}
                        {selectedPolygons.jsonGroups.map(item => <polygon key={`group:${item.entryIndex}`} data-json-span-group={item.entryIndex}
                            points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")} fill="none"
                            stroke="var(--cu-source-selected-stroke, var(--cu-selected-stroke))" strokeWidth={1.5} strokeDasharray="2 3" />)}
                    </svg>}
                    {layersReady && (markdownHoverPolygons.length > 0 || selectedPolygons.markdown.length > 0 || selectedPolygons.markdownSelection.length > 0 ||
                        selectedPolygons.markdownMatches.length > 0) &&
                        <svg className="cu-overlay cu-source-interaction cu-markdown-source-overlay" data-testid="markdown-source-overlay"
                            aria-hidden="true" focusable="false" width={layerFrame?.size.width} height={layerFrame?.size.height}>
                            {markdownHoverPolygons.map((polygon, index) => <polygon key={`source-hover:${index}`} data-markdown-source="source-hover"
                                points={polygon.map(point => `${point.x},${point.y}`).join(" ")}
                                fill="var(--cu-source-hover-fill, var(--cu-hover-bg))" fillOpacity={0.8}
                                stroke="var(--cu-source-hover-stroke, var(--cu-hover-stroke))" strokeWidth={1} />)}
                            {selectedPolygons.markdown.map(item => <polygon key={`preview:${item.regionIndex}`} data-markdown-source="preview"
                                points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")}
                                fill="var(--cu-source-hover-fill, var(--cu-hover-bg))"
                                stroke="var(--cu-source-hover-stroke, var(--cu-hover-stroke))" strokeWidth={1} strokeDasharray="3 2" />)}
                            {selectedPolygons.markdownSelection.map(item => <polygon key={`pinned:${item.regionIndex}`} data-markdown-source="pinned"
                                points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")}
                                fill="var(--cu-source-selected-fill, var(--cu-selected-bg))"
                                stroke="var(--cu-source-selected-stroke, var(--cu-selected-stroke))" strokeWidth={1.5} />)}
                            {!searchCoveredByPin && selectedPolygons.markdownMatches.map(item => <polygon key={`search:${item.regionIndex}`} data-markdown-source="search"
                                points={item.polygon.map(point => `${point.x},${point.y}`).join(" ")}
                                fill="var(--cu-source-search-fill, var(--cu-search-active-bg))"
                                stroke="var(--cu-source-search-stroke, var(--cu-search-active-stroke))" strokeWidth={1.5} />)}
                        </svg>}
                </div>
            </div>
            {layersReady && showCard && props.active && cardPolygon && <SourcePopover id={props.previewId} field={props.active}
                labelMode={props.active.origin === "label"}
                comparison={props.comparison}
                fieldReview={fieldReview}
                unlabeledPdfFields={props.unlabeledPdfFields}
                summaryFieldIds={props.summaryFieldIds}
                settings={props.settings} points={cardPolygon} pan={pan ?? layout.paper} viewport={container} paper={renderedPage}
                onMeasure={measureCard} />}
            {(!hasPreview || error) && <div className={`cu-source-state cu-state${error ? " cu-error" : ""}`} role={error ? "alert" : "status"}>
                <h2>{error ? "Source could not be displayed" : "Loading source..."}</h2>
                <p>{error ?? (props.onPreviewSettled ? "The analyzer choice appears after the preview loads." :
                    "Valid field data stays available.")}</p>
            </div>}
        </div>
    );
    return <section className="cu-source-pane" aria-label="Source document"
        ref={attachEntry} tabIndex={props.entryRef ? -1 : undefined} aria-keyshortcuts={props.entryShortcuts}
        aria-busy={loading} style={sourceStyle}
        onBlur={event => { if (event.target === event.currentTarget) enterOnReady.current = false; }}
        onKeyDown={event => {
            if (event.target !== event.currentTarget) return;
            if (isUnmodifiedKey(event, "Escape")) enterOnReady.current = false;
            if (!isUnmodifiedKey(event, "ArrowDown")) return;
            event.preventDefault();
            enterOnReady.current = !focusNavigationTarget(container.current) && loading;
        }}>
        <span id={`${sourceId}-pan-help`} className="cu-visually-hidden">Ctrl or Command with scroll zooms at the pointer. Ordinary scroll moves the viewport. Drag or use arrow keys to pan. Tab enters source tables and regions; Up and Down move between them, the viewport and the first toolbar button. Press Escape to return to the source entry when there is no selection or preview to dismiss.</span>
        <div className="cu-source-viewport">
            {viewport}
            {hasPreview && displayedPageNumber === props.pageNumber && continuationPage !== undefined &&
                (markdownPinned || (jsonSourceLocated && !jsonHoverActive)) &&
                <button type="button" className="cu-span-continuation" data-testid="source-span-continuation"
                onClick={() => {
                    container.current?.focus({ preventScroll: true });
                    if (markdownPinned) props.onMarkdownContinue(markdownPinned, continuationPage);
                    else if (props.jsonSourceToReveal) props.onSpanContinue(props.jsonSourceToReveal, continuationPage);
                }}>
                <ViewerIcon name="down" /><span>Continues on page {continuationPage}</span>
            </button>}
        </div>
        <SourceToolbar source={props.source} summaryId={`${sourceId}-summary`} toolbarRef={toolbar} showLegend={props.hasFieldsTab}
            showSettings={!props.onPreviewSettled}
            labelMode={Boolean(props.referenceMode)} fieldReview={fieldReview}
            compactLegend={props.unlabeledPdfFields}
            comparisonAvailable={Boolean(props.comparison?.comparable)}
            settings={props.settings} onSettings={props.onSettings} onControlFocus={captureControlFocus} theme={props.theme}
            onFocusResults={props.onFocusResults}
            onFocusAbove={button => (button === firstToolbarButton() && focusNavigationTarget(sourceControls().at(-1))) ||
                focusNavigationTarget(entry.current)}>
            <SourceDocumentControls source={props.source} pageNumber={pageNumber} zoom={zoom}
                minZoom={minZoom} maxZoom={maxZoom} ready={ready} fit={fit} controlsRef={documentControls}
                onPage={props.onPage} onZoom={value => applyZoom(value)}
                onFit={fitDocument} onRotate={rotateDocument} onControlFocus={captureControlFocus} />
        </SourceToolbar>
        {unavailable && <div className="cu-inline-error" role="alert">Source region: {unavailableSourcePageMessage(region.pageNumber)}</div>}
        {background.error && <div className="cu-inline-error" role="alert">Source outlines: {background.error}</div>}
        {selectedPolygons.error && <div className="cu-inline-error" role="alert">Source selection: {selectedPolygons.error}</div>}
        {navigationError && <div className="cu-inline-error" role="alert">Source navigation: {navigationError}</div>}
    </section>;
}
