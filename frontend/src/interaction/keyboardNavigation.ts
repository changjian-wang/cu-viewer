import type { KeyboardEvent } from "react";

const tabStopSelector = "button, input, select, textarea, a[href], summary, [tabindex]";
const panelBoundary = 'dialog, [role="dialog"], [role="menu"], [role="tree"], [role="listbox"], [role="radiogroup"], [contenteditable]:not([contenteditable="false"])';

export function isUnmodifiedKey(event: KeyboardEvent, key: string): boolean {
    return event.key === key && !event.defaultPrevented && !event.nativeEvent.isComposing &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export function arrowDirection(event: KeyboardEvent, axis: "horizontal" | "vertical"): -1 | 0 | 1 {
    if (isUnmodifiedKey(event, axis === "horizontal" ? "ArrowLeft" : "ArrowUp")) return -1;
    return isUnmodifiedKey(event, axis === "horizontal" ? "ArrowRight" : "ArrowDown") ? 1 : 0;
}

export function canDetectSelectOpen(): boolean {
    return globalThis.CSS?.supports?.("selector(select:open)") === true;
}

function isNavigationTarget(element: HTMLElement | SVGElement | null | undefined): element is HTMLElement | SVGElement {
    return Boolean(element && !element.matches(':disabled, [aria-disabled="true"]') &&
        !element.closest('[hidden], [inert], [aria-hidden="true"]'));
}

export function focusNavigationTarget(element: HTMLElement | SVGElement | null | undefined): boolean {
    if (!isNavigationTarget(element)) return false;
    element.focus();
    return element.ownerDocument.activeElement === element;
}

export function focusFirstTabStop(container: ParentNode | null): boolean {
    for (const element of container?.querySelectorAll<HTMLElement | SVGElement>(tabStopSelector) ?? []) {
        if (element.tabIndex >= 0 && focusNavigationTarget(element)) return true;
    }
    return false;
}

export function focusAdjacentNavigationTarget(controls: ArrayLike<HTMLElement | SVGElement>, origin: Element, direction: -1 | 1): boolean {
    const items = Array.from(controls);
    const index = items.findIndex(control => control === origin);
    if (index === -1) return false;
    for (let next = index + direction; next >= 0 && next < items.length; next += direction) {
        if (focusNavigationTarget(items[next])) return true;
    }
    return false;
}

export function focusPanelOnArrow(event: KeyboardEvent<HTMLElement>): boolean {
    const horizontal = arrowDirection(event, "horizontal");
    const direction = horizontal || arrowDirection(event, "vertical");
    const { target, currentTarget: panel } = event;
    if (!direction || !(target instanceof HTMLElement) || !panel.contains(target) ||
        !target.matches('button, a[href], summary, input[type="checkbox"]')) return false;

    const inPanel = (control: Element): boolean => {
        const boundary = control.closest(panelBoundary);
        return !boundary || boundary === panel || !panel.contains(boundary);
    };
    if (!inPanel(target)) return false;
    const origin = target.getBoundingClientRect();
    const [start, end, crossStart, crossEnd] = horizontal ? ["left", "right", "top", "bottom"] as const :
        ["top", "bottom", "left", "right"] as const;
    const candidates = [...panel.querySelectorAll<HTMLElement | SVGElement>(tabStopSelector)].flatMap(control => {
        if (control === target || control.tabIndex < 0 || !isNavigationTarget(control) || !inPanel(control) ||
            control.getClientRects().length === 0) return [];
        const bounds = control.getBoundingClientRect();
        const gap = direction < 0 ? origin[start] - bounds[end] : bounds[start] - origin[end];
        if (gap < 0 || (horizontal && (bounds[crossEnd] <= origin[crossStart] || bounds[crossStart] >= origin[crossEnd]))) return [];
        const offset = Math.abs((bounds[crossStart] + bounds[crossEnd]) - (origin[crossStart] + origin[crossEnd]));
        return [{ control, gap, offset }];
    });
    candidates.sort((a, b) => a.gap - b.gap || a.offset - b.offset);
    if (!candidates.some(({ control }) => focusNavigationTarget(control))) return false;
    event.preventDefault();
    return true;
}

export function toggleDisclosureOnArrow(event: KeyboardEvent, button: HTMLButtonElement): boolean {
    const direction = arrowDirection(event, "horizontal");
    const open = button.getAttribute("aria-expanded");
    if (direction === 0 || (direction > 0 ? open !== "false" : open !== "true")) return false;
    event.preventDefault();
    button.click();
    return true;
}

export function keepDialogTabFocus(event: KeyboardEvent<HTMLDialogElement>): void {
    if (event.key !== "Tab" || event.defaultPrevented || event.nativeEvent.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey) return;
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement | SVGElement>(tabStopSelector)]
        .filter(control => control.tabIndex >= 0 && isNavigationTarget(control) && control.getClientRects().length > 0);
    const first = stops[0], last = stops.at(-1);
    if (!first || (event.shiftKey ? event.target === first : event.target === last)) {
        event.preventDefault();
        focusNavigationTarget(event.shiftKey ? last : first);
    }
}

export function leaveRowsAtBoundary(
    index: number, size: number, direction: -1 | 1, leave?: (direction: -1 | 1) => boolean,
): boolean {
    if (index < 0 || (direction < 0 ? index !== 0 : index !== size - 1)) return false;
    return leave?.(direction) ?? false;
}
