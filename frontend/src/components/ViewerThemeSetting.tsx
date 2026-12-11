import { isViewerThemeMode } from "../interaction/viewerTheme";
import type { ViewerThemePreference } from "../interaction/viewerTheme";
import { ViewerIcon } from "./ViewerIcon";

const themeOptions = [["system", "Follow system"], ["light", "Light"], ["dark", "Dark"]] as const;

export function ViewerThemeSetting({ preference, choices = false }: { preference: ViewerThemePreference; choices?: boolean }) {
    return <div className="cu-theme-setting">
        {choices ? themeOptions.map(([mode, label]) => <button key={mode} type="button"
            aria-pressed={preference.mode === mode} aria-disabled={!preference.onChange || undefined}
            onClick={() => preference.onChange?.(mode)}>
            {label}{preference.mode === mode && <ViewerIcon name="check" />}
        </button>) : <label>
            <span>Theme</span>
            <select value={preference.mode} disabled={!preference.onChange} onChange={event => {
                const value = event.target.value;
                if (!isViewerThemeMode(value)) throw new Error("Unknown Viewer theme.");
                preference.onChange?.(value);
            }}>
                {themeOptions.map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
            </select>
        </label>}
        {preference.error && <p className="cu-inline-error" role="alert">{preference.error}</p>}
    </div>;
}
