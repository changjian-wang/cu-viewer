import { createContext, useState, useSyncExternalStore } from "react";

export type ViewerThemeMode = "system" | "light" | "dark";
export type ViewerColorScheme = Exclude<ViewerThemeMode, "system">;

export interface ViewerThemePreference {
    mode: ViewerThemeMode;
    onChange?: (mode: ViewerThemeMode) => void;
    error?: string;
}

export const ViewerColorSchemeContext = createContext<ViewerColorScheme>("light");

const themeKey = "cu-viewer:theme";
const systemQuery = "(prefers-color-scheme: dark)";

export function isViewerThemeMode(value: unknown): value is ViewerThemeMode {
    return value === "system" || value === "light" || value === "dark";
}

function subscribeSystemTheme(change: () => void): () => void {
    const query = window.matchMedia?.(systemQuery);
    query?.addEventListener("change", change);
    return () => query?.removeEventListener("change", change);
}

const systemPrefersDark = () => window.matchMedia?.(systemQuery).matches ?? false;
const serverPrefersDark = () => false;

export function useViewerTheme(controlled?: ViewerThemePreference) {
    const systemDark = useSyncExternalStore(subscribeSystemTheme, systemPrefersDark, serverPrefersDark);
    const [stored, setStored] = useState<Omit<ViewerThemePreference, "onChange">>(() => {
        if (controlled || typeof window === "undefined") return { mode: "system" };
        try {
            const value = window.localStorage.getItem(themeKey);
            if (value === null) return { mode: "system" };
            if (!isViewerThemeMode(value)) throw new Error("Expected system, light, or dark.");
            return { mode: value };
        } catch (error) {
            return { mode: "system", error: `Viewer theme could not be read: ${String(error)}` };
        }
    });
    const preference: ViewerThemePreference = controlled ?? {
        ...stored,
        onChange: mode => {
            try {
                if (mode === "system") window.localStorage.removeItem(themeKey);
                else window.localStorage.setItem(themeKey, mode);
                setStored({ mode });
            } catch (error) {
                setStored(current => ({ ...current, error: `Viewer theme could not be saved: ${String(error)}` }));
            }
        },
    };
    const scheme: ViewerColorScheme = preference.mode === "system" ? (systemDark ? "dark" : "light") : preference.mode;
    return { preference, scheme };
}
