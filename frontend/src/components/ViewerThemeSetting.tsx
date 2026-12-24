import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { usePanelDismiss } from "../interaction/usePanelDismiss";
import { isViewerThemeMode } from "../interaction/viewerTheme";
import type { ViewerThemeMode, ViewerThemePreference } from "../interaction/viewerTheme";
import { ViewerIcon } from "./ViewerIcon";

const themeLabels: Record<ViewerThemeMode, string> = { system: "Follow system", light: "Light", dark: "Dark" };
const themeModes = Object.keys(themeLabels).filter(isViewerThemeMode);

export function ViewerThemeSetting({ preference, onOpen }: { preference: ViewerThemePreference; onOpen?: () => void }) {
    const id = useId();
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
    const close = useCallback((restoreFocus: boolean) => {
        if (restoreFocus) anchor?.focus({ preventScroll: true });
        setAnchor(null);
    }, [anchor]);
    return <div className="cu-theme-setting" onBlur={event => {
        if (anchor && !event.currentTarget.contains(event.relatedTarget)) close(false);
    }}>
        <button type="button" className="cu-icon-button cu-theme-trigger" aria-label="Theme"
            title={`Theme: ${themeLabels[preference.mode]}`} aria-haspopup="dialog"
            aria-expanded={anchor !== null} aria-controls={anchor ? id : undefined}
            onClick={event => {
                if (anchor) { close(false); return; }
                onOpen?.();
                setAnchor(event.currentTarget);
            }} onKeyDown={event => {
                if (anchor && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
            }}><ViewerIcon name="theme" /></button>
        {anchor ? <ThemePanel id={id} preference={preference} anchor={anchor} onClose={close} /> :
            preference.error && <p className="cu-inline-error" role="alert">{preference.error}</p>}
    </div>;
}

function ThemePanel({ id, preference, anchor, onClose }: {
    id: string; preference: ViewerThemePreference; anchor: HTMLButtonElement; onClose: (restoreFocus: boolean) => void;
}) {
    const panel = useRef<HTMLElement>(null);
    const onKeyDown = usePanelDismiss(panel, anchor, onClose);
    useLayoutEffect(() => {
        panel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }, []);
    return <section id={id} className="cu-theme-panel" ref={panel} role="dialog" aria-labelledby={`${id}-title`} onKeyDown={onKeyDown}>
        <h2 id={`${id}-title`}>Theme</h2>
        {themeModes.map(mode => <button key={mode} type="button"
            aria-keyshortcuts="ArrowUp ArrowDown"
            aria-pressed={preference.mode === mode} aria-disabled={!preference.onChange || undefined}
            onClick={() => preference.onChange?.(mode)}>
            {themeLabels[mode]}{preference.mode === mode && <ViewerIcon name="check" />}
        </button>)}
        {preference.error && <p className="cu-inline-error" role="alert">{preference.error}</p>}
    </section>;
}
