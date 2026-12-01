import { useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { displayValue, fieldLabel, formatConfidence, missingValueText } from "../interaction/interaction";
import { appearance, collapsedValue, comparedExtractedAppearance, confidenceDescription, defaultReviewSettings, FIELD_REVIEW_COLORS,
    isLowConfidence, isTableValue, labelSummary, standaloneFieldAppearance } from "../interaction/reviewFields";
import { comparisonStatusText } from "../model/fieldComparison";
import type { FieldComparison } from "../model/fieldComparison";
import type { ReviewSettings } from "../interaction/reviewFields";
import { popoverPosition } from "../source/sourceOverlays";
import type { SourcePopoverPosition } from "../source/sourceOverlays";
import type { CuField, CuPoint } from "../model/types";
import type { PageSize } from "../source/geometry";
import { ViewerIcon } from "./ViewerIcon";

interface SourcePopoverProps {
    fieldReview?: boolean;
    unlabeledPdfFields?: boolean;
    comparison?: FieldComparison | undefined;
    labelMode?: boolean;
    id: string;
    field: CuField;
    summaryFieldIds?: ReadonlySet<string> | undefined;
    settings?: ReviewSettings;
    onMeasure?: (size: PageSize) => void;
    points: readonly CuPoint[];
    pan: CuPoint;
    viewport: RefObject<HTMLDivElement | null>;
    paper: RefObject<HTMLDivElement | null>;
}

export function SourcePopover(props: SourcePopoverProps) {
    const element = useRef<HTMLElement>(null);
    const measurement = useRef<(PageSize & { onMeasure: SourcePopoverProps["onMeasure"] }) | null>(null);
    const [position, setPosition] = useState<SourcePopoverPosition | null>(null);
    const [error, setError] = useState<string | null>(null);
    useLayoutEffect(() => {
        const popup = element.current;
        const viewport = props.viewport.current;
        const paper = props.paper.current;
        if (!popup || !viewport || !paper) return;
        const update = (): void => {
            try {
                const frame = paper.getBoundingClientRect();
                const bounds = viewport.getBoundingClientRect();
                const left = Math.min(...props.points.map(point => point.x));
                const top = Math.min(...props.points.map(point => point.y));
                const right = Math.max(...props.points.map(point => point.x));
                const bottom = Math.max(...props.points.map(point => point.y));
                const anchor = { x: frame.x + left - bounds.x - viewport.clientLeft,
                    y: frame.y + top - bounds.y - viewport.clientTop, width: right - left, height: bottom - top };
                const size = { width: popup.offsetWidth, height: popup.offsetHeight };
                const previous = measurement.current;
                if (props.onMeasure && (!previous || previous.onMeasure !== props.onMeasure ||
                    previous.width !== size.width || previous.height !== size.height)) {
                    props.onMeasure(size);
                    measurement.current = { ...size, onMeasure: props.onMeasure };
                }
                const next = popoverPosition(anchor, { width: viewport.clientWidth, height: viewport.clientHeight },
                    size);
                popup.style.setProperty("--cu-arrow-left", `${Math.max(8, Math.min(size.width - 16, anchor.x - (next?.x ?? anchor.x) + 18))}px`);
                setPosition(next ? { ...next, x: next.x + viewport.scrollLeft, y: next.y + viewport.scrollTop } : null);
                setError(null);
            } catch (failure) {
                setPosition(null);
                setError(failure instanceof Error ? failure.message : String(failure));
            }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(viewport);
        observer.observe(paper);
        observer.observe(popup);
        viewport.addEventListener("scroll", update, { passive: true });
        return () => {
            observer.disconnect();
            viewport.removeEventListener("scroll", update);
        };
    }, [props.viewport, props.paper, props.points, props.pan, props.onMeasure]);
    const paragraph = props.field.detailView === "paragraphs";
    const object = props.field.type === "object";
    const settings = props.settings ?? defaultReviewSettings;
    const style = appearance(props.field, isTableValue(props.field), settings);
    const pair = props.comparison?.comparable ? props.comparison.byFieldId.get(props.field.id) : undefined;
    const scored = pair ? pair.extracted : props.field;
    const scoreLow = scored ? isLowConfidence(scored, settings.threshold) : false;
    const confidenceStyle = {
        background: scoreLow ? FIELD_REVIEW_COLORS.confidenceBadgeBackground : FIELD_REVIEW_COLORS.default,
        color: scoreLow ? FIELD_REVIEW_COLORS.confidenceBadgeText : "#526276",
    };
    const standaloneReview = props.fieldReview && !props.labelMode && !pair;
    const comparedBackground = pair?.extracted?.hasValue ? comparedExtractedAppearance(pair, settings).background : undefined;
    const standaloneBackground = standaloneReview && !props.unlabeledPdfFields && props.field.hasValue ?
        standaloneFieldAppearance(props.field, settings).background : undefined;
    const valueText = (side: "label" | "extracted"): string => {
        const field = pair?.[side];
        if (!field?.hasValue) return missingValueText(side);
        return field.type === "object" ? collapsedValue(field) : displayValue(field);
    };
    return <>
        <aside id={props.id} ref={element} role="tooltip" aria-label={props.labelMode ? "Label preview" : paragraph ? "Paragraph preview" : "Field preview"}
            className={`cu-source-popover${pair ? " cu-source-comparison-popover" : ""}`}
            data-side={position?.side}
            style={{ left: position?.x ?? 0, top: position?.y ?? 0, visibility: position ? "visible" : "hidden" }}>
            {!paragraph && <span className="cu-popover-heading">
                {fieldLabel(props.field)}
            </span>}
            <dl id={`${props.id}-content`} className={`cu-flyover-body${pair ? " cu-flyover-comparison" : ""}`}
                aria-label={pair ? comparisonStatusText(pair.status) : undefined}>
                {pair && <><div data-comparison-side="label"><dt>Label Value</dt>
                        <dd><span className="cu-flyover-comparison-value">{valueText("label")}</span></dd></div>
                    <div data-comparison-side="extracted"><dt>Extracted Value</dt><dd>
                        <span className="cu-flyover-comparison-value" style={{ background: comparedBackground }}>{valueText("extracted")}</span>
                        {pair.extracted?.confidence !== undefined && <span className={`cu-flyover-confidence${scoreLow ? " is-low" : ""}`}
                            style={confidenceStyle}
                            aria-label={confidenceDescription(pair.extracted, settings.threshold)}
                            title={confidenceDescription(pair.extracted, settings.threshold)}>
                            <ViewerIcon name="gauge" />{formatConfidence(pair.extracted.confidence, settings.threshold)}
                        </span>}
                    </dd></div>
                </>}
                {!pair && <div className="cu-flyover-value"><dt className="cu-visually-hidden">{paragraph ? "Content" : "Value"}</dt>
                    <dd style={standaloneBackground ? { background: standaloneBackground, borderRadius: 3 } : undefined}>
                        {props.labelMode ? labelSummary(props.field) : object ? collapsedValue(props.field, props.summaryFieldIds) : displayValue(props.field)}</dd></div>
                }
                {!pair && !props.labelMode && !paragraph && !object && <div className={`cu-flyover-confidence${standaloneReview && scoreLow ? " is-low" : ""}`} title={confidenceDescription(props.field, settings.threshold)}
                    style={standaloneReview ? confidenceStyle :
                        { color: style.color, background: style.background }}>
                    <dt className="cu-visually-hidden">Confidence</dt><dd>{props.field.confidence !== undefined ?
                        <><ViewerIcon name="gauge" />{formatConfidence(props.field.confidence, settings.threshold)}</> : "N/A"}</dd>
                </div>}
            </dl>
        </aside>
        {error && <div className="cu-inline-error" role="alert">Source preview: {error}</div>}
    </>;
}
