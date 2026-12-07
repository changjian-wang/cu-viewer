import { useEffect, useRef, useState } from "react";
import { ResultViewer } from "../src/ContentUnderstandingResultViewer";
import type { ViewerFieldOrder } from "../src";
import { validateFieldOrder } from "../src/interaction/reviewFields";

interface ViewerSession {
    source: string | null;
    contentSources: ReadonlyMap<string, string> | undefined;
    result: unknown;
    labels: unknown;
    fieldOrder: ViewerFieldOrder | undefined;
    fieldOrderUrl: string | undefined;
    lineBreaks: { enabled: boolean; url?: string } | undefined;
    warnings: readonly string[];
}

function sessionURL(value: string): URL {
    const url = new URL(value, window.location.href);
    const base = new URL(".", window.location.href);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) ||
        url.username || url.password || url.search || url.hash) {
        throw new Error("The resource does not belong to this local viewer session.");
    }
    return url;
}

function archiveSourceURLs(value: unknown): ReadonlyMap<string, string> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("The CLI returned an invalid ZIP member source map.");
    }
    const root = new URL("./archive-source/", window.location.href).pathname;
    const urls = new Map<string, string>();
    for (const path of Object.keys(value)) {
        const member: unknown = Reflect.get(value, path);
        if (!path || typeof member !== "string") throw new Error("The CLI returned an invalid ZIP member source.");
        const url = sessionURL(member);
        if (!url.pathname.startsWith(root) || url.pathname === root) {
            throw new Error("The ZIP member does not belong to this local viewer session.");
        }
        urls.set(path, url.href);
    }
    return urls;
}

export function App() {
    const [session, setSession] = useState<ViewerSession>();
    const [error, setError] = useState<string>();
    const [orderError, setOrderError] = useState<string>();
    const [orderStatus, setOrderStatus] = useState("");
    const [lineBreaksError, setLineBreaksError] = useState<string>();
    const savingLineBreaks = useRef(false);
    const lifetime = useRef<AbortController | null>(null);
    const confirmedOrder = useRef<ViewerFieldOrder>({});
    const queuedSave = useRef(Promise.resolve());
    const saveSequence = useRef(0);
    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        void (async () => {
            const response = await fetch(new URL("./session.json", window.location.href), {
                signal: controller.signal, credentials: "same-origin", cache: "no-store",
            });
            if (!response.ok) throw new Error(`Viewer session could not be loaded (${response.status}).`);
            const data: unknown = await response.json();
            if (!data || typeof data !== "object" || !("source" in data) ||
                (data.source !== null && typeof data.source !== "string") ||
                !("name" in data) || typeof data.name !== "string" || (!("result" in data) && !("labels" in data))) {
                throw new Error("The CLI returned an invalid viewer session.");
            }
            if (data.source === null &&
                (!("result" in data) || data.result === null || typeof data.result !== "object" || "labels" in data)) {
                throw new Error("A viewer session without a source preview requires analysis results and cannot include labels.");
            }
            if (!("result" in data) && "fieldOrderUrl" in data) {
                throw new Error("A label-only viewer session cannot specify an analyzer field-order URL.");
            }
            const source = data.source === null ? null : sessionURL(data.source).href;
            let contentSources: ReadonlyMap<string, string> | undefined;
            if ("contentSources" in data) {
                if (source !== null) throw new Error("The CLI cannot provide ZIP members with a standalone source preview.");
                contentSources = archiveSourceURLs(data.contentSources);
            }
            const result = "result" in data ? data.result : undefined;
            const labels = "labels" in data ? data.labels : undefined;
            const warnings: string[] = [];
            if ("warnings" in data) {
                if (!Array.isArray(data.warnings) || data.warnings.some((warning: unknown) => typeof warning !== "string")) {
                    throw new Error("The CLI returned invalid viewer session warnings.");
                }
                for (const warning of data.warnings) if (typeof warning === "string") warnings.push(warning);
            }
            let fieldOrder: ViewerFieldOrder | undefined;
            let fieldOrderUrl: string | undefined;
            if ("fieldOrderUrl" in data) {
                fieldOrder = {};
                try {
                    if (typeof data.fieldOrderUrl !== "string" || !data.fieldOrderUrl) {
                        throw new Error("The CLI returned an invalid field-order URL.");
                    }
                    const url = sessionURL(data.fieldOrderUrl);
                    const response = await fetch(url, {
                        signal: controller.signal, credentials: "same-origin", cache: "no-store",
                    });
                    if (!response.ok) throw new Error(`azd settings could not be read (${response.status}).`);
                    fieldOrder = validateFieldOrder(await response.json());
                    fieldOrderUrl = url.href;
                } catch (failure) {
                    if (controller.signal.aborted) return;
                    setOrderError(`Field reordering is disabled: ${failure instanceof Error ? failure.message : String(failure)} Reload to retry.`);
                }
            }
            let lineBreaks: ViewerSession["lineBreaks"];
            if ("showLineBreaksUrl" in data) {
                lineBreaks = { enabled: false };
                try {
                    if (typeof data.showLineBreaksUrl !== "string" || !data.showLineBreaksUrl) {
                        throw new Error("The CLI returned an invalid Markdown preference URL.");
                    }
                    const url = sessionURL(data.showLineBreaksUrl);
                    const response = await fetch(url, {
                        signal: controller.signal, credentials: "same-origin", cache: "no-store",
                    });
                    if (!response.ok) throw new Error(`azd settings could not be read (${response.status}).`);
                    const enabled: unknown = await response.json();
                    if (typeof enabled !== "boolean") throw new Error("The CLI returned an invalid Markdown preference.");
                    lineBreaks = { enabled, url: url.href };
                } catch (failure) {
                    if (controller.signal.aborted) return;
                    setLineBreaksError(`Show line breaks is unavailable: ${failure instanceof Error ? failure.message : String(failure)} Reload to retry.`);
                }
            }
            if (controller.signal.aborted) return;
            confirmedOrder.current = fieldOrder ?? {};
            setSession({ source, contentSources, result, labels, fieldOrder, fieldOrderUrl, lineBreaks, warnings });
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
        });
        return () => controller.abort();
    }, []);

    const changeOrder = (order: ViewerFieldOrder): void => {
        const controller = lifetime.current;
        const url = session?.fieldOrderUrl;
        if (!controller || !url) throw new Error("The viewer has no writable field-order store.");
        const next = validateFieldOrder(order);
        const sequence = ++saveSequence.current;
        setSession(current => current ? { ...current, fieldOrder: next } : current);
        setOrderError(undefined);
        setOrderStatus("Saving field order to azd settings...");
        queuedSave.current = queuedSave.current.then(async () => {
            if (controller.signal.aborted) return;
            const response = await fetch(url, {
                method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next),
                signal: controller.signal, credentials: "same-origin", cache: "no-store",
            });
            if (!response.ok) throw new Error(`Field order was not saved to azd settings (${response.status}).`);
            if (controller.signal.aborted) return;
            confirmedOrder.current = next;
            if (sequence === saveSequence.current) {
                setOrderError(undefined);
                setOrderStatus("Field order saved to azd settings.");
            }
        }).catch((failure: unknown) => {
            if (controller.signal.aborted) return;
            setOrderError(failure instanceof Error ? failure.message : String(failure));
            if (sequence === saveSequence.current) {
                setSession(current => current ? { ...current, fieldOrder: confirmedOrder.current } : current);
                setOrderStatus("");
            }
        });
    };

    const changeLineBreaks = (enabled: boolean): void => {
        const controller = lifetime.current;
        const url = session?.lineBreaks?.url;
        if (!controller || !url) throw new Error("The viewer has no writable Markdown preference store.");
        if (savingLineBreaks.current) return;
        savingLineBreaks.current = true;
        setLineBreaksError(undefined);
        void (async () => {
            const response = await fetch(url, {
                method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(enabled),
                signal: controller.signal, credentials: "same-origin", cache: "no-store",
            });
            if (!response.ok) throw new Error(`Show line breaks was not saved to azd settings (${response.status}).`);
            if (!controller.signal.aborted) setSession(current => current ? { ...current, lineBreaks: { enabled, url } } : current);
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) setLineBreaksError(failure instanceof Error ? failure.message : String(failure));
        }).finally(() => { savingLineBreaks.current = false; });
    };

    return <main className="cli-host"><div className="cli-workspace">
        {error ? <p role="alert">{error}</p> : session ? <>
            {session.warnings.map((warning, index) => <p role="alert" key={index}>{warning}</p>)}
            {orderError && <p role="alert">{orderError}</p>}
            {lineBreaksError && <p role="alert">{lineBreaksError}</p>}
            <span className="cu-visually-hidden" role="status">{orderStatus}</span>
            <ResultViewer source={session.source} result={session.result} labels={session.labels} reconcileSavedOrder
                {...(session.contentSources ? { contentSources: session.contentSources } : {})}
                {...(session.lineBreaks ? { markdownLineBreaks: {
                    enabled: session.lineBreaks.enabled, ...(session.lineBreaks.url ? { onChange: changeLineBreaks } : {}),
                } } : {})}
                {...(session.fieldOrder === undefined ? {} : { fieldOrder: session.fieldOrder })}
                {...(session.fieldOrderUrl ? { onFieldOrderChange: changeOrder } : {})} />
        </> : <p role="status">Loading source and saved data...</p>}
    </div></main>;
}
