import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { ViewerIcon } from "../src/components/ViewerIcon";
import { usePanelDismiss } from "../src/interaction/usePanelDismiss";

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

export function AnalyzerPicker({ id, analyzers, value, onChange, filter, disabled, buttonRef,
    placeholder = "Choose an analyzer" }: AnalyzerChoice & {
    id: string;
    disabled: boolean;
    buttonRef?: RefObject<HTMLButtonElement | null>;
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
    const [position, setPosition] = useState<CSSProperties>();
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
        input.current?.focus({ preventScroll: true });
        viewport.addEventListener("resize", positionPanel);
        document.addEventListener("scroll", positionPanel, true);
        return () => {
            viewport.removeEventListener("resize", positionPanel);
            document.removeEventListener("scroll", positionPanel, true);
        };
    }, [anchor]);

    useLayoutEffect(() => {
        const container = list.current;
        const option = container?.children[activeIndex];
        if (!container || !option) return;
        const bounds = container.getBoundingClientRect(), row = option.getBoundingClientRect();
        if (row.top < bounds.top) container.scrollTop += row.top - bounds.top;
        else if (row.bottom > bounds.bottom) container.scrollTop += row.bottom - bounds.bottom;
    }, [active, activeIndex, position]);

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
