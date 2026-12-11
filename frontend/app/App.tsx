import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ResultViewer } from "../src/ContentUnderstandingResultViewer";
import { ActionMenu } from "../src/components/ActionMenu";
import { getFileIconName, ViewerIcon } from "../src/components/ViewerIcon";
import { ViewerThemeSetting } from "../src/components/ViewerThemeSetting";
import type { ViewerFieldOrder } from "../src";
import { validateFieldOrder } from "../src/interaction/reviewFields";
import { usePanelDismiss } from "../src/interaction/usePanelDismiss";
import { isViewerThemeMode, useViewerTheme, ViewerColorSchemeContext } from "../src/interaction/viewerTheme";
import type { ViewerThemeMode, ViewerThemePreference } from "../src/interaction/viewerTheme";
import { readPdfRecommendationBatches } from "../src/source/pdfSource";

interface ViewerSession {
    source: string | null;
    contentSources: ReadonlyMap<string, string> | undefined;
    result: unknown;
    labels: unknown;
    fieldOrder: ViewerFieldOrder | undefined;
    fieldOrderUrl: string | undefined;
    lineBreaks: { enabled: boolean; url?: string } | undefined;
    schemaUrl: string | undefined;
    warnings: readonly string[];
}

interface BatchFile {
    id: string;
    name: string;
    directory: string;
    status: "ready" | "reused" | "unavailable" | "pending" | "analyzing" | "failed" | "unconfirmed";
    message?: string;
    suggestedAnalyzer?: string;
    resultState?: FileResultState;
    recommendation?: PendingRecommendation;
    analysisAttempt?: AnalysisAttempt;
}

type AnalysisAttempt = { analyzerId: string; token?: string };
type AnalysisAction = "analyze" | "check-analysis";
type OCRRecommendation = { status: "reading" | "done" | "failed"; analyzerId?: string };
type PendingRecommendation = { format: "pdf" | "image"; canOCR: boolean; ocr?: OCRRecommendation };
type PDFRecommendation = { kind: "text"; analyzer: string; pageCount: number; reason?: string } |
    { kind: "checking"; checked: number; total: number } | { kind: "scan" } | { kind: "limit" } | { kind: "error"; message: string };

interface FileResultState {
    analyzerId: string;
    version: number;
    changeToken?: string;
    recommendedAnalyzer?: string;
    reanalyzing: boolean;
}

type FileMenuTarget = { fileId: string; anchor: HTMLButtonElement };
type ChangeAnalyzerTarget = FileMenuTarget & {
    fileName: string; analyzerId: string; token: string; recommendedAnalyzer?: string;
};
type BatchEntry = { kind: "batch"; files: BatchFile[]; analyzers?: string[]; onDemand?: true; fixedAnalyzer?: string };
type SessionEntry = { kind: "document"; data: unknown } | BatchEntry;
type HostedTheme = { mode: ViewerThemeMode; url?: string; error?: string };
type Submission = { status: "submitting" | "accepted"; analyzer: string; token: string | undefined; checking: boolean } |
    { status: "error"; message: string; token: string | undefined };

const analyzerIdPattern = /^[a-zA-Z0-9._-]{1,64}$/;
const attemptTokenPattern = /^[A-Z2-7]{1,128}$/;
const pdfPageTypes = ["", "invoice", "receipt", "bank statement", "purchase order", "credit memo"] as const;
type PDFPageType = typeof pdfPageTypes[number];
const recommendationReasons: Readonly<Record<string, string>> = {
    "prebuilt-receipt": "Item details, a subtotal, and tax are consistent with a retail receipt.",
    "prebuilt-invoice": "Found an invoice heading, billing information, and a total.",
    "prebuilt-layout": "Different document types were detected. Layout reads text and tables without extracting type-specific fields.",
};

function sessionURL(value: string, base: URL): URL {
    const url = new URL(value, base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) ||
        url.username || url.password || url.search || url.hash) {
        throw new Error("The resource does not belong to this local viewer session.");
    }
    return url;
}

function archiveSourceURLs(value: unknown, base: URL): ReadonlyMap<string, string> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("The CLI returned an invalid ZIP member source map.");
    }
    const root = new URL("./archive-source/", base).pathname;
    const urls = new Map<string, string>();
    for (const path of Object.keys(value)) {
        const member: unknown = Reflect.get(value, path);
        if (!path || typeof member !== "string") throw new Error("The CLI returned an invalid ZIP member source.");
        const url = sessionURL(member, base);
        if (!url.pathname.startsWith(root) || url.pathname === root) {
            throw new Error("The ZIP member does not belong to this local viewer session.");
        }
        urls.set(path, url.href);
    }
    return urls;
}

function sessionEntry(data: unknown): SessionEntry {
    if (!data || typeof data !== "object" || !("files" in data)) return { kind: "document", data };
    const onDemand = "onDemand" in data && data.onDemand === true;
    if (!Array.isArray(data.files) || (!onDemand && data.files.length < 2)) throw new Error("The CLI returned an invalid file list.");
    let analyzers: string[] | undefined;
    if ("analyzers" in data) {
        if (!Array.isArray(data.analyzers) || !data.analyzers.length ||
            !data.analyzers.every((id: unknown): id is string => typeof id === "string" && analyzerIdPattern.test(id))) {
            throw new Error("The CLI returned an invalid analyzer list.");
        }
        analyzers = data.analyzers;
    }
    const fixedAnalyzer = "fixedAnalyzer" in data ? data.fixedAnalyzer : undefined;
    if (fixedAnalyzer !== undefined &&
        (!onDemand || typeof fixedAnalyzer !== "string" || analyzers?.length !== 1 || analyzers[0] !== fixedAnalyzer)) {
        throw new Error("The CLI returned an invalid fixed analyzer.");
    }
    const seen = new Set<string>();
    const files = data.files.map((file: unknown): BatchFile => {
        if (!file || typeof file !== "object" ||
            !("id" in file) || typeof file.id !== "string" || !/^[1-9]\d*$/.test(file.id) || seen.has(file.id) ||
            !("name" in file) || typeof file.name !== "string" || !file.name ||
            !("directory" in file) || typeof file.directory !== "string" ||
            !("status" in file) ||
            (file.status !== "ready" && file.status !== "reused" && file.status !== "unavailable" &&
                !(onDemand && (file.status === "failed" || file.status === "unconfirmed")) &&
                ((!onDemand && !analyzers) || (file.status !== "pending" && file.status !== "analyzing"))) ||
            ((file.status === "unavailable" || file.status === "failed" || file.status === "unconfirmed") &&
                (!("message" in file) || typeof file.message !== "string" || !file.message))) {
            throw new Error("The CLI returned an invalid file in the batch.");
        }
        seen.add(file.id);
        const suggested = "suggestedAnalyzer" in file ? file.suggestedAnalyzer : undefined;
        const resultState = onDemand && file.status === "ready" && "resultState" in file ? fileResultState(file.resultState) : undefined;
        const recommendation = onDemand && (file.status === "pending" || file.status === "failed") && !fixedAnalyzer && "recommendation" in file
            ? pendingRecommendation(file.recommendation) : undefined;
        const attempt = file.status === "failed" || file.status === "unconfirmed"
            ? parseAnalysisAttempt("analysisAttempt" in file ? file.analysisAttempt : undefined, file.status === "failed") : undefined;
        return { id: file.id, name: file.name, directory: file.directory, status: file.status,
            ...("message" in file && typeof file.message === "string" ? { message: file.message } : {}),
            ...(resultState ? { resultState } : {}),
            ...(recommendation ? { recommendation } : {}),
            ...(attempt ? { analysisAttempt: attempt } : {}),
            ...(typeof suggested === "string" && analyzers?.includes(suggested) ? { suggestedAnalyzer: suggested } : {}) };
    });
    return { kind: "batch", files, ...(analyzers ? { analyzers } : {}), ...(onDemand ? { onDemand: true } : {}),
        ...(fixedAnalyzer ? { fixedAnalyzer } : {}) };
}

function parseAnalysisAttempt(data: unknown, needsToken: boolean): AnalysisAttempt {
    if (!data || typeof data !== "object" || !("analyzerId" in data) ||
        typeof data.analyzerId !== "string" || !analyzerIdPattern.test(data.analyzerId)) {
        throw new Error("The CLI returned an invalid analysis attempt.");
    }
    const token = "token" in data ? data.token : undefined;
    if (token !== undefined || needsToken) {
        if (typeof token !== "string" || !attemptTokenPattern.test(token)) {
            throw new Error("The CLI returned an invalid analysis recovery token.");
        }
        return { analyzerId: data.analyzerId, token };
    }
    return { analyzerId: data.analyzerId };
}

function pendingRecommendation(data: unknown): PendingRecommendation {
    if (!data || typeof data !== "object" || !("format" in data) || (data.format !== "pdf" && data.format !== "image")) {
        throw new Error("The CLI returned an invalid recommendation format.");
    }
    const canOCR = "canOCR" in data && data.canOCR === true;
    if (!("ocr" in data)) return { format: data.format, canOCR };
    const ocr = data.ocr;
    if (!canOCR || !ocr || typeof ocr !== "object" || !("status" in ocr) ||
        (ocr.status !== "reading" && ocr.status !== "done" && ocr.status !== "failed")) {
        throw new Error("The CLI returned an invalid OCR recommendation state.");
    }
    const analyzerId = "analyzerId" in ocr ? ocr.analyzerId : undefined;
    if (analyzerId !== undefined &&
        (ocr.status !== "done" || typeof analyzerId !== "string" || !analyzerIdPattern.test(analyzerId))) {
        throw new Error("The CLI returned an invalid OCR analyzer recommendation.");
    }
    return { format: data.format, canOCR, ocr: { status: ocr.status, ...(analyzerId ? { analyzerId } : {}) } };
}

function fileResultState(data: unknown): FileResultState {
    if (!data || typeof data !== "object" ||
        !("analyzerId" in data) || typeof data.analyzerId !== "string" || !analyzerIdPattern.test(data.analyzerId) ||
        !("version" in data) || typeof data.version !== "number" || !Number.isSafeInteger(data.version) || data.version < 1) {
        throw new Error("The CLI returned an invalid file result state.");
    }
    const token = "changeToken" in data ? data.changeToken : undefined;
    if (token !== undefined && (typeof token !== "string" || !attemptTokenPattern.test(token))) {
        throw new Error("The CLI returned an invalid analyzer change token.");
    }
    const recommended = "recommendedAnalyzer" in data ? data.recommendedAnalyzer : undefined;
    if (recommended !== undefined && (typeof recommended !== "string" || !analyzerIdPattern.test(recommended))) {
        throw new Error("The CLI returned an invalid analyzer recommendation.");
    }
    return { analyzerId: data.analyzerId, version: data.version, ...(token ? { changeToken: token } : {}),
        ...(recommended ? { recommendedAnalyzer: recommended } : {}),
        reanalyzing: "reanalyzing" in data && data.reanalyzing === true };
}

async function requestFileAnalysis(url: URL, analyzer: string, token?: string): Promise<void> {
    const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "If-Match": JSON.stringify(token) } : {}) },
        body: JSON.stringify(analyzer), credentials: "same-origin", cache: "no-store", redirect: "error",
    });
    if (response.status !== 202) {
        const detail = response.headers.get("Content-Type")?.startsWith("text/plain") ? (await response.text()).trim() : "";
        throw new Error(detail || `Analysis could not be started (${response.status}).`);
    }
}

function isPDFPageType(value: unknown): value is PDFPageType {
    return pdfPageTypes.some(type => type === value);
}

async function checkPDFRecommendation(base: URL, name: string, signal: AbortSignal,
    progress: (checked: number, total: number) => void,
): Promise<PDFRecommendation> {
    const found = new Set<PDFPageType>();
    const scan = await readPdfRecommendationBatches(new URL(`source/${encodeURIComponent(name)}`, base), signal, async batch => {
        if (batch.texts.every(text => !text)) {
            found.add("");
        } else {
            const response = await fetch(new URL("recommend", base), {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch.texts),
                signal, credentials: "same-origin", cache: "no-store", redirect: "error",
            });
            if (!response.ok) {
                throw new Error((await response.text()).trim() || `Local recommendation request failed (${response.status}).`);
            }
            const types: unknown = await response.json();
            if (!Array.isArray(types) || types.length !== batch.texts.length || !types.every(isPDFPageType)) {
                throw new Error("The CLI returned invalid PDF page types.");
            }
            for (const type of types) found.add(type);
        }
        progress(batch.checked, batch.total);
    });
    if (scan === null) return { kind: "limit" };
    if (scan.scan) return { kind: "scan" };
    const { pageCount } = scan;
    const hasUnknown = found.delete("");
    if (found.size > 1) return { kind: "text", analyzer: "prebuilt-layout", pageCount };
    if (!hasUnknown) {
        if (found.has("invoice")) return { kind: "text", analyzer: "prebuilt-invoice", pageCount };
        if (found.has("receipt")) return { kind: "text", analyzer: "prebuilt-receipt", pageCount };
        if (pageCount > 1 && found.has("bank statement")) {
            return { kind: "text", analyzer: "prebuilt-layout", pageCount,
                reason: "Bank statements were detected. Layout reads text and tables without assuming a country-specific field schema." };
        }
    }
    return { kind: "text", analyzer: "", pageCount };
}

async function fetchSession(base: URL, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(new URL("session.json", base), {
        signal, credentials: "same-origin", cache: "no-store", redirect: "error",
    });
    if (!response.ok) {
        const detail = response.headers.get("Content-Type")?.startsWith("text/plain")
            ? (await response.text()).trim() : "";
        throw new Error(detail || `Viewer session could not be loaded (${response.status}).`);
    }
    return response.json();
}

async function fetchAnalyzerDefinition(base: string, index: number, signal: AbortSignal): Promise<object> {
    const response = await fetch(new URL(String(index), base), {
        signal, credentials: "same-origin", cache: "no-store", redirect: "error",
    });
    if (!response.ok) {
        const message = response.headers.get("Content-Type")?.startsWith("text/plain") ? (await response.text()).trim() : "";
        throw new Error(message || `The analyzer definition could not be loaded (${response.status}).`);
    }
    const definition: unknown = await response.json();
    if (definition === null || typeof definition !== "object" || Array.isArray(definition)) {
        throw new Error("The CLI did not return an analyzer definition JSON object.");
    }
    return definition;
}

export function App() {
    const base = useMemo(() => new URL(".", window.location.href), []);
    const [entry, setEntry] = useState<SessionEntry>();
    const [error, setError] = useState<string>();
    const [theme, setTheme] = useState<HostedTheme>();
    const [themeSaving, setThemeSaving] = useState(false);
    const lifetime = useRef<AbortController | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        void (async () => {
            const data = await fetchSession(base, controller.signal);
            if (controller.signal.aborted) return;
            const next = sessionEntry(data);
            if (data && typeof data === "object" && "themeUrl" in data) {
                try {
                    if (typeof data.themeUrl !== "string" || !data.themeUrl) {
                        throw new Error("The CLI returned an invalid Viewer theme URL.");
                    }
                    const url = sessionURL(data.themeUrl, base);
                    const response = await fetch(url, {
                        signal: controller.signal, credentials: "same-origin", cache: "no-store",
                    });
                    if (!response.ok) throw new Error(`azd settings could not be read (${response.status}).`);
                    const mode: unknown = await response.json();
                    if (!isViewerThemeMode(mode)) throw new Error("Expected system, light, or dark.");
                    if (!controller.signal.aborted) setTheme({ mode, url: url.href });
                } catch (failure) {
                    if (controller.signal.aborted) return;
                    const detail = failure instanceof Error ? failure.message : String(failure);
                    setTheme({ mode: "system", error: `Viewer theme is unavailable: ${detail} Reload to retry.` });
                }
            }
            if (!controller.signal.aborted) setEntry(next);
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
        });
        return () => controller.abort();
    }, [base]);

    const changeTheme = (mode: ViewerThemeMode): void => {
        const controller = lifetime.current;
        if (!controller || !theme?.url) throw new Error("The viewer has no writable theme preference store.");
        if (themeSaving) return;
        const { url } = theme;
        setThemeSaving(true);
        setTheme({ mode: theme.mode, url });
        void (async () => {
            const response = await fetch(url, {
                method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(mode),
                signal: controller.signal, credentials: "same-origin", cache: "no-store",
            });
            if (!response.ok) throw new Error(`Viewer theme was not saved to azd settings (${response.status}).`);
            if (!controller.signal.aborted) setTheme({ mode, url });
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                setTheme({ mode: theme.mode, url, error: failure instanceof Error ? failure.message : String(failure) });
            }
        }).finally(() => { if (!controller.signal.aborted) setThemeSaving(false); });
    };

    const preference: ViewerThemePreference | undefined = theme && {
        mode: theme.mode,
        ...(theme.url && !themeSaving ? { onChange: changeTheme } : {}),
        ...(theme.error ? { error: theme.error } : {}),
    };
    if (entry?.kind === "batch") return <BatchViewer initial={entry} base={base} theme={preference} />;
    if (entry?.kind === "document") return <DocumentViewer base={base} initial={entry} theme={preference} />;
    return <main className="cli-host" data-cu-theme-mode="system"><div className="cli-workspace">
        {error ? <p role="alert">{error}</p> : <p role="status">Loading source and saved data...</p>}
    </div></main>;
}

function fileIsViewable(file: BatchFile): boolean {
    return file.status === "ready" || file.status === "reused";
}

function currentSubmission(file: BatchFile, submission: Submission | undefined): Submission | undefined {
    if (file.status === "analyzing") return submission;
    const token = file.analysisAttempt?.token;
    return (file.status === "pending" || token !== undefined) && submission?.token === token ? submission : undefined;
}

function BatchViewer({ initial, base, theme }: { initial: BatchEntry; base: URL; theme: ViewerThemePreference | undefined }) {
    const [{ files, analyzers, fixedAnalyzer }, setBatch] = useState(initial);
    const onDemand = initial.onDemand === true;
    const [activeId, setActiveId] = useState(() => (files.find(fileIsViewable) ?? files[0])?.id);
    const [submissions, setSubmissions] = useState<Record<string, Submission>>({});
    const [refreshError, setRefreshError] = useState<string>();
    const [catalogError, setCatalogError] = useState<string>();
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [adding, setAdding] = useState(false);
    const [addError, setAddError] = useState<string>();
    const [fileMenu, setFileMenu] = useState<FileMenuTarget>();
    const [analyzerChange, setAnalyzerChange] = useState<ChangeAnalyzerTarget>();
    const inFlight = useRef(new Set<string>());
    const addingFiles = useRef(false);
    const picker = useRef<HTMLInputElement>(null);
    const [collapsed, setCollapsed] = useState(false);
    const [query, setQuery] = useState("");
    const [fileScroll, setFileScroll] = useState<"fits" | "more" | "end">("fits");
    const fileList = useRef<HTMLUListElement>(null);
    const fileScrollSlot = useRef<HTMLDivElement>(null);
    const mode = theme?.mode ?? "system";
    const active = files.find(file => file.id === activeId) ?? files[0];
    const documentId = active?.id;
    const documentBase = useMemo(() => documentId ? new URL(`documents/${documentId}/`, base) : undefined, [documentId, base]);
    const available = files.filter(fileIsViewable).length;
    const interactive = onDemand || analyzers !== undefined;
    const needsCatalog = onDemand && active?.status === "pending" && !analyzers;
    const filter = query.trim().toLowerCase().replaceAll("\\", "/");
    const shown = !collapsed && filter ? files.filter(file => `${file.directory}/${file.name}`.toLowerCase().includes(filter)) : files;
    const canChangeAnalyzer = (file: BatchFile) => onDemand && !refreshError && !!file.resultState?.changeToken &&
        !!analyzers?.some(id => id !== file.resultState?.analyzerId);
    const menuFile = fileMenu ? shown.find(file => file.id === fileMenu.fileId && canChangeAnalyzer(file)) : undefined;
    const names = new Map<string, number>();
    for (const file of files) {
        const name = file.name.toLowerCase();
        names.set(name, (names.get(name) ?? 0) + 1);
    }

    const updateFileScroll = useCallback(() => {
        const list = fileList.current;
        const slot = fileScrollSlot.current;
        if (!list || !slot) return;
        const overflow = list.scrollHeight - list.clientHeight;
        // Do not count the space reserved for the arrow as file overflow.
        const next = overflow <= slot.offsetHeight ? "fits" : overflow - list.scrollTop > 1 ? "more" : "end";
        if (next !== "more" && slot.contains(slot.ownerDocument.activeElement)) {
            list.lastElementChild?.querySelector("button")?.focus({ preventScroll: true });
        }
        setFileScroll(next);
    }, []);

    useLayoutEffect(() => {
        const list = fileList.current;
        if (!list) return;
        updateFileScroll();
        const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(updateFileScroll);
        resize?.observe(list);
        return () => resize?.disconnect();
    }, [collapsed, files.length, filter, updateFileScroll]);

    const scrollFilesDown = () => {
        const list = fileList.current;
        const first = list?.firstElementChild;
        const second = first?.nextElementSibling;
        if (!list || !first || !second) return;
        const row = second.getBoundingClientRect().top - first.getBoundingClientRect().top;
        list.scrollTop += Math.max(row, list.clientHeight - row);
        updateFileScroll();
    };

    useEffect(() => {
        if (!interactive) return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const refresh = async () => {
            try {
                const next = sessionEntry(await fetchSession(base, controller.signal));
                if (controller.signal.aborted) return;
                if (next.kind !== "batch" || (next.onDemand === true) !== onDemand) {
                    throw new Error("The CLI did not return this file session.");
                }
                setBatch(next);
                if (next.onDemand || next.analyzers) timer = setTimeout(() => { void refresh(); }, 700);
            } catch (failure) {
                if (!controller.signal.aborted) {
                    const detail = failure instanceof Error ? failure.message : String(failure);
                    setRefreshError(`Could not refresh file status: ${detail} Check the CLI and reload.`);
                }
            }
        };
        timer = setTimeout(() => { void refresh(); }, 700);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [base, interactive, onDemand]);

    useEffect(() => {
        if (!needsCatalog || refreshError) return;
        const controller = new AbortController();
        void (async () => {
            const response = await fetch(new URL("analyzers", base), {
                signal: controller.signal, credentials: "same-origin", cache: "no-store", redirect: "error",
            });
            if (!response.ok) throw new Error((await response.text()).trim() || "Could not load analyzers.");
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                setCatalogError(failure instanceof Error ? failure.message : String(failure));
            }
        });
        return () => controller.abort();
    }, [base, needsCatalog, refreshError, catalogAttempt]);

    const addFiles = (selected: File[]) => {
        if (!selected.length || addingFiles.current || refreshError) return;
        addingFiles.current = true;
        setAdding(true);
        setAddError(undefined);
        void (async () => {
            const failures: string[] = [];
            for (const file of selected) {
                try {
                    const body = new FormData();
                    body.append("file", file);
                    const response = await fetch(new URL("files", base), {
                        method: "POST", body, credentials: "same-origin", cache: "no-store", redirect: "error",
                    });
                    if (response.status !== 201) {
                        throw new Error((await response.text()).trim() || `Could not add file (${response.status}).`);
                    }
                } catch (failure) {
                    failures.push(`${file.name}: ${failure instanceof Error ? failure.message : String(failure)}`);
                }
            }
            if (failures.length) setAddError(failures.join("\n"));
        })().finally(() => {
            addingFiles.current = false;
            setAdding(false);
        });
    };

    const submit = (action: AnalysisAction, analyzer: string) => {
        if (!active || !documentBase || !analyzers?.includes(analyzer) || inFlight.current.has(active.id) ||
            currentSubmission(active, submissions[active.id])?.status === "accepted" || refreshError) return;
        const token = active.analysisAttempt?.token;
        const checking = action === "check-analysis";
        const allowed = checking ? active.status === "unconfirmed" && token && analyzer === active.analysisAttempt?.analyzerId :
            active.status === "pending" || (active.status === "failed" && token);
        if (!allowed) return;
        const id = active.id;
        inFlight.current.add(id);
        const attempt = { analyzer, token, checking };
        setSubmissions(current => ({ ...current, [id]: { ...attempt, status: "submitting" } }));
        void requestFileAnalysis(new URL(action, documentBase), analyzer, token).then(() => {
            setSubmissions(current => ({ ...current, [id]: { ...attempt, status: "accepted" } }));
        }).catch((failure: unknown) => {
            const message = failure instanceof Error ? failure.message : String(failure);
            setSubmissions(current => ({ ...current, [id]: { status: "error", message, token } }));
        }).finally(() => { inFlight.current.delete(id); });
    };

    const chooseFiles = () => picker.current?.click();
    const intakeDisabled = adding || !!refreshError;
    return <div className="cli-batch" data-collapsed={collapsed} data-cu-theme-mode={mode}
        onDragOver={onDemand ? event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = intakeDisabled ? "none" : "copy";
        } : undefined}
        onDrop={onDemand ? event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            addFiles(Array.from(event.dataTransfer.files));
        } : undefined}>
        <aside className="cli-files" aria-label="Batch files">
            <div className="cli-files-header">
                {!collapsed && <h1>Files</h1>}
                <button type="button" title={collapsed ? "Expand file list" : "Collapse file list"}
                    aria-label={collapsed ? "Expand file list" : "Collapse file list"}
                    aria-controls="cli-batch-list" aria-expanded={!collapsed}
                    onClick={() => { setFileMenu(undefined); setCollapsed(!collapsed); }}>
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
                        <path d={collapsed ? "m6 4 4 4-4 4" : "m10 4-4 4 4 4"} stroke="currentColor" strokeWidth="1.5"
                            strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                </button>
            </div>
            <div id="cli-batch-list" className="cli-files-content">
                {onDemand && <>
                    <input ref={picker} type="file" multiple hidden aria-label="Choose local files"
                        onChange={event => {
                            addFiles(Array.from(event.currentTarget.files ?? []));
                            event.currentTarget.value = "";
                        }} />
                    <button type="button" className="cli-files-add" aria-label="Add files" title="Add files"
                        disabled={intakeDisabled} onClick={chooseFiles}>
                        <ViewerIcon name="plus" />{!collapsed && (adding ? "Adding files..." : "Add files")}
                    </button>
                </>}
                <label className="cli-files-search" hidden={collapsed || !files.length}>
                    <ViewerIcon name="search" />
                    <input type="search" aria-label="Search files" aria-controls="cli-batch-results"
                        placeholder="File name or folder" value={query} onChange={event => {
                            setQuery(event.currentTarget.value);
                            if (fileList.current) fileList.current.scrollTop = 0;
                        }} />
                </label>
                <p role="status" hidden={collapsed || !files.length}>
                    {filter ? `${shown.length} of ${files.length} matched` : `${available} of ${files.length} viewable`}
                </p>
                {refreshError && <p className={collapsed ? "cu-visually-hidden" : "cli-file-analysis-error"}
                    role="alert">{refreshError}</p>}
                {addError && <p className={`cli-file-analysis-error cli-files-add-error${collapsed ? " cu-visually-hidden" : ""}`}
                    role="alert">{addError}</p>}
                <ul id="cli-batch-results" ref={fileList} aria-label="Files in this analysis batch"
                    onScroll={updateFileScroll}>
                    {shown.map(file => {
                        const directory = (names.get(file.name.toLowerCase()) ?? 0) > 1
                            ? (onDemand ? `File ${file.id}` : file.directory) : "";
                        const reused = file.status === "reused";
                        const submission = currentSubmission(file, submissions[file.id]);
                        const working = file.status === "analyzing" || (!fileIsViewable(file) && submission?.status === "accepted");
                        const status = reused ? "Reused" : file.status === "unavailable" ? "Unavailable"
                            : file.resultState?.reanalyzing ? "Reanalyzing"
                                : working ? submission?.status === "accepted" && submission.checking ? "Checking" : "Analyzing"
                                    : file.status === "failed" ? "Failed" : file.status === "unconfirmed" ? "Status unknown"
                                        : file.status === "pending" ? "Pending" : "";
                        const fileIcon = getFileIconName(file.name);
                        const tooltipDirectory = collapsed || onDemand ? directory : file.directory;
                        const hasMenu = canChangeAnalyzer(file);
                        const menuOpen = menuFile?.id === file.id;
                        const showMore = hasMenu && !collapsed;
                        const fileLabel = [file.name, directory].filter(Boolean).join(", ");
                        return <li key={file.id} className={showMore ? "cli-file-row" : undefined}>
                            <button type="button" aria-current={documentId === file.id ? "true" : undefined}
                                aria-label={[fileLabel, reused ? "Reused result" : status].filter(Boolean).join(", ")}
                                title={tooltipDirectory ? `${tooltipDirectory} / ${file.name}` : file.name}
                                aria-haspopup={hasMenu ? "menu" : undefined}
                                aria-expanded={hasMenu ? menuOpen : undefined}
                                onContextMenu={hasMenu ? event => {
                                    event.preventDefault();
                                    setFileMenu({ fileId: file.id, anchor: event.currentTarget });
                                } : undefined}
                                onKeyDown={hasMenu ? event => {
                                    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                                    event.preventDefault();
                                    setFileMenu({ fileId: file.id, anchor: event.currentTarget });
                                } : undefined}
                                onClick={() => { setFileMenu(undefined); setActiveId(file.id); }}>
                                <span className="cu-contents-entry-icon" data-icon={fileIcon} aria-hidden="true"><ViewerIcon name={fileIcon} /></span>
                                {!collapsed && <span className="cli-file-label"><strong>{file.name}</strong>
                                    {directory && <small>{directory}</small>}
                                </span>}
                                {!collapsed && status && <span className="cli-file-status" data-status={file.status}
                                    title={reused ? "Uses a previously saved result; this file was not analyzed again." : undefined}>
                                    {status}
                                </span>}
                            </button>
                            {showMore && <button type="button" className="cli-file-more" title="More actions"
                                aria-label={`More actions for ${fileLabel}`} aria-haspopup="menu" aria-expanded={menuOpen}
                                aria-controls={menuOpen ? "cli-file-context-menu" : undefined}
                                onClick={event => setFileMenu(menuOpen && fileMenu?.anchor === event.currentTarget
                                    ? undefined : { fileId: file.id, anchor: event.currentTarget })}>
                                <ViewerIcon name="more" />
                            </button>}
                        </li>;
                    })}
                </ul>
                <div ref={fileScrollSlot} className="cli-files-scroll-slot" hidden={fileScroll === "fits"}>
                    {fileScroll === "more" && <button type="button" className="cli-files-scroll-down"
                        title="Scroll files down" aria-label="Scroll files down" aria-controls="cli-batch-results"
                        onClick={scrollFilesDown}>
                        <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                            <rect x="3" y="3" width="10" height="2" />
                            <path d="M3 8h10l-5 5Z" />
                        </svg>
                    </button>}
                </div>
                {files.length > 0 && shown.length === 0 && <p>No matching files.</p>}
            </div>
            {theme && <footer id="cli-batch-theme" className="cli-files-footer">
                {collapsed ? <RailThemeSetting preference={theme} /> : <ViewerThemeSetting preference={theme} />}
            </footer>}
        </aside>
        {!active || !documentBase ? <main className="cli-host" data-cu-theme-mode={mode}>
            <div className="cli-workspace cli-on-demand-empty">
                <section aria-labelledby="cli-add-files-title">
                    <ViewerIcon name="file" />
                    <h2 id="cli-add-files-title">Add files to get started</h2>
                    <p>Choose files or drop them here. Files stay on this computer until you request Azure OCR or select Analyze file.</p>
                    <button type="button" disabled={intakeDisabled} onClick={chooseFiles}>Choose files</button>
                </section>
            </div>
        </main>
            : fileIsViewable(active) ? <DocumentViewer key={`${active.id}:${active.resultState?.version ?? 0}`}
                base={documentBase} theme={{ mode }} showThemeSetting={false}
                {...(onDemand ? { downloadURL: new URL("result.json", documentBase).href,
                    reanalyzing: active.resultState?.reanalyzing === true,
                    ...(active.message ? { reanalysisError: active.message } : {}),
                } : {})} />
            : <main className="cli-host" data-cu-theme-mode={mode}>
                {active.status === "unavailable"
                    ? <div className="cli-workspace"><p role="alert">{active.name}: {active.message}</p></div>
                    : <div className="cli-file-analysis">
                        <section className="cli-file-analysis-source" aria-label="Source document">
                            <FileAnalysis key={active.id} base={documentBase} file={active} analyzers={analyzers ?? []}
                                submission={currentSubmission(active, submissions[active.id])} disabled={!!refreshError} onSubmit={submit}
                                fixedAnalyzer={fixedAnalyzer}
                                catalog={needsCatalog && !refreshError ? {
                                    error: catalogError, retry: () => {
                                        setCatalogError(undefined);
                                        setCatalogAttempt(current => current + 1);
                                    },
                                } : undefined} />
                        </section>
                        <section className="cli-file-analysis-result" aria-label="Extraction results">
                            <p>Results will appear here after analysis.</p>
                        </section>
                    </div>}
            </main>}
        {fileMenu && menuFile && <FileResultMenu anchor={fileMenu.anchor} mode={mode}
            onClose={restore => {
                if (restore) fileMenu.anchor.focus({ preventScroll: true });
                setFileMenu(undefined);
            }} onChange={() => {
                const result = menuFile.resultState;
                if (result?.changeToken) setAnalyzerChange({ ...fileMenu, fileName: menuFile.name,
                    analyzerId: result.analyzerId, token: result.changeToken,
                    ...(result.recommendedAnalyzer ? { recommendedAnalyzer: result.recommendedAnalyzer } : {}),
                });
            }} />}
        {analyzerChange && <ChangeAnalyzerDialog target={analyzerChange} base={base}
            analyzers={(analyzers ?? []).filter(id => id !== analyzerChange.analyzerId)}
            onClose={() => setAnalyzerChange(undefined)} />}
    </div>;
}

function FileResultMenu({ anchor, mode, onClose, onChange }: {
    anchor: HTMLButtonElement; mode: ViewerThemeMode; onClose: (restore: boolean) => void; onChange: () => void;
}) {
    const { scheme } = useViewerTheme({ mode });
    return <ViewerColorSchemeContext.Provider value={scheme}>
        <ActionMenu id="cli-file-context-menu" label="File actions" anchor={anchor.parentElement ?? anchor} kind="file"
            actions={[{ label: "Change analyzer\u2026", icon: "settings", run: onChange }]} onClose={onClose} />
    </ViewerColorSchemeContext.Provider>;
}

function recommendedAnalyzer(id: string | undefined, analyzers: readonly string[]): string | undefined {
    return id && analyzers.includes(id) && Object.hasOwn(recommendationReasons, id) ? id : undefined;
}

function AnalyzerRecommendation({ analyzer, source, reason, disabled, onUse }: {
    analyzer: string; source?: string; reason?: string | undefined; disabled: boolean; onUse: () => void;
}) {
    return <section className="cli-analyzer-recommendation" aria-label="Analyzer recommendation">
        <strong>Recommended analyzer: <code>{analyzer}</code></strong>
        <p>{reason ?? recommendationReasons[analyzer]}</p>
        {source && <p>{source}</p>}
        <button type="button" className="cli-recommendation-action" disabled={disabled} onClick={onUse}>
            Use recommendation
        </button>
    </section>;
}

function ChangeAnalyzerDialog({ target, base, analyzers, onClose }: {
    target: ChangeAnalyzerTarget; base: URL; analyzers: string[]; onClose: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const select = useRef<HTMLSelectElement>(null);
    const inFlight = useRef(false);
    const [choice, setChoice] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string>();
    const recommended = recommendedAnalyzer(target.recommendedAnalyzer, analyzers);
    useLayoutEffect(() => {
        const element = dialog.current;
        if (!element) return;
        element.showModal();
        select.current?.focus({ preventScroll: true });
        return () => {
            if (element.open) element.close();
            if (target.anchor.isConnected) target.anchor.focus({ preventScroll: true });
        };
    }, [target.anchor]);
    return <dialog ref={dialog} className="cli-file-analysis-card cli-change-analyzer" aria-labelledby="cli-change-analyzer-title"
        aria-describedby="cli-change-analyzer-note" onCancel={event => {
            event.preventDefault();
            if (!inFlight.current) onClose();
        }}>
        <h2 id="cli-change-analyzer-title">Change analyzer</h2>
        <p><strong>{target.fileName}</strong><br />Current analyzer: {target.analyzerId}</p>
        <p id="cli-change-analyzer-note">Running another analysis may incur Azure charges. The current result stays available until a new one is ready.</p>
        <form onSubmit={event => {
            event.preventDefault();
            if (!analyzers.includes(choice) || inFlight.current) return;
            inFlight.current = true;
            setSubmitting(true);
            setError(undefined);
            void requestFileAnalysis(new URL(`documents/${target.fileId}/reanalyze`, base), choice, target.token)
                .then(onClose).catch((failure: unknown) => {
                    inFlight.current = false;
                    setSubmitting(false);
                    setError(failure instanceof Error ? failure.message : String(failure));
                });
        }}>
            {recommended && <AnalyzerRecommendation analyzer={recommended} disabled={submitting || choice === recommended}
                onUse={() => { setChoice(recommended); select.current?.focus({ preventScroll: true }); }} />}
            <label htmlFor="cli-change-analyzer-select">New analyzer</label>
            <select id="cli-change-analyzer-select" ref={select} value={choice} disabled={submitting}
                onChange={event => setChoice(event.currentTarget.value)}>
                <option value="" disabled>Choose an analyzer</option>
                {analyzers.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
            {error && <p className="cli-file-analysis-error" role="alert">{error}</p>}
            <div className="cli-file-analysis-actions">
                <button type="button" className="cli-change-analyzer-cancel" disabled={submitting} onClick={onClose}>Cancel</button>
                <button type="submit" disabled={!choice || submitting}>{submitting ? "Submitting..." : "Reanalyze file"}</button>
            </div>
        </form>
    </dialog>;
}

function RailThemeSetting({ preference }: { preference: ViewerThemePreference }) {
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
    const close = useCallback((restoreFocus: boolean) => {
        if (restoreFocus) anchor?.focus({ preventScroll: true });
        setAnchor(null);
    }, [anchor]);
    return <>
        <button type="button" className="cli-files-theme-trigger" title="Theme" aria-label="Theme"
            aria-haspopup="dialog" aria-expanded={anchor !== null} aria-controls={anchor ? "cli-files-theme-options" : undefined}
            onClick={event => setAnchor(anchor ? null : event.currentTarget)} onKeyDown={event => {
                if (anchor && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
            }}><ViewerIcon name="theme" /></button>
        {anchor && <RailThemePanel preference={preference} anchor={anchor} onClose={close} />}
    </>;
}

function RailThemePanel({ preference, anchor, onClose }: {
    preference: ViewerThemePreference; anchor: HTMLButtonElement; onClose: (restoreFocus: boolean) => void;
}) {
    const panel = useRef<HTMLElement>(null);
    const onKeyDown = usePanelDismiss(panel, anchor, onClose);
    useLayoutEffect(() => {
        panel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }, []);
    return <section id="cli-files-theme-options" className="cli-files-theme-panel" ref={panel}
        role="dialog" aria-labelledby="cli-files-theme-title" onKeyDown={onKeyDown}>
        <h2 id="cli-files-theme-title">Theme</h2>
        <ViewerThemeSetting preference={preference} choices />
    </section>;
}

function FileAnalysis({ base, file, analyzers, submission, disabled, onSubmit, fixedAnalyzer, catalog }: {
    base: URL; file: BatchFile; analyzers: string[]; submission: Submission | undefined; disabled: boolean;
    onSubmit: (action: AnalysisAction, analyzer: string) => void;
    fixedAnalyzer: string | undefined; catalog: { error: string | undefined; retry: () => void } | undefined;
}) {
    const [choice, setChoice] = useState<string>();
    const [pdf, setPDF] = useState<PDFRecommendation>();
    const [requestingOCR, setRequestingOCR] = useState(false);
    const [ocrError, setOCRError] = useState<string>();
    const startingOCR = useRef(false);
    const select = useRef<HTMLSelectElement>(null);
    const analyzing = file.status === "analyzing" || submission?.status === "accepted";
    const submitting = submission?.status === "submitting";
    const checking = submission && submission.status !== "error" && submission.checking;
    const failed = file.status === "failed";
    const unconfirmed = file.status === "unconfirmed";
    const attempt = file.analysisAttempt;
    const recommendation = file.recommendation;
    const ocr = recommendation?.ocr;
    const checkPDF = !disabled && !analyzing && !submitting && recommendation?.format === "pdf" && !ocr &&
        (!pdf || pdf.kind === "checking");
    const ocrReading = ocr?.status === "reading" || (!ocr && requestingOCR);
    const offerOCR = recommendation?.canOCR && !ocr && !requestingOCR &&
        (recommendation.format === "image" || pdf?.kind === "scan");
    const recommended = recommendedAnalyzer(ocr?.analyzerId ?? (pdf?.kind === "text" ? pdf.analyzer : undefined), analyzers);
    const singlePagePDF = pdf?.kind === "scan" || (pdf?.kind === "text" && pdf.pageCount === 1);
    const previous = !recommended && (recommendation?.format !== "pdf" || singlePagePDF || ocr)
        ? file.suggestedAnalyzer : undefined;
    const selected = analyzing ? (submission?.status === "accepted" ? submission.analyzer : "")
        : fixedAnalyzer ?? choice ?? attempt?.analyzerId ?? previous ?? "";
    const suggested = !analyzing && !fixedAnalyzer && !attempt && choice === undefined && !!previous;
    const progressMessage = pdf?.kind === "checking"
        ? `Checking the PDF text locally (${pdf.checked} of ${pdf.total} pages)...` : "Checking the PDF text locally...";
    const recommendationMessage = ocrReading ? "Running Azure OCR for an analyzer recommendation..."
        : pdf?.kind === "limit" ? "This PDF exceeds the local recommendation limit. Choose an analyzer."
            : !recommended && (ocr?.status === "done" || pdf?.kind === "text") ? "No confident recommendation. Choose an analyzer."
                : checkPDF && (!pdf || pdf.kind === "checking") ? progressMessage
                    : pdf?.kind === "scan" && !recommendation?.canOCR ? "No readable PDF text. Choose an analyzer." : undefined;
    const recommendationError = ocr?.status === "failed" ? "Azure OCR could not finish. Choose an analyzer manually."
        : pdf?.kind === "error" ? pdf.message : !ocr ? ocrError : undefined;
    const recommendationSource = ocr ? "Based on Azure OCR." : pdf?.kind === "text" && pdf.pageCount > 1
        ? `Based on the PDF text layer across ${pdf.pageCount} pages, read locally.` : "Based on the PDF text layer, read locally.";
    const fileIcon = getFileIconName(file.name);
    useEffect(() => {
        if (!checkPDF) return;
        const controller = new AbortController();
        void checkPDFRecommendation(base, file.name, controller.signal, (checked, total) => {
            if (!controller.signal.aborted && checked < total) setPDF({ kind: "checking", checked, total });
        }).then(result => {
            if (!controller.signal.aborted) setPDF(result);
        }).catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                const detail = failure instanceof Error ? failure.message : String(failure);
                setPDF({ kind: "error", message: `Could not check the PDF text locally: ${detail}` });
            }
        });
        return () => controller.abort();
    }, [base, checkPDF, file.name]);

    const getRecommendation = () => {
        if (!offerOCR || disabled || submitting || analyzing || startingOCR.current) return;
        startingOCR.current = true;
        setRequestingOCR(true);
        setOCRError(undefined);
        void (async () => {
            const response = await fetch(new URL("recommend-ocr", base), {
                method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
            });
            if (response.status !== 202) throw new Error((await response.text()).trim() || "Could not start Azure OCR.");
        })().catch((failure: unknown) => {
            startingOCR.current = false;
            setRequestingOCR(false);
            setOCRError(failure instanceof Error ? failure.message : String(failure));
        });
    };

    return <div className="cli-file-analysis-card">
        <header className="cli-file-analysis-identity">
            <span className="cu-contents-entry-icon" data-icon={fileIcon} aria-hidden="true"><ViewerIcon name={fileIcon} /></span>
            <div>
                <h2>{file.name}</h2>
                <p>{checking ? "Checking analysis status..." : analyzing ? "Analysis in progress"
                    : failed ? "Analysis failed" : unconfirmed ? "Analysis status unknown" : "Not analyzed yet"}</p>
            </div>
        </header>
        {unconfirmed ? <div className="cli-file-analysis-recovery">
            <p className="cli-file-analysis-error" role="alert">{file.message}</p>
            <p className="cli-file-analysis-hint">{attempt?.token
                ? "Check the original Azure operation without submitting the file again."
                : "No original operation is available to check. The request might already have run, so Viewer will not resubmit it."}</p>
            {submission?.status === "error" && <p className="cli-file-analysis-error" role="alert">{submission.message}</p>}
            {attempt?.token && <div className="cli-file-analysis-actions">
                <button type="button" disabled={disabled || analyzing || submitting}
                    onClick={() => onSubmit("check-analysis", attempt.analyzerId)}>Check analysis status</button>
            </div>}
        </div> : <form onSubmit={event => {
            event.preventDefault();
            if (selected && !disabled && !submitting && !analyzing && !ocrReading) onSubmit("analyze", selected);
        }}>
            {failed && <p className="cli-file-analysis-error" role="alert">{file.message}</p>}
            {!analyzing && recommendation && <>
                {recommended && <AnalyzerRecommendation analyzer={recommended}
                    source={recommendationSource} reason={!ocr && pdf?.kind === "text" ? pdf.reason : undefined}
                    disabled={disabled || submitting || choice === recommended}
                    onUse={() => { setChoice(recommended); select.current?.focus({ preventScroll: true }); }} />}
                {offerOCR && <section className="cli-analyzer-recommendation" aria-label="Analyzer recommendation">
                    <p id="cli-recommendation-ocr-note">
                        {pdf?.kind === "scan" && "No readable PDF text. "}
                        This will send the file to Azure for one page of OCR. OCR charges apply.
                    </p>
                    <button type="button" className="cli-recommendation-action" aria-describedby="cli-recommendation-ocr-note"
                        disabled={disabled || submitting} onClick={getRecommendation}>Get recommendation</button>
                </section>}
                {recommendationMessage && <p className="cli-file-analysis-hint" role="status">{recommendationMessage}</p>}
                {recommendationError && <p className="cli-file-analysis-error" role="alert">{recommendationError}</p>}
            </>}
            <label htmlFor="cli-file-analyzer">Analyzer</label>
            <select id="cli-file-analyzer" ref={select} value={selected}
                disabled={disabled || submitting || analyzing || !!fixedAnalyzer || !!catalog}
                aria-describedby={suggested ? "cli-file-analyzer-suggestion" : undefined}
                onChange={event => setChoice(event.currentTarget.value)}>
                <option value="" disabled>{analyzing ? "Analysis started" : "Choose an analyzer"}</option>
                {analyzers.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
            <p id="cli-file-analyzer-suggestion" className="cli-file-analysis-hint">
                {suggested && "Suggested based on your last analysis"}
            </p>
            {catalog && (catalog.error ? <>
                <p className="cli-file-analysis-error" role="alert">{catalog.error}</p>
                <button type="button" onClick={catalog.retry}>Retry analyzer list</button>
            </> : <p className="cli-file-analysis-hint" role="status">Loading analyzers...</p>)}
            {!analyzing && submission?.status === "error" &&
                <p className="cli-file-analysis-error" role="alert">{submission.message}</p>}
            {failed && <p id="cli-retry-analysis-note" className="cli-file-analysis-hint">
                Retrying starts another analysis and may incur Azure charges.
            </p>}
            <div className="cli-file-analysis-actions">
                <span role="status">{analyzing && (checking ? "Checking status\u2026" : "Analyzing\u2026")}</span>
                {!analyzing && <button type="submit" disabled={disabled || !selected || submitting || ocrReading}
                    aria-describedby={failed ? "cli-retry-analysis-note" : undefined}>
                    {submitting ? "Submitting..." : failed ? "Retry analysis" : "Analyze file"}
                </button>}
            </div>
        </form>}
    </div>;
}

function DocumentViewer({ base, initial, theme, showThemeSetting = true, downloadURL, reanalyzing, reanalysisError }: {
    base: URL; initial?: { data: unknown }; theme: ViewerThemePreference | undefined; showThemeSetting?: boolean;
    downloadURL?: string; reanalyzing?: boolean; reanalysisError?: string;
}) {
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
    const schemaUrl = session?.schemaUrl;
    const loadAnalyzerDefinition = useMemo(() => schemaUrl
        ? (index: number, signal: AbortSignal) => fetchAnalyzerDefinition(schemaUrl, index, signal) : undefined, [schemaUrl]);
    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        void (async () => {
            const data = initial ? initial.data : await fetchSession(base, controller.signal);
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
            const source = data.source === null ? null : sessionURL(data.source, base).href;
            let contentSources: ReadonlyMap<string, string> | undefined;
            if ("contentSources" in data) {
                if (source !== null) throw new Error("The CLI cannot provide ZIP members with a standalone source preview.");
                contentSources = archiveSourceURLs(data.contentSources, base);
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
            let schemaUrl: string | undefined;
            if ("schemaUrl" in data) {
                try {
                    if (result === undefined || typeof data.schemaUrl !== "string" || !data.schemaUrl) {
                        throw new Error("The CLI returned an invalid analyzer definition URL.");
                    }
                    const url = sessionURL(data.schemaUrl, base);
                    if (!url.pathname.endsWith("/")) throw new Error("Expected an analyzer definition route ending in '/'.");
                    schemaUrl = url.href;
                } catch (failure) {
                    warnings.push(`Schema is unavailable: ${failure instanceof Error ? failure.message : String(failure)}`);
                }
            }
            let fieldOrder: ViewerFieldOrder | undefined;
            let fieldOrderUrl: string | undefined;
            if ("fieldOrderUrl" in data) {
                fieldOrder = {};
                try {
                    if (typeof data.fieldOrderUrl !== "string" || !data.fieldOrderUrl) {
                        throw new Error("The CLI returned an invalid field-order URL.");
                    }
                    const url = sessionURL(data.fieldOrderUrl, base);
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
                    const url = sessionURL(data.showLineBreaksUrl, base);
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
            setSession({ source, contentSources, result, labels, fieldOrder, fieldOrderUrl, lineBreaks, schemaUrl, warnings });
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
        });
        return () => controller.abort();
    }, [base, initial]);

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

    return <main className="cli-host" data-cu-theme-mode={theme?.mode ?? "system"}>
        {downloadURL && session && <div className="cli-download-result">
            {reanalyzing && <span role="status">Reanalyzing&hellip; The previous result is still available.</span>}
            {reanalysisError && <span className="cli-file-analysis-error" role="alert">{reanalysisError}</span>}
            <a href={downloadURL} download>Download JSON</a>
        </div>}
        <div className="cli-workspace">
        {error ? <p role="alert">{error}</p> : session ? <>
            {session.warnings.map((warning, index) => <p role="alert" key={index}>{warning}</p>)}
            {orderError && <p role="alert">{orderError}</p>}
            {lineBreaksError && <p role="alert">{lineBreaksError}</p>}
            <span className="cu-visually-hidden" role="status">{orderStatus}</span>
            <ResultViewer source={session.source} result={session.result} labels={session.labels} reconcileSavedOrder
                loadAnalyzerDefinition={loadAnalyzerDefinition} showThemeSetting={showThemeSetting}
                {...(session.contentSources ? { contentSources: session.contentSources } : {})}
                {...(session.lineBreaks ? { markdownLineBreaks: {
                    enabled: session.lineBreaks.enabled, ...(session.lineBreaks.url ? { onChange: changeLineBreaks } : {}),
                } } : {})}
                {...(theme ? { theme } : {})}
                {...(session.fieldOrder === undefined ? {} : { fieldOrder: session.fieldOrder })}
                {...(session.fieldOrderUrl ? { onFieldOrderChange: changeOrder } : {})} />
        </> : <p role="status">Loading source and saved data...</p>}
    </div></main>;
}
