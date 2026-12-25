import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { LoadedSource } from "../source/source";
import type { ReviewSettings } from "../interaction/reviewFields";
import type { ViewerThemePreference } from "../interaction/viewerTheme";
import { arrowDirection, canDetectSelectOpen, focusAdjacentNavigationTarget, isUnmodifiedKey } from "../interaction/keyboardNavigation";
import { HighlightSettings } from "./HighlightSettings";
import { HighlightLegend } from "./HighlightLegend";
import { getFileIconName, ViewerIcon } from "./ViewerIcon";
import { ViewerThemeSetting } from "./ViewerThemeSetting";

export function SourceToolbar({ source, toolbarRef, settings, summaryId, onSettings, onControlFocus, children, showLegend,
    showSettings = true, labelMode = false, fieldReview = false, comparisonAvailable = false, compactLegend = false, theme,
    onFocusAbove, onFocusResults }: {
    labelMode?: boolean;
    fieldReview?: boolean;
    comparisonAvailable?: boolean;
    compactLegend?: boolean;
    theme?: ViewerThemePreference | undefined;
    source: LoadedSource | null;
    showLegend: boolean;
    showSettings?: boolean;
    toolbarRef: RefObject<HTMLElement | null>; settings: ReviewSettings; onSettings: (settings: ReviewSettings) => void;
    summaryId: string;
    onControlFocus: (target?: HTMLElement) => void;
    onFocusAbove?: (button: HTMLButtonElement) => boolean;
    onFocusResults?: (() => boolean) | undefined;
    children?: ReactNode;
}) {
    const id = useId();
    const [overlay, setOverlay] = useState<"settings" | "legend" | null>(null);
    useEffect(() => { setOverlay(null); }, [labelMode]);
    useEffect(() => {
        if (!showLegend) setOverlay(current => current === "legend" ? null : current);
    }, [showLegend]);
    const settingsButton = useRef<HTMLButtonElement>(null), legendButton = useRef<HTMLButtonElement>(null);
    const close = (restore: boolean): void => {
        if (restore) (overlay === "legend" ? legendButton : settingsButton).current?.focus({ preventScroll: true });
        setOverlay(null);
    };
    const image = source?.kind === "image" ? source.pages[0] : undefined;
    const summary = source ? `${source.name} · ${image ? `${image.width} × ${image.height} px` : `PDF · ${source.pages.length} pages`}` : "Source document";
    const fileIcon = getFileIconName(source?.name);
    return <>
        <footer className="cu-source-toolbar cu-source-toolbar-bottom" role="group" aria-label="Source document toolbar"
            ref={toolbarRef} onClickCapture={() => onControlFocus()}
            onKeyDown={event => {
                if (overlay && isUnmodifiedKey(event, "Escape")) { event.preventDefault(); event.stopPropagation(); close(true); return; }
                const { target, currentTarget } = event;
                if (!(target instanceof HTMLElement) || !currentTarget.contains(target) || target.closest('[role="dialog"]')) return;
                const button = target instanceof HTMLButtonElement;
                const direction = arrowDirection(event, "horizontal");
                const closedZoom = direction && target instanceof HTMLSelectElement && target.matches(".cu-zoom-select") &&
                    canDetectSelectOpen() && !target.matches(":open");
                if (button && isUnmodifiedKey(event, "ArrowUp") && onFocusAbove?.(target)) {
                    event.preventDefault();
                    return;
                }
                if (!direction || (!button && !closedZoom)) return;
                const controls = [...currentTarget.querySelectorAll<HTMLElement>("button, input, select")]
                    .filter(control => !control.closest('[role="dialog"]'));
                if (focusAdjacentNavigationTarget(controls, target, direction) ||
                    (direction > 0 && button && !overlay && onFocusResults?.())) event.preventDefault();
            }}>
            <div className="cu-source-identity">
                {theme && <ViewerThemeSetting preference={theme} onOpen={() => setOverlay(null)} />}
                <div className="cu-source-file-info">
                    <div className="cu-file-name"><span className="cu-file-icon" aria-hidden="true" data-file-icon={fileIcon}><ViewerIcon name={fileIcon} /></span>
                        <strong title={summary}>{source?.name ?? "Source document"}</strong></div>
                </div>
            </div>
            <span className="cu-visually-hidden" id={summaryId} aria-label="Source information">{summary}</span>
            {children}
            <div className="cu-source-utilities">
                {showLegend && <HighlightLegend id={`${id}-legend`} buttonRef={legendButton}
                    settings={settings} onChange={onSettings} open={overlay === "legend"}
                    labelMode={labelMode}
                    fieldReview={fieldReview} comparisonAvailable={comparisonAvailable} compactLegend={compactLegend}
                    onToggle={() => setOverlay(overlay === "legend" ? null : "legend")} onClose={close} />}
                {showSettings && !labelMode && <button type="button" className="cu-icon-button" ref={settingsButton} aria-label="Source settings"
                    aria-haspopup="dialog" title="Source settings" aria-expanded={overlay === "settings"}
                    onClick={() => setOverlay(overlay === "settings" ? null : "settings")}><ViewerIcon name="settings" /></button>}
            </div>
            {showSettings && overlay === "settings" && settingsButton.current && !labelMode && <HighlightSettings anchor={settingsButton.current}
                settings={settings} onChange={onSettings} onClose={close} fieldReview={fieldReview} />}
        </footer>
    </>;
}
