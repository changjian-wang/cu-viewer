import { useId, useLayoutEffect, useRef, useState } from "react";
import { formatThreshold, parseThreshold } from "../interaction/reviewFields";
import type { ReviewSettings } from "../interaction/reviewFields";
import { usePanelDismiss } from "../interaction/usePanelDismiss";
import { ViewerIcon } from "./ViewerIcon";

export function HighlightSettings({ anchor, settings, onChange, onClose, fieldReview = false }: {
    fieldReview?: boolean;
    anchor: HTMLElement; settings: ReviewSettings; onChange: (settings: ReviewSettings) => void; onClose: (restore: boolean) => void;
}) {
    const id = useId();
    const panel = useRef<HTMLElement>(null);
    const [threshold, setThreshold] = useState(() => formatThreshold(settings.threshold));
    const [error, setError] = useState<string | null>(null);
    const onKeyDown = usePanelDismiss(panel, anchor, onClose);
    useLayoutEffect(() => {
        panel.current?.querySelector("input")?.focus({ preventScroll: true });
    }, []);
    return <section className="cu-highlighting-settings" ref={panel} role="dialog" aria-label="Source settings"
        onKeyDown={onKeyDown} onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor) onClose(false);
        }}>
        <header><h2>Settings</h2><button type="button" className="cu-icon-button"
            aria-label="Close source settings" onClick={() => onClose(true)}><ViewerIcon name="close" /></button></header>
        <label className="cu-threshold-label" htmlFor={`${id}-threshold`}>Confidence threshold</label>
        <div className="cu-threshold-control">
            <input id={`${id}-threshold`} type="number" min="0" max="1" step="0.01" inputMode="decimal"
                value={threshold} aria-invalid={Boolean(error)}
                aria-describedby={`${id}-range ${id}-hint${error ? ` ${id}-error` : ""}`}
                onChange={event => {
                    setThreshold(event.target.value);
                    try { onChange({ ...settings, threshold: parseThreshold(event.target.value) }); setError(null); }
                    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
                }} />
            <span id={`${id}-range`}>0 to 1</span>
        </div>
        {error && <p id={`${id}-error`} className="cu-input-error" role="alert">{error}</p>}
        <p id={`${id}-hint`} className="cu-setting-hint">Values below <strong>{formatThreshold(settings.threshold)}</strong>
            {fieldReview ? " receive a low-confidence outline." : " receive low-confidence highlight."}</p>
    </section>;
}
