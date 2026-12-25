import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { ViewerIcon } from "../src/components/ViewerIcon";
import { arrowDirection, focusAdjacentNavigationTarget, isUnmodifiedKey } from "../src/interaction/keyboardNavigation";
import { usePanelDismiss } from "../src/interaction/usePanelDismiss";

export type VersionChoice = { value: string; versions: readonly string[]; cliDefault: string | undefined; allowDefault: boolean;
    onChange: (version: string) => void };

type VersionOption = { value: string; label: string };

function usePickerPosition(anchor: HTMLButtonElement, panel: RefObject<HTMLDivElement | null>) {
    const [position, setPosition] = useState<CSSProperties>();
    useLayoutEffect(() => {
        const document = anchor.ownerDocument;
        const viewport = document.defaultView;
        if (!viewport) return;
        const positionPanel = (event?: Event): void => {
            if (event?.target instanceof Node && panel.current?.contains(event.target)) return;
            const bounds = anchor.getBoundingClientRect();
            const margin = 8, gap = 6, height = 300;
            const above = bounds.top - margin - gap;
            const below = viewport.innerHeight - bounds.bottom - margin - gap;
            const opensBelow = below >= height || below >= above;
            const width = Math.min(Math.max(280, bounds.width), viewport.innerWidth - 2 * margin);
            setPosition({
                width, left: Math.max(margin, Math.min(bounds.left, viewport.innerWidth - width - margin)),
                maxHeight: Math.min(height, opensBelow ? below : above),
                ...(opensBelow ? { top: bounds.bottom + gap } : { bottom: viewport.innerHeight - bounds.top + gap }),
            });
        };
        positionPanel();
        viewport.addEventListener("resize", positionPanel);
        document.addEventListener("scroll", positionPanel, true);
        return () => {
            viewport.removeEventListener("resize", positionPanel);
            document.removeEventListener("scroll", positionPanel, true);
        };
    }, [anchor, panel]);
    return position;
}

function revealOption(list: HTMLUListElement | null, index: number): void {
    const option = list?.children[index];
    if (!list || !option) return;
    const bounds = list.getBoundingClientRect(), row = option.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
}

export function APIVersionPicker({ id, choice, disabled, buttonRef }: {
    id: string; choice: VersionChoice; disabled: boolean; buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
    const [draft, setDraft] = useState<{ anchor: HTMLButtonElement; value: string } | null>(null);
    const locked = disabled || (!choice.allowDefault && choice.versions.length === 1);
    const options: VersionOption[] = choice.versions.map(version => ({ value: version, label: version }));
    if (choice.allowDefault) options.unshift({ value: "", label: choice.cliDefault ? `CLI default (${choice.cliDefault})` : "CLI default" });
    const selected = options.find(option => option.value === choice.value);
    const activeIndex = locked || !draft ? -1 : options.findIndex(option => option.value === draft.value);
    const open = activeIndex >= 0 ? draft : null;
    const listId = `${id}-versions`;
    const close = useCallback(() => setDraft(null), []);
    const show = (anchor: HTMLButtonElement): void => {
        const first = selected ?? options[0];
        if (!first || locked) return;
        anchor.focus({ preventScroll: true });
        setDraft({ anchor, value: first.value });
    };
    const choose = (option: VersionOption): void => {
        close();
        if (option.value !== choice.value) choice.onChange(option.value);
    };

    return <>
        <label id={`${id}-label`} htmlFor={id}>API version</label>
        <div className="cli-analyzer-picker">
            <button id={id} ref={buttonRef} type="button" role="combobox" className="cli-api-version-trigger" disabled={locked}
                aria-labelledby={`${id}-label`} aria-describedby={`${id}-value`}
                aria-haspopup="listbox" aria-expanded={!!open} aria-controls={open ? listId : undefined}
                aria-activedescendant={open ? `${listId}-${activeIndex}` : undefined}
                aria-keyshortcuts={locked ? undefined : "Enter Space Alt+ArrowDown"}
                onBlur={close}
                onClick={event => { if (open) close(); else show(event.currentTarget); }}
                onKeyDown={event => {
                    if (event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
                    if (event.key === "Tab") { if (open) close(); return; }
                    if (event.shiftKey) return;
                    if (event.altKey) {
                        if (!open && event.key === "ArrowDown") {
                            event.preventDefault(); show(event.currentTarget);
                        }
                        return;
                    }
                    const direction = arrowDirection(event, "vertical");
                    if (open) {
                        if (event.key === "Escape") {
                            event.preventDefault(); event.stopPropagation(); close(); return;
                        }
                        if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            const active = options[activeIndex];
                            if (active && !event.repeat) choose(active);
                            return;
                        }
                        const index = direction ? Math.max(0, Math.min(options.length - 1, activeIndex + direction)) :
                            event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : -1;
                        const next = options[index];
                        if (next || arrowDirection(event, "horizontal")) event.preventDefault();
                        if (next) setDraft({ anchor: open.anchor, value: next.value });
                    } else if (direction) {
                        const controls = [...(event.currentTarget.form?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
                            .filter(control => control.tabIndex >= 0);
                        focusAdjacentNavigationTarget(controls, event.currentTarget, direction);
                        event.preventDefault();
                    }
                }}>
                <span id={`${id}-value`}>{selected?.label ?? choice.value}</span>
                <ViewerIcon name="down" />
            </button>
            {open && <VersionOptions id={listId} anchor={open.anchor} options={options} activeIndex={activeIndex}
                selected={choice.value} onChoose={choose} onClose={close} />}
        </div>
    </>;
}

function VersionOptions({ id, anchor, options, activeIndex, selected, onChoose, onClose }: {
    id: string; anchor: HTMLButtonElement; options: readonly VersionOption[]; activeIndex: number; selected: string;
    onChoose: (option: VersionOption) => void; onClose: () => void;
}) {
    const panel = useRef<HTMLDivElement>(null), list = useRef<HTMLUListElement>(null);
    const position = usePickerPosition(anchor, panel);
    usePanelDismiss(panel, anchor, onClose);
    useLayoutEffect(() => { revealOption(list.current, activeIndex); }, [activeIndex, position]);
    return <div className="cli-analyzer-panel cli-api-version-panel" ref={panel} style={position}>
        <ul id={id} role="listbox" aria-label="API versions" className="cli-analyzer-options" ref={list}
            onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}>
            {options.map((option, index) => <li key={option.value} id={`${id}-${index}`} role="option"
                aria-selected={selected === option.value} data-active={index === activeIndex || undefined}
                onClick={() => onChoose(option)}>
                <span>{option.label}</span>{selected === option.value && <ViewerIcon name="check" />}
            </li>)}
        </ul>
    </div>;
}

export interface AnalyzerFilter {
    includeCustom: boolean;
    onIncludeCustomChange: (include: boolean) => void;
}

interface AnalyzerChoice {
    analyzers: readonly string[];
    value: string;
    onChange: (value: string) => void;
    filter: AnalyzerFilter;
}

export function AnalyzerPicker({ id, analyzers, value, onChange, filter, disabled, buttonRef, onFocusAbove,
    placeholder = "Choose an analyzer" }: AnalyzerChoice & {
    id: string;
    disabled: boolean;
    buttonRef?: RefObject<HTMLButtonElement | null>;
    onFocusAbove?: () => boolean;
    placeholder?: string;
}) {
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
    const open = anchor !== null && !disabled;
    const close = useCallback((restoreFocus: boolean) => {
        if (restoreFocus) anchor?.focus({ preventScroll: true });
        setAnchor(null);
    }, [anchor]);
    const popupId = `${id}-choices`;

    return <div className="cli-analyzer-picker" onBlur={event => {
        if (anchor && !event.currentTarget.contains(event.relatedTarget)) close(false);
    }}>
        <button ref={buttonRef} id={id} type="button" className="cli-analyzer-trigger" disabled={disabled}
            aria-haspopup="dialog" aria-controls={open ? popupId : undefined} aria-expanded={open}
            aria-describedby={value ? `${id}-value` : undefined} title={value || undefined}
            onClick={event => setAnchor(open ? null : event.currentTarget)}
            onKeyDown={event => {
                if (!open && isUnmodifiedKey(event, "ArrowUp") && onFocusAbove?.()) { event.preventDefault(); return; }
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                if (event.nativeEvent.isComposing || (event.currentTarget.closest("dialog[open]") && !event.altKey)) return;
                event.preventDefault();
                setAnchor(event.currentTarget);
            }}>
            <span id={`${id}-value`} data-placeholder={!value || undefined}>{value || placeholder}</span>
            <ViewerIcon name="down" />
        </button>
        {open && <AnalyzerOptions id={popupId} anchor={anchor} analyzers={analyzers} value={value}
            onChange={onChange} filter={filter} onClose={close} />}
    </div>;
}

function AnalyzerOptions({ id, anchor, analyzers, value, onChange, filter, onClose }: AnalyzerChoice & {
    id: string;
    anchor: HTMLButtonElement;
    onClose: (restoreFocus: boolean) => void;
}) {
    const panel = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLUListElement>(null);
    const position = usePickerPosition(anchor, panel);
    const [query, setQuery] = useState("");
    const [highlighted, setHighlighted] = useState(value);
    const search = query.trim().toLowerCase();
    const matches = analyzers.filter(analyzer =>
        (filter.includeCustom || analyzer.startsWith("prebuilt-")) && analyzer.toLowerCase().includes(search));
    const index = matches.indexOf(highlighted);
    const activeIndex = index < 0 && search && matches.length ? 0 : index;
    const active = matches[activeIndex];
    const listId = `${id}-list`;
    const dismiss = usePanelDismiss(panel, anchor, onClose);
    const select = (analyzer: string): void => { onChange(analyzer); onClose(true); };

    useLayoutEffect(() => {
        input.current?.focus({ preventScroll: true });
    }, [anchor]);

    useLayoutEffect(() => { revealOption(list.current, activeIndex); }, [active, activeIndex, position]);

    return <div id={id} ref={panel} className="cli-analyzer-panel" role="dialog" aria-label="Analyzer options"
        style={position} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") event.preventDefault();
            dismiss(event);
        }}>
        <div className="cli-analyzer-search">
            <ViewerIcon name="search" />
            <input ref={input} type="text" role="combobox" aria-label="Search analyzers" placeholder="Search analyzers..."
                autoComplete="off" spellCheck={false} aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
                aria-activedescendant={active === undefined ? undefined : `${listId}-${activeIndex}`}
                value={query} onChange={event => { setQuery(event.currentTarget.value); setHighlighted(""); }}
                onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                        event.preventDefault();
                        if (active !== undefined) select(active);
                    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        const nextIndex = event.key === "ArrowDown" ? Math.min(matches.length - 1, activeIndex + 1)
                            : activeIndex < 0 ? matches.length - 1 : Math.max(0, activeIndex - 1);
                        const next = matches[nextIndex];
                        if (next !== undefined) setHighlighted(next);
                    }
                }} />
        </div>
        <label className="cli-analyzer-filter">
            <input type="checkbox" checked={filter.includeCustom}
                onChange={event => filter.onIncludeCustomChange(event.currentTarget.checked)} />
            Include custom analyzers
        </label>
        <ul ref={list} id={listId} className="cli-analyzer-options" role="listbox" aria-label="Analyzers" tabIndex={-1}
            onMouseDown={event => { if (event.target instanceof Element && event.target.closest('[role="option"]')) event.preventDefault(); }}>
            {matches.map((analyzer, index) => <li key={analyzer} id={`${listId}-${index}`} role="option"
                aria-selected={value === analyzer} data-active={index === activeIndex || undefined} onClick={() => select(analyzer)}>
                <span>{analyzer}</span>{value === analyzer && <ViewerIcon name="check" />}
            </li>)}
        </ul>
        {!matches.length && <p className="cli-analyzer-empty" role="status">No matching analyzers.</p>}
    </div>;
}
