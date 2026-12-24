import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { ResultViewer } from "../src/ContentUnderstandingResultViewer";
import { AnalyzerPicker } from "./AnalyzerPicker";
import type { AnalyzerFilter } from "./AnalyzerPicker";
import { ActionMenu } from "../src/components/ActionMenu";
import { getFileIconName, ViewerIcon } from "../src/components/ViewerIcon";
import { ViewerThemeSetting } from "../src/components/ViewerThemeSetting";
import type { ViewerFieldOrder } from "../src";
import { validateFieldOrder } from "../src/interaction/reviewFields";
import { arrowDirection, canDetectSelectOpen, focusAdjacentNavigationTarget, focusFirstTabStop, focusNavigationTarget, focusPanelOnArrow,
    isUnmodifiedKey, keepDialogTabFocus } from "../src/interaction/keyboardNavigation";
import { isViewerThemeMode, useViewerTheme, ViewerColorSchemeContext } from "../src/interaction/viewerTheme";
import type { ViewerThemeMode, ViewerThemePreference } from "../src/interaction/viewerTheme";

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
    previewUrl?: string;
    apiVersion?: string;
    resultState?: FileResultState;
    analysisAttempt?: AnalysisAttempt;
}

type AnalysisAttempt = { analyzerId: string; token?: string };
type AnalysisAction = "analyze" | "check-analysis";

interface FileResultState {
    analyzerId: string;
    version: number;
    changeToken?: string;
    reanalyzing: boolean;
}

type FileMenuTarget = { fileId: string; anchor: HTMLButtonElement };
type ChangeAnalyzerTarget = FileMenuTarget & {
    fileName: string; analyzerId: string; token: string;
};
type BatchEntry = { kind: "batch"; files: BatchFile[]; analyzers?: string[]; onDemand?: true; fixedAnalyzer?: string;
    apiVersions?: string[]; defaultApiVersion?: string };
type AnalyzerCatalog = { requested: string; apiVersion: string; analyzers: string[] };
type CatalogStatus = { error: string | undefined; retry: () => void };
type VersionChoice = { value: string; versions: readonly string[]; cliDefault: string | undefined; allowDefault: boolean;
    onChange: (version: string) => void };
type SessionEntry = { kind: "document"; data: unknown } | BatchEntry;
type HostedTheme = { mode: ViewerThemeMode; url?: string; error?: string };
type Submission = { status: "submitting" | "accepted"; analyzer: string; token: string | undefined; checking: boolean } |
    { status: "error"; message: string; token: string | undefined };

const analyzerIdPattern = /^[a-zA-Z0-9._-]{1,64}$/;
const attemptTokenPattern = /^[A-Z2-7]{1,128}$/;
const apiVersionPattern = /^\d{4}-\d{2}-\d{2}(?:-preview)?$/;

const isAPIVersion = (value: unknown): value is string => typeof value === "string" && apiVersionPattern.test(value);
const isAnalyzerList = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 &&
    value.every((id: unknown) => typeof id === "string" && analyzerIdPattern.test(id));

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
        if (!isAnalyzerList(data.analyzers)) {
            throw new Error("The CLI returned an invalid analyzer list.");
        }
        analyzers = data.analyzers;
    }
    let apiVersions: string[] | undefined;
    if ("apiVersions" in data) {
        if (!Array.isArray(data.apiVersions) || !data.apiVersions.length || !data.apiVersions.every(isAPIVersion)) {
            throw new Error("The CLI returned an invalid list of API versions.");
        }
        apiVersions = data.apiVersions;
    }
    const defaultApiVersion = "defaultApiVersion" in data ? data.defaultApiVersion : undefined;
    if (defaultApiVersion !== undefined && (!isAPIVersion(defaultApiVersion) || !apiVersions?.includes(defaultApiVersion))) {
        throw new Error("The CLI returned an invalid default API version.");
    }
    const fixedAnalyzer = "fixedAnalyzer" in data ? data.fixedAnalyzer : undefined;
    if (fixedAnalyzer !== undefined &&
        (!onDemand || typeof fixedAnalyzer !== "string" || !analyzerIdPattern.test(fixedAnalyzer) ||
            (!apiVersions && (analyzers?.length !== 1 || analyzers[0] !== fixedAnalyzer)))) {
        throw new Error("The CLI returned an invalid fixed analyzer.");
    }
    const seen = new Set<string>();
    const files = data.files.map((file: unknown): BatchFile => {
        if (!file || typeof file !== "object" ||
            !("id" in file) || typeof file.id !== "string" || !/^[1-9]\d*$/.test(file.id) || seen.has(file.id) ||
            !("name" in file) || typeof file.name !== "string" || !file.name ||
            !("directory" in file) || typeof file.directory !== "string" ||
            ("previewUrl" in file && (typeof file.previewUrl !== "string" || !file.previewUrl)) ||
            ("apiVersion" in file && !isAPIVersion(file.apiVersion)) ||
            !("status" in file) ||
            (file.status !== "ready" && file.status !== "reused" && file.status !== "unavailable" &&
                !(onDemand && (file.status === "failed" || file.status === "unconfirmed")) &&
                ((!onDemand && !analyzers && !apiVersions) || (file.status !== "pending" && file.status !== "analyzing"))) ||
            ((file.status === "unavailable" || file.status === "failed" || file.status === "unconfirmed") &&
                (!("message" in file) || typeof file.message !== "string" || !file.message))) {
            throw new Error("The CLI returned an invalid file in the batch.");
        }
        seen.add(file.id);
        const resultState = onDemand && file.status === "ready" && "resultState" in file ? fileResultState(file.resultState) : undefined;
        const attempt = file.status === "failed" || file.status === "unconfirmed"
            ? parseAnalysisAttempt("analysisAttempt" in file ? file.analysisAttempt : undefined, file.status === "failed") : undefined;
        return { id: file.id, name: file.name, directory: file.directory, status: file.status,
            ...("message" in file && typeof file.message === "string" ? { message: file.message } : {}),
            ...("previewUrl" in file && typeof file.previewUrl === "string" ? { previewUrl: file.previewUrl } : {}),
            ...("apiVersion" in file && isAPIVersion(file.apiVersion) ? { apiVersion: file.apiVersion } : {}),
            ...(resultState ? { resultState } : {}),
            ...(attempt ? { analysisAttempt: attempt } : {}) };
    });
    return { kind: "batch", files, ...(analyzers ? { analyzers } : {}), ...(onDemand ? { onDemand: true } : {}),
        ...(apiVersions ? { apiVersions } : {}), ...(defaultApiVersion ? { defaultApiVersion } : {}),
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
    return { analyzerId: data.analyzerId, version: data.version, ...(token ? { changeToken: token } : {}),
        reanalyzing: "reanalyzing" in data && data.reanalyzing === true };
}

async function requestFileAnalysis(url: URL, analyzer: string, token?: string, apiVersion?: string): Promise<void> {
    if (apiVersion) url.searchParams.set("api-version", apiVersion);
    const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "If-Match": JSON.stringify(token) } : {}) },
        body: JSON.stringify(analyzer), credentials: "same-origin", cache: "no-store", redirect: "error",
    });
    if (response.status !== 202) {
        const detail = response.headers.get("Content-Type")?.startsWith("text/plain") ? (await response.text()).trim() : "";
        throw new Error(detail || `Analysis could not be started (${response.status}).`);
    }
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
    const [{ files, analyzers: legacyAnalyzers, fixedAnalyzer, apiVersions, defaultApiVersion }, setBatch] = useState(initial);
    const onDemand = initial.onDemand === true;
    const [activeId, setActiveId] = useState(() => (files.find(fileIsViewable) ?? files[0])?.id);
    const [submissions, setSubmissions] = useState<Record<string, Submission>>({});
    const [disconnected, setDisconnected] = useState(false);
    const workspace = useRef<HTMLDivElement>(null);
    const disconnectedNotice = useRef<HTMLParagraphElement>(null);
    const focusBeforeDisconnect = useRef<Element | null>(null);
    const analysisCard = useRef<HTMLDivElement>(null);
    const analysisActions = useRef<HTMLDivElement>(null);
    const sourceEntry = useRef<HTMLElement>(null);
    const resultsEntry = useRef<HTMLElement>(null);
    const filesOrigin = useRef<HTMLButtonElement | HTMLInputElement>(null);
    const attachSourceEntry = useCallback((element: HTMLElement | null): void => { sourceEntry.current = element; }, []);
    const pendingResultsFocus = useRef<string | null>(null);
    const [requestedVersion, setRequestedVersion] = useState(initial.defaultApiVersion ?? "");
    const [cliDefault, setCLIDefault] = useState<string>();
    const [loadedCatalog, setLoadedCatalog] = useState<AnalyzerCatalog>();
    const [catalogError, setCatalogError] = useState<string>();
    const [catalogAttempt, setCatalogAttempt] = useState(0);
    const [includeCustom, setIncludeCustom] = useState(true);
    const analyzerFilter = { includeCustom, onIncludeCustomChange: setIncludeCustom };
    const [adding, setAdding] = useState(false);
    const [addError, setAddError] = useState<string>();
    const [fileMenu, setFileMenu] = useState<FileMenuTarget>();
    const [analyzerChange, setAnalyzerChange] = useState<ChangeAnalyzerTarget>();
    const inFlight = useRef(new Set<string>());
    const addingFiles = useRef(false);
    const picker = useRef<HTMLInputElement>(null);
    const addFilesButton = useRef<HTMLButtonElement>(null);
    const chooseFilesButton = useRef<HTMLButtonElement>(null);
    const fileListToggle = useRef<HTMLButtonElement>(null);
    const [collapsed, setCollapsed] = useState(false);
    const [showAPIVersion, setShowAPIVersion] = useState(false);
    const [query, setQuery] = useState("");
    const [fileScroll, setFileScroll] = useState<"fits" | "more" | "end">("fits");
    const fileList = useRef<HTMLUListElement>(null);
    const fileScrollSlot = useRef<HTMLDivElement>(null);
    const mode = theme?.mode ?? "system";
    const active = files.find(file => file.id === activeId) ?? files[0];
    const documentId = active?.id;
    const documentBase = useMemo(() => documentId ? new URL(`documents/${documentId}/`, base) : undefined, [documentId, base]);
    const attachResultsEntry = useCallback((element: HTMLElement | null): void => {
        resultsEntry.current = element;
        if (!element || pendingResultsFocus.current !== documentId) return;
        pendingResultsFocus.current = null;
        if (element.ownerDocument.activeElement === element.ownerDocument.body) element.focus();
    }, [documentId]);
    const available = files.filter(fileIsViewable).length;
    const versioned = apiVersions !== undefined;
    const catalog = loadedCatalog?.requested === requestedVersion ? loadedCatalog : undefined;
    const analyzers = fixedAnalyzer ? [fixedAnalyzer] : versioned ? catalog?.analyzers : legacyAnalyzers;
    const selectedVersion = fixedAnalyzer ? requestedVersion : catalog?.apiVersion;
    const interactive = onDemand || versioned || analyzers !== undefined;
    const needsCatalog = !analyzers && (versioned
        ? active?.status === "pending" || active?.status === "failed" || analyzerChange !== undefined
        : onDemand && active?.status === "pending");
    const versionChoice: VersionChoice | undefined = apiVersions && {
        value: requestedVersion, versions: apiVersions, cliDefault, allowDefault: !defaultApiVersion,
        onChange: version => { setCatalogError(undefined); setRequestedVersion(version); },
    };
    const catalogStatus: CatalogStatus | undefined = needsCatalog && !disconnected ? {
        error: catalogError,
        retry: () => { setCatalogError(undefined); setCatalogAttempt(current => current + 1); },
    } : undefined;
    const filter = query.trim().toLowerCase().replaceAll("\\", "/");
    const shown = !collapsed && filter ? files.filter(file => `${file.directory}/${file.name}`.toLowerCase().includes(filter)) : files;
    const canChangeAnalyzer = (file: BatchFile) => onDemand && !disconnected && !!file.resultState?.changeToken &&
        (versioned || !!analyzers?.some(id => id !== file.resultState?.analyzerId));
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
    }, [collapsed, files.length, filter, showAPIVersion, updateFileScroll]);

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
                if (next.files.length && chooseFilesButton.current?.matches(":focus-visible")) {
                    addFilesButton.current?.focus({ preventScroll: true });
                }
                const actions = analysisActions.current;
                if (actions && actions.ownerDocument.activeElement === actions &&
                    next.files.some(file => file.id === actions.dataset.analysisFile && fileIsViewable(file))) {
                    pendingResultsFocus.current = actions.dataset.analysisFile ?? null;
                }
                setBatch(next);
                if (next.onDemand || next.analyzers || (next.apiVersions &&
                    next.files.some(file => file.status === "pending" || file.status === "analyzing"))) {
                    timer = setTimeout(() => { void refresh(); }, 700);
                }
            } catch (failure) {
                if (!controller.signal.aborted) {
                    console.error("Could not refresh the Viewer session.", failure);
                    const focus = workspace.current?.ownerDocument.activeElement;
                    if (focus?.matches(":focus-visible") && workspace.current?.contains(focus)) {
                        focusBeforeDisconnect.current = focus;
                    }
                    setDisconnected(true);
                }
            }
        };
        timer = setTimeout(() => { void refresh(); }, 700);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [base, interactive, onDemand]);

    useLayoutEffect(() => {
        if (!disconnected) return;
        const previous = focusBeforeDisconnect.current;
        focusBeforeDisconnect.current = null;
        const notice = disconnectedNotice.current;
        if (!notice || !previous || (previous.isConnected && !previous.matches(":disabled"))) return;
        const document = notice.ownerDocument;
        if (document.activeElement === previous || document.activeElement === document.body) notice.focus();
    }, [disconnected]);

    useEffect(() => {
        if (!needsCatalog || disconnected) return;
        const controller = new AbortController();
        void (async () => {
            const url = new URL("analyzers", base);
            if (versioned && requestedVersion) url.searchParams.set("api-version", requestedVersion);
            const response = await fetch(url, {
                signal: controller.signal, credentials: "same-origin", cache: "no-store", redirect: "error",
            });
            if (!response.ok) throw new Error((await response.text()).trim() || "Could not load analyzers.");
            if (!versioned) return;
            const data: unknown = await response.json();
            if (!data || typeof data !== "object" || !("apiVersion" in data) || !isAPIVersion(data.apiVersion) ||
                (requestedVersion && data.apiVersion !== requestedVersion) ||
                !("analyzers" in data) || !isAnalyzerList(data.analyzers)) {
                throw new Error("The CLI returned an invalid catalog for this API version.");
            }
            if (controller.signal.aborted) return;
            if (!requestedVersion) setCLIDefault(data.apiVersion);
            setLoadedCatalog({ requested: requestedVersion, apiVersion: data.apiVersion, analyzers: data.analyzers });
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                setCatalogError(failure instanceof Error ? failure.message : String(failure));
            }
        });
        return () => controller.abort();
    }, [base, needsCatalog, disconnected, catalogAttempt, requestedVersion, versioned]);

    const addFiles = (selected: File[]) => {
        if (!selected.length || addingFiles.current || disconnected) return;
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

    const submit = (action: AnalysisAction, analyzer: string, trigger: Element | null) => {
        const checking = action === "check-analysis";
        if (!active || !documentBase || (!checking && !analyzers?.includes(analyzer)) || inFlight.current.has(active.id) ||
            currentSubmission(active, submissions[active.id])?.status === "accepted" || disconnected) return;
        const token = active.analysisAttempt?.token;
        const allowed = checking ? active.status === "unconfirmed" && token && analyzer === active.analysisAttempt?.analyzerId :
            active.status === "pending" || (active.status === "failed" && token);
        if (!allowed) return;
        const id = active.id;
        inFlight.current.add(id);
        if (trigger?.matches(":focus-visible")) analysisActions.current?.focus();
        const attempt = { analyzer, token, checking };
        setSubmissions(current => ({ ...current, [id]: { ...attempt, status: "submitting" } }));
        void requestFileAnalysis(new URL(action, documentBase), analyzer, token, checking ? undefined : selectedVersion).then(() => {
            setSubmissions(current => ({ ...current, [id]: { ...attempt, status: "accepted" } }));
        }).catch((failure: unknown) => {
            const message = failure instanceof Error ? failure.message : String(failure);
            setSubmissions(current => ({ ...current, [id]: { status: "error", message, token } }));
        }).finally(() => { inFlight.current.delete(id); });
    };

    const chooseFiles = () => {
        if (!addingFiles.current && !disconnected) picker.current?.click();
    };
    const focusFiles = (): boolean =>
        (filesOrigin.current?.isConnected === true && focusNavigationTarget(filesOrigin.current)) ||
        focusNavigationTarget(fileList.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]')) ||
        focusNavigationTarget(fileListToggle.current);
    const intakeDisabled = adding || disconnected;
    return <div ref={workspace} className="cli-batch" data-collapsed={collapsed} data-cu-theme-mode={mode}
        onFocusCapture={() => { pendingResultsFocus.current = null; }}
        onKeyDown={event => {
            const atSource = event.target === sourceEntry.current;
            const atAnalysis = event.target === analysisCard.current || event.target === analysisActions.current;
            const atResults = event.target === resultsEntry.current;
            const atNotice = event.target === disconnectedNotice.current;
            const action = event.target instanceof HTMLButtonElement && !event.target.closest('dialog, [role="dialog"]') &&
                analysisCard.current?.contains(event.target) ? event.target : null;
            if (isUnmodifiedKey(event, "ArrowLeft")) {
                if ((event.target === chooseFilesButton.current && (focusNavigationTarget(addFilesButton.current) || focusFiles())) ||
                    ((atSource || atNotice) && focusFiles()) ||
                    ((atAnalysis || atResults || action) &&
                    (focusNavigationTarget(sourceEntry.current) || focusFiles()))) event.preventDefault();
            } else if (atSource && isUnmodifiedKey(event, "ArrowRight") && focusNavigationTarget(analysisCard.current)) {
                event.preventDefault();
            } else if (action && isUnmodifiedKey(event, "ArrowUp") &&
                (focusNavigationTarget(analysisCard.current?.querySelector<HTMLButtonElement>(".cli-analyzer-trigger")) ||
                    focusNavigationTarget(analysisCard.current?.querySelector<HTMLSelectElement>("select")) ||
                    focusNavigationTarget(analysisCard.current))) {
                event.preventDefault();
            } else if (atNotice && isUnmodifiedKey(event, "ArrowDown") &&
                (focusNavigationTarget(sourceEntry.current) || focusNavigationTarget(resultsEntry.current))) {
                event.preventDefault();
            } else if ((atSource || atAnalysis) && isUnmodifiedKey(event, "ArrowDown") &&
                focusFirstTabStop(atSource ? sourceEntry.current :
                    event.target === analysisActions.current ? analysisActions.current : analysisCard.current)) event.preventDefault();
        }}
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
        <aside className="cli-files" aria-label="Batch files" onKeyDown={event => {
            const target = event.target;
            if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target) ||
                target.closest('dialog, [role="dialog"], [role="menu"]')) return;
            if (isUnmodifiedKey(event, "ArrowRight") &&
                (target instanceof HTMLButtonElement || (target instanceof HTMLInputElement && target.type === "checkbox")) &&
                (focusNavigationTarget(sourceEntry.current) || focusNavigationTarget(analysisCard.current) ||
                    focusNavigationTarget(resultsEntry.current) || focusNavigationTarget(chooseFilesButton.current) ||
                    focusNavigationTarget(disconnectedNotice.current))) {
                filesOrigin.current = target;
                event.preventDefault();
                return;
            }
            if (target.matches("[data-file-row]") && (isUnmodifiedKey(event, "Home") || isUnmodifiedKey(event, "End"))) {
                const rows = fileList.current?.querySelectorAll<HTMLButtonElement>("[data-file-row]");
                if (rows?.length && focusNavigationTarget(rows[event.key === "Home" ? 0 : rows.length - 1])) event.preventDefault();
                return;
            }
            const direction = arrowDirection(event, "vertical");
            if (!direction || (target instanceof HTMLInputElement && target.type === "search" && target.value)) return;
            const controls = event.currentTarget.querySelectorAll<HTMLElement>("[data-file-navigation], [data-file-row], .cu-theme-trigger");
            if (focusAdjacentNavigationTarget(controls, target, direction)) event.preventDefault();
        }}>
            <div className="cli-files-header">
                {!collapsed && <h1>Files</h1>}
                <button ref={fileListToggle} type="button" data-file-navigation="" title={collapsed ? "Expand file list" : "Collapse file list"}
                    aria-label={collapsed ? "Expand file list" : "Collapse file list"}
                    aria-keyshortcuts="ArrowRight ArrowDown"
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
                    <button ref={addFilesButton} type="button" data-file-navigation="" className="cli-files-add" aria-label="Add files" title="Add files"
                        aria-keyshortcuts="ArrowRight ArrowUp ArrowDown"
                        disabled={disconnected} aria-disabled={adding || undefined} onClick={chooseFiles}>
                        <ViewerIcon name="plus" />{!collapsed && (adding ? "Adding files..." : "Add files")}
                    </button>
                </>}
                <label className="cli-files-search" hidden={collapsed || !files.length}>
                    <ViewerIcon name="search" />
                    <input type="search" data-file-navigation="" aria-label="Search files" aria-controls="cli-batch-results"
                        aria-keyshortcuts={!query ? "ArrowUp ArrowDown" : undefined}
                        placeholder="File name or folder" value={query} onChange={event => {
                            setQuery(event.currentTarget.value);
                            if (fileList.current) fileList.current.scrollTop = 0;
                        }} />
                </label>
                <p role="status" hidden={collapsed || !files.length}>
                    {filter ? `${shown.length} of ${files.length} matched` : `${available} of ${files.length} viewable`}
                </p>
                <label className="cli-files-versions" hidden={collapsed || !files.length}>
                    <input type="checkbox" data-file-navigation="" aria-keyshortcuts="ArrowRight ArrowUp ArrowDown"
                        checked={showAPIVersion} onChange={event => setShowAPIVersion(event.currentTarget.checked)} />
                    Show API version
                </label>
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
                        const showVersion = showAPIVersion && !collapsed;
                        return <li key={file.id} className={showMore ? "cli-file-row" : undefined}>
                            <button type="button" data-file-row="" aria-current={documentId === file.id ? "true" : undefined}
                                aria-keyshortcuts="ArrowRight ArrowUp ArrowDown Home End"
                                aria-label={[fileLabel, reused ? "Reused result" : status, showVersion ?
                                    `API version: ${file.apiVersion ?? "not recorded"}` : ""].filter(Boolean).join(", ")}
                                title={tooltipDirectory ? `${tooltipDirectory} / ${file.name}` : file.name}
                                aria-haspopup={hasMenu ? "menu" : undefined}
                                aria-expanded={hasMenu ? menuOpen : undefined}
                                onContextMenu={hasMenu ? event => {
                                    event.preventDefault();
                                    setFileMenu({ fileId: file.id, anchor: event.currentTarget });
                                } : undefined}
                                onKeyDown={event => {
                                    if (hasMenu && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
                                        event.preventDefault();
                                        setFileMenu({ fileId: file.id, anchor: event.currentTarget });
                                    }
                                }}
                                onClick={() => {
                                    if (documentId !== file.id) {
                                        pendingResultsFocus.current = null;
                                        filesOrigin.current = null;
                                    }
                                    setFileMenu(undefined);
                                    setActiveId(file.id);
                                }}>
                                <span className="cu-contents-entry-icon" data-icon={fileIcon} aria-hidden="true"><ViewerIcon name={fileIcon} /></span>
                                {!collapsed && <span className="cli-file-label"><strong>{file.name}</strong>
                                    {showVersion && <small title={`API version: ${file.apiVersion ?? "not recorded"}`}>
                                        {file.apiVersion ?? "\u2014"}
                                    </small>}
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
                                aria-keyshortcuts="ArrowUp ArrowDown ArrowRight"
                                onKeyDown={event => {
                                    if (!arrowDirection(event, "vertical")) return;
                                    event.preventDefault();
                                    setFileMenu({ fileId: file.id, anchor: event.currentTarget });
                                }}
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
                <ViewerThemeSetting preference={theme} />
            </footer>}
        </aside>
        <div className="cli-batch-main">
            {disconnected && <p ref={disconnectedNotice} className="cli-session-disconnected" role="alert" tabIndex={-1}
                aria-keyshortcuts="ArrowLeft ArrowDown">
                Viewer disconnected. Reopen it from the CLI.
            </p>}
            {!active || !documentBase ? <main className="cli-host" data-cu-theme-mode={mode}>
                <div className="cli-workspace cli-on-demand-empty">
                    <section aria-labelledby="cli-add-files-title">
                        <ViewerIcon name="file" />
                        <h2 id="cli-add-files-title">Add files to get started</h2>
                        <p>Choose files or drop them here. Files stay on this computer until you select Analyze file.</p>
                        <button ref={chooseFilesButton} type="button" disabled={disconnected}
                            aria-disabled={adding || undefined} aria-keyshortcuts="ArrowLeft" onClick={chooseFiles}>Choose files</button>
                    </section>
                </div>
            </main>
                : fileIsViewable(active) ? <DocumentViewer key={`${active.id}:${active.resultState?.version ?? 0}`}
                    base={documentBase} theme={{ mode }} showThemeSetting={false}
                    sourceEntryRef={attachSourceEntry} resultsEntryRef={attachResultsEntry}
                    {...(onDemand ? { downloadURL: new URL("result.json", documentBase).href,
                        reanalyzing: active.resultState?.reanalyzing === true,
                        ...(active.message ? { reanalysisError: active.message } : {}),
                    } : {})} />
                : <main className="cli-host" data-cu-theme-mode={mode}>
                    {active.status === "unavailable"
                        ? <div className="cli-workspace"><p role="alert">{active.name}: {active.message}</p></div>
                        : <PendingFileViewer base={documentBase} previewUrl={active.previewUrl} mode={mode} sourceEntryRef={attachSourceEntry}>
                            <FileAnalysis key={active.id} file={active} analyzers={analyzers ?? []}
                                submission={currentSubmission(active, submissions[active.id])} disabled={disconnected} onSubmit={submit}
                                cardRef={analysisCard} actionsRef={analysisActions}
                                fixedAnalyzer={fixedAnalyzer} filter={analyzerFilter} versionChoice={versionChoice} catalog={catalogStatus} />
                        </PendingFileViewer>}
                </main>}
        </div>
        {fileMenu && menuFile && <FileResultMenu anchor={fileMenu.anchor} mode={mode}
            onClose={restore => {
                if (restore) fileMenu.anchor.focus({ preventScroll: true });
                setFileMenu(undefined);
            }} onChange={() => {
                const result = menuFile.resultState;
                if (result?.changeToken) setAnalyzerChange({ ...fileMenu, fileName: menuFile.name,
                    analyzerId: result.analyzerId, token: result.changeToken,
                });
            }} />}
        {analyzerChange && <ChangeAnalyzerDialog target={analyzerChange} base={base}
            analyzers={(analyzers ?? []).filter(id => id !== analyzerChange.analyzerId)}
            filter={analyzerFilter} versionChoice={versionChoice} apiVersion={selectedVersion} catalog={catalogStatus}
            disabled={disconnected} onClose={() => setAnalyzerChange(undefined)} />}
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

function ChangeAnalyzerDialog({ target, base, analyzers, filter, versionChoice, apiVersion, catalog, disabled, onClose }: {
    target: ChangeAnalyzerTarget; base: URL; analyzers: string[]; filter: AnalyzerFilter;
    versionChoice: VersionChoice | undefined; apiVersion: string | undefined; catalog: CatalogStatus | undefined;
    disabled: boolean; onClose: () => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const analyzerButton = useRef<HTMLButtonElement>(null);
    const inFlight = useRef(false);
    const [choice, setChoice] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string>();
    const selected = analyzers.includes(choice) ? choice : "";
    useEffect(() => {
        if (!catalog && choice && !selected) setChoice("");
    }, [catalog, choice, selected]);
    useLayoutEffect(() => {
        const element = dialog.current;
        if (!element) return;
        element.showModal();
        return () => {
            if (element.open) element.close();
            if (target.anchor.isConnected) target.anchor.focus({ preventScroll: true });
        };
    }, [target.anchor]);
    return <dialog ref={dialog} className="cli-file-analysis-card cli-change-analyzer" aria-labelledby="cli-change-analyzer-title"
        aria-describedby="cli-change-analyzer-note" onKeyDown={event => {
            keepDialogTabFocus(event);
            focusPanelOnArrow(event);
        }} onCancel={event => {
            event.preventDefault();
            if (!inFlight.current) onClose();
        }}>
        <h2 id="cli-change-analyzer-title">Change analyzer</h2>
        <p><strong>{target.fileName}</strong><br />Current analyzer: {target.analyzerId}</p>
        <p id="cli-change-analyzer-note">Running another analysis may incur Azure charges. The current result stays available until a new one is ready.</p>
        <form onSubmit={event => {
            event.preventDefault();
            if (!selected || disabled || catalog || inFlight.current) return;
            inFlight.current = true;
            setSubmitting(true);
            setError(undefined);
            void requestFileAnalysis(new URL(`documents/${target.fileId}/reanalyze`, base), selected, target.token, apiVersion)
                .then(onClose).catch((failure: unknown) => {
                    inFlight.current = false;
                    setSubmitting(false);
                    setError(failure instanceof Error ? failure.message : String(failure));
                });
        }}>
            {versionChoice && <APIVersionPicker id="cli-change-api-version" choice={versionChoice} disabled={disabled || submitting} />}
            <label htmlFor="cli-change-analyzer-select">New analyzer</label>
            <AnalyzerPicker id="cli-change-analyzer-select" analyzers={analyzers} value={selected}
                filter={filter} buttonRef={analyzerButton} disabled={disabled || submitting || !!catalog} onChange={setChoice} />
            <AnalyzerCatalogNotice catalog={catalog} analyzerButton={analyzerButton} disabled={disabled} />
            {error && <p className="cli-file-analysis-error" role="alert">{error}</p>}
            <div className="cli-file-analysis-actions">
                <button type="button" className="cli-change-analyzer-cancel" disabled={submitting} onClick={onClose}>Cancel</button>
                <button type="submit" disabled={!selected || disabled || submitting || !!catalog}>
                    {submitting ? "Submitting..." : "Reanalyze file"}
                </button>
            </div>
        </form>
    </dialog>;
}

function PendingFileViewer({ base, previewUrl, mode, children, sourceEntryRef }: {
    base: URL; previewUrl: string | undefined; mode: ViewerThemeMode; children: ReactNode;
    sourceEntryRef: (entry: HTMLElement | null) => void;
}) {
    let source: string | undefined;
    let error: string | undefined;
    if (previewUrl) {
        try {
            source = sessionURL(previewUrl, base).href;
        } catch (failure) {
            error = failure instanceof Error ? failure.message : String(failure);
        }
    }
    if (source) return <ResultViewer key={source} source={source} result={undefined} theme={{ mode }} showThemeSetting={false}
        sourceEntryRef={sourceEntryRef} pendingAnalysis={children} />;

    return <div className="cli-file-analysis">
        <section className="cli-file-analysis-source" aria-label="Source document" ref={sourceEntryRef}
            tabIndex={-1} aria-keyshortcuts="ArrowLeft ArrowRight ArrowDown">
            <div className="cli-file-analysis-fallback">
                <p className={error ? "cli-file-analysis-error" : "cli-file-analysis-hint"} role={error ? "alert" : "status"}>
                    Source preview unavailable.{error && ` ${error}`}
                </p>
                {children}
            </div>
        </section>
        <section className="cli-file-analysis-result" aria-label="Extraction results">
            <p>Results will appear here after analysis.</p>
        </section>
    </div>;
}

function APIVersionPicker({ id, choice, disabled }: { id: string; choice: VersionChoice; disabled: boolean }) {
    const canDetectOpen = canDetectSelectOpen();
    return <>
        <label htmlFor={id}>API version</label>
        <select id={id} className="cli-api-version-select" value={choice.value}
            disabled={disabled || (!choice.allowDefault && choice.versions.length === 1)}
            aria-description={canDetectOpen ? "With the list closed, press Down at the last version to move to the next control." : undefined}
            onKeyDown={event => {
                const picker = event.currentTarget;
                if (!canDetectOpen || !isUnmodifiedKey(event, "ArrowDown") || picker.matches(":open") ||
                    picker.selectedIndex < 0 || picker.selectedIndex !== picker.options.length - 1) return;
                const controls = [...(picker.form?.querySelectorAll<HTMLSelectElement | HTMLButtonElement>("select, button") ?? [])]
                    .filter(control => control.tabIndex >= 0);
                if (focusAdjacentNavigationTarget(controls, picker, 1)) event.preventDefault();
            }}
            onChange={event => choice.onChange(event.currentTarget.value)}>
            {choice.allowDefault && <option value="">{choice.cliDefault ? `CLI default (${choice.cliDefault})` : "CLI default"}</option>}
            {choice.versions.map(version => <option key={version} value={version}>{version}</option>)}
        </select>
    </>;
}

function AnalyzerCatalogNotice({ catalog, analyzerButton, disabled }: {
    catalog: CatalogStatus | undefined; analyzerButton: RefObject<HTMLButtonElement | null>; disabled: boolean;
}) {
    const retryButton = useRef<HTMLButtonElement>(null);
    const [retrying, setRetrying] = useState(false);
    useLayoutEffect(() => {
        if (catalog || !retrying) return;
        const retry = retryButton.current;
        if (retry && retry.ownerDocument.activeElement === retry && retry.matches(":focus-visible")) {
            analyzerButton.current?.focus({ preventScroll: true });
        }
        setRetrying(false);
    }, [catalog, retrying, analyzerButton]);
    if (disabled) return null;
    return <>
        {catalog?.error ? <p className="cli-file-analysis-error" role="alert">{catalog.error}</p> :
            catalog && <p className="cli-file-analysis-hint" role="status">Loading analyzers...</p>}
        {(catalog?.error || retrying) && <button ref={retryButton} type="button" aria-disabled={!catalog?.error || undefined}
            onClick={() => {
                if (!catalog?.error) return;
                setRetrying(true);
                catalog.retry();
            }}>Retry analyzer list</button>}
    </>;
}

function FileAnalysis({ file, analyzers, submission, disabled, onSubmit, fixedAnalyzer, filter, versionChoice, catalog, cardRef, actionsRef }: {
    file: BatchFile; analyzers: string[]; submission: Submission | undefined; disabled: boolean;
    onSubmit: (action: AnalysisAction, analyzer: string, trigger: Element | null) => void;
    filter: AnalyzerFilter;
    cardRef: RefObject<HTMLDivElement | null>; actionsRef: RefObject<HTMLDivElement | null>;
    fixedAnalyzer: string | undefined; versionChoice: VersionChoice | undefined; catalog: CatalogStatus | undefined;
}) {
    const [choice, setChoice] = useState<string>();
    const analyzerButton = useRef<HTMLButtonElement>(null);
    const analyzing = file.status === "analyzing" || submission?.status === "accepted";
    const submitting = submission?.status === "submitting";
    const checking = submission && submission.status !== "error" && submission.checking;
    const failed = file.status === "failed";
    const unconfirmed = file.status === "unconfirmed";
    const attempt = file.analysisAttempt;
    const draft = choice ?? attempt?.analyzerId ?? "";
    const selected = analyzing ? (submission?.status === "accepted" ? submission.analyzer : "")
        : fixedAnalyzer ?? (analyzers.includes(draft) ? draft : "");
    useEffect(() => {
        if (!analyzing && !catalog && choice && !analyzers.includes(choice)) setChoice(undefined);
    }, [analyzers, analyzing, catalog, choice]);
    const fileIcon = getFileIconName(file.name);
    const statusText = checking ? "Checking analysis status..." : analyzing ? "Analysis in progress"
        : failed ? "Analysis failed" : unconfirmed ? "Analysis status unknown" : undefined;

    return <div ref={cardRef} className="cli-file-analysis-card" role="group" aria-label="Analysis options"
        tabIndex={-1} aria-keyshortcuts="ArrowLeft">
        <header className="cli-file-analysis-identity">
            <span className="cu-contents-entry-icon" data-icon={fileIcon} aria-hidden="true"><ViewerIcon name={fileIcon} /></span>
            <div>
                <h2>{file.name}</h2>
                {statusText && <p>{statusText}</p>}
            </div>
        </header>
        <form className={unconfirmed ? "cli-file-analysis-recovery" : undefined} onSubmit={event => {
            event.preventDefault();
            if (!unconfirmed && selected && !catalog && !disabled && !submitting && !analyzing) {
                const focused = event.currentTarget.ownerDocument.activeElement;
                onSubmit("analyze", selected, event.currentTarget.contains(focused) ? focused : null);
            }
        }}>
            {unconfirmed ? <>
                <p className="cli-file-analysis-error" role="alert">{file.message}</p>
                <p className="cli-file-analysis-hint">{attempt?.token
                    ? "Check the original Azure operation without submitting the file again."
                    : "No original operation is available to check. The request might already have run, so Viewer will not resubmit it."}</p>
            </> : <>
                {failed && <p className="cli-file-analysis-error" role="alert">{file.message}</p>}
                {versionChoice && !analyzing && <APIVersionPicker id="cli-file-api-version" choice={versionChoice}
                    disabled={disabled || submitting} />}
                <label htmlFor="cli-file-analyzer">Analyzer</label>
                <AnalyzerPicker id="cli-file-analyzer" analyzers={analyzers} value={selected} filter={filter}
                    buttonRef={analyzerButton} disabled={disabled || submitting || analyzing || !!fixedAnalyzer || !!catalog}
                    placeholder={analyzing ? "Analysis started" : "Choose an analyzer"} onChange={setChoice} />
                <AnalyzerCatalogNotice catalog={catalog} analyzerButton={analyzerButton} disabled={disabled} />
            </>}
            {!analyzing && submission?.status === "error" &&
                <p className="cli-file-analysis-error" role="alert">{submission.message}</p>}
            {failed && <p id="cli-retry-analysis-note" className="cli-file-analysis-hint">
                Retrying starts another analysis and may incur Azure charges.
            </p>}
            <div ref={actionsRef} className="cli-file-analysis-actions" role="group" aria-label="Analysis actions"
                tabIndex={-1} aria-keyshortcuts="ArrowLeft" data-analysis-file={file.id}>
                <span role="status">{analyzing || submitting
                    ? checking ? "Checking status\u2026" : submitting ? "Submitting\u2026" : "Analyzing\u2026" : null}</span>
                {unconfirmed ? attempt?.token && <button type="button" disabled={disabled || analyzing || submitting}
                    aria-keyshortcuts="ArrowUp ArrowLeft"
                    onClick={event => onSubmit("check-analysis", attempt.analyzerId, event.currentTarget)}>Check analysis status</button>
                    : !analyzing && <button type="submit" disabled={disabled || !selected || submitting || !!catalog}
                        aria-keyshortcuts="ArrowUp ArrowLeft"
                        aria-describedby={failed ? "cli-retry-analysis-note" : undefined}>
                        {submitting ? "Submitting..." : failed ? "Retry analysis" : "Analyze file"}
                    </button>}
            </div>
        </form>
    </div>;
}

function DocumentViewer({ base, initial, theme, showThemeSetting = true, downloadURL, reanalyzing, reanalysisError,
    resultsEntryRef, sourceEntryRef }: {
    base: URL; initial?: { data: unknown }; theme: ViewerThemePreference | undefined; showThemeSetting?: boolean;
    downloadURL?: string; reanalyzing?: boolean; reanalysisError?: string;
    resultsEntryRef?: (entry: HTMLElement | null) => void;
    sourceEntryRef?: (entry: HTMLElement | null) => void;
}) {
    const [session, setSession] = useState<ViewerSession>();
    const [error, setError] = useState<string>();
    const [orderError, setOrderError] = useState<string>();
    const [orderStatus, setOrderStatus] = useState("");
    const [lineBreaksError, setLineBreaksError] = useState<string>();
    const loadingEntry = useRef<HTMLParagraphElement>(null);
    const transferLoadingFocus = useRef(false);
    const attachLoadingEntry = useCallback((element: HTMLParagraphElement | null): void => {
        loadingEntry.current = element;
        resultsEntryRef?.(element);
    }, [resultsEntryRef]);
    const attachResult = useCallback((element: HTMLElement | null): void => {
        resultsEntryRef?.(element);
        if (!element || !transferLoadingFocus.current) return;
        transferLoadingFocus.current = false;
        if (element.ownerDocument.activeElement === element.ownerDocument.body) element.focus();
    }, [resultsEntryRef]);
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
            transferLoadingFocus.current = loadingEntry.current?.matches(":focus") ?? false;
            setSession({ source, contentSources, result, labels, fieldOrder, fieldOrderUrl, lineBreaks, schemaUrl, warnings });
        })().catch((failure: unknown) => {
            if (!controller.signal.aborted) {
                transferLoadingFocus.current = loadingEntry.current?.matches(":focus") ?? false;
                setError(failure instanceof Error ? failure.message : String(failure));
            }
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
        {error ? <p role="alert" ref={attachResult} tabIndex={resultsEntryRef ? -1 : undefined}
            className={resultsEntryRef ? "cli-document-entry" : undefined}>{error}</p> : session ? <>
            {session.warnings.map((warning, index) => <p role="alert" key={index}>{warning}</p>)}
            {orderError && <p role="alert">{orderError}</p>}
            {lineBreaksError && <p role="alert">{lineBreaksError}</p>}
            <span className="cu-visually-hidden" role="status">{orderStatus}</span>
            <ResultViewer source={session.source} result={session.result} labels={session.labels} reconcileSavedOrder
                loadAnalyzerDefinition={loadAnalyzerDefinition} showThemeSetting={showThemeSetting}
                sourceEntryRef={sourceEntryRef}
                resultsEntryRef={resultsEntryRef ? attachResult : undefined}
                {...(session.contentSources ? { contentSources: session.contentSources } : {})}
                {...(session.lineBreaks ? { markdownLineBreaks: {
                    enabled: session.lineBreaks.enabled, ...(session.lineBreaks.url ? { onChange: changeLineBreaks } : {}),
                } } : {})}
                {...(theme ? { theme } : {})}
                {...(session.fieldOrder === undefined ? {} : { fieldOrder: session.fieldOrder })}
                {...(session.fieldOrderUrl ? { onFieldOrderChange: changeOrder } : {})} />
        </> : <p role="status" ref={attachLoadingEntry} tabIndex={resultsEntryRef ? -1 : undefined}
            className={resultsEntryRef ? "cli-document-entry" : undefined}>Loading source and saved data...</p>}
    </div></main>;
}
