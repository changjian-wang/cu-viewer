import { useState } from "react";

const lineBreaksKey = "cu-viewer:markdown:show-line-breaks";

export interface MarkdownLineBreaks {
    enabled: boolean;
    onChange?: (enabled: boolean) => void;
    error?: string | null;
}

export function useMarkdownLineBreaks(controlled?: MarkdownLineBreaks): MarkdownLineBreaks {
    const [stored, setStored] = useState<{ enabled: boolean; error: string | null }>(() => {
        if (controlled || typeof window === "undefined") return { enabled: false, error: null };
        try {
            const value = window.localStorage.getItem(lineBreaksKey);
            if (value !== null && value !== "true" && value !== "false") throw new Error("Expected a boolean setting.");
            return { enabled: value === "true", error: null };
        } catch (error) {
            return { enabled: false, error: `Markdown preferences could not be read: ${String(error)}` };
        }
    });
    return controlled ?? {
        ...stored,
        onChange: enabled => {
            try {
                window.localStorage.setItem(lineBreaksKey, String(enabled));
                setStored({ enabled, error: null });
            } catch (error) {
                setStored(current => ({ ...current, error: `Markdown preferences were not saved: ${String(error)}` }));
            }
        },
    };
}
