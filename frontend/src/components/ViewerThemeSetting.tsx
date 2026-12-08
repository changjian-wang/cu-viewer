import { isViewerThemeMode } from "../interaction/viewerTheme";
import type { ViewerThemePreference } from "../interaction/viewerTheme";

export function ViewerThemeSetting({ preference }: { preference: ViewerThemePreference }) {
    return <div className="cu-theme-setting">
        <label>
            <span>Theme</span>
            <select value={preference.mode} disabled={!preference.onChange} onChange={event => {
                const value = event.target.value;
                if (!isViewerThemeMode(value)) throw new Error("Unknown Viewer theme.");
                preference.onChange?.(value);
            }}>
                <option value="system">Follow system</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
            </select>
        </label>
        {preference.error && <p className="cu-inline-error" role="alert">{preference.error}</p>}
    </div>;
}
