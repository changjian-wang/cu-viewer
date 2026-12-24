import type { KeyboardEvent, MouseEvent } from "react";
import type { CuField } from "../model/types";
import { getRevealOffset } from "../source/geometry";
import { arrowDirection, focusAdjacentNavigationTarget } from "./keyboardNavigation";
import type { inlineArrayProjection } from "./reviewFields";

type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
type ArrayProjection = NonNullable<ReturnType<typeof inlineArrayProjection>>;

export function navigateFieldOnArrow(event: KeyboardEvent<HTMLElement>,
    navigate: (direction: -1 | 1, focusedId: string | null | undefined, target: HTMLElement) => void): void {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches("[data-review-focus], [data-field-value-focus], button.cu-expand")) return;
    const vertical = arrowDirection(event, "vertical");
    if (vertical) {
        event.preventDefault();
        navigate(vertical, focusedFieldId(target) ?? target.closest<HTMLElement>("[data-field-id]")?.dataset.fieldId, target);
        return;
    }
    const horizontal = arrowDirection(event, "horizontal");
    const row = target.closest("tr");
    if (!horizontal || !row) return;
    const controls = [...row.querySelectorAll<HTMLElement>(".cu-field-name, [data-field-value-focus]")]
        .filter(control => control.closest("tr") === row);
    if (focusAdjacentNavigationTarget(controls, target, horizontal)) event.preventDefault();
}

export interface ArrayNavigation {
    axis: "horizontal" | "vertical";
    direction: -1 | 1;
    row: number;
    column: number;
}

export function moveArrayFocus(projection: ArrayProjection, { axis, direction, row, column }: ArrayNavigation,
    move: (field: CuField) => boolean): boolean {
    const horizontal = axis === "horizontal";
    const count = horizontal ? projection.columns.length : projection.rows.length;
    for (let i = (horizontal ? column : row) + direction; i >= 0 && i < count; i += direction) {
        const key = projection.columns[horizontal ? i : column]?.key;
        const field = key === undefined ? undefined : projection.rows[horizontal ? row : i]?.cells.get(key);
        if (field && move(field)) return true;
    }
    return false;
}

export function navigateArrayOnArrow(event: KeyboardEvent<HTMLElement>, projection: ArrayProjection,
    move: (field: CuField) => boolean, onBoundary: (navigation: ArrayNavigation) => void): void {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute("data-field-value-focus")) return;
    const horizontal = arrowDirection(event, "horizontal");
    const direction = horizontal || arrowDirection(event, "vertical");
    if (!direction) return;
    const row = Number(target.closest<HTMLElement>("tr")?.dataset.arrayRow);
    const column = (target.closest<HTMLTableCellElement>("td")?.cellIndex ?? 0) - 1;
    if (!projection.rows[row] || !projection.columns[column]) return;
    event.preventDefault();
    const navigation: ArrayNavigation = { axis: horizontal ? "horizontal" : "vertical", direction, row, column };
    if (!moveArrayFocus(projection, navigation, move)) onBoundary(navigation);
}

export function fieldAfterArray<T>(fields: readonly T[], path: string, fieldPath: (field: T) => string): T | undefined {
    const index = fields.findIndex(field => fieldPath(field) === path);
    return index < 0 ? undefined : fields.find((field, i) => i > index && !fieldPath(field).startsWith(`${path}/`));
}

export function focusFieldRowOnClick(event: MouseEvent<HTMLTableRowElement>): boolean {
    const { currentTarget, target } = event;
    if (event.defaultPrevented || !(target instanceof Element) || target.closest("tr") !== currentTarget ||
        target.closest("button")) return false;
    currentTarget.querySelector<HTMLButtonElement>(".cu-field-name")?.focus({ preventScroll: true });
    return true;
}

export function fieldValueFocusTarget(viewport: HTMLElement | null, id: string): HTMLElement | undefined {
    return [...(viewport?.querySelectorAll<HTMLElement>("[data-field-value-focus]") ?? [])]
        .find(element => element.dataset.fieldValueFocus === id);
}

export function focusedFieldId(element: Element | null | undefined): string | null | undefined {
    const target = element?.closest("[data-review-focus], [data-field-value-focus], [data-outline-id]");
    return target?.getAttribute("data-review-focus") ?? target?.getAttribute("data-field-value-focus") ??
        target?.getAttribute("data-outline-id");
}

export function getFieldRevealOffset(target: Bounds, visible: Bounds, comfortable = false): { x: number; y: number } {
    const width = visible.right - visible.left, height = visible.bottom - visible.top;
    const offset = getRevealOffset([
        { x: target.left - visible.left, y: target.top - visible.top },
        { x: target.right - visible.left, y: target.bottom - visible.top },
    ], { width, height });
    return {
        x: offset.x ? -offset.x : 0,
        y: comfortable && offset.y ? target.top - visible.top - Math.max(0, (height - (target.bottom - target.top)) / 3) :
            offset.y ? -offset.y : 0,
    };
}

export function getFieldViewportBounds(viewport: HTMLElement): Bounds {
    const bounds = viewport.getBoundingClientRect();
    const header = viewport.querySelector(".cu-fields-table > thead > tr > th")?.getBoundingClientRect();
    return {
        left: bounds.left + viewport.clientLeft,
        right: bounds.left + viewport.clientLeft + viewport.clientWidth,
        top: Math.max(bounds.top + viewport.clientTop, header?.bottom ?? bounds.top) + 8,
        bottom: bounds.top + viewport.clientTop + viewport.clientHeight - 8,
    };
}

export function revealFieldTarget(button: HTMLElement, viewport: HTMLElement, comfortable = false): HTMLElement | null {
    const wrapper = button.closest<HTMLElement>(".cu-inline-table-wrap");
    const target = wrapper ? button.closest("td") : button.closest("tr");
    if (!target || !viewport.clientWidth || !viewport.clientHeight) return null;
    const visible = getFieldViewportBounds(viewport);
    if (visible.bottom <= visible.top) return null;
    if (wrapper) {
        const area = wrapper.getBoundingClientRect();
        const rowIndex = target.closest("tr")?.querySelector("th")?.getBoundingClientRect();
        const safeLeft = Math.max(area.left + wrapper.clientLeft, rowIndex?.right ?? area.left) + 8;
        const safeRight = area.left + wrapper.clientLeft + wrapper.clientWidth - 8;
        if (safeRight <= safeLeft) return null;
        const cell = target.getBoundingClientRect();
        wrapper.scrollLeft += getFieldRevealOffset(cell, {
            left: safeLeft, right: safeRight, top: cell.top, bottom: cell.bottom,
        }).x;
    }
    const cell = target.getBoundingClientRect();
    const columnHeader = wrapper?.querySelector("thead")?.getBoundingClientRect();
    const top = comfortable && columnHeader && cell.bottom - columnHeader.top <= (visible.bottom - visible.top) * 0.75 ?
        Math.min(cell.top, columnHeader.top) : cell.top;
    viewport.scrollTop += getFieldRevealOffset({ ...visible, top, bottom: cell.bottom }, visible, comfortable).y;
    return target;
}

export function emphasizeFieldTarget(target: HTMLElement): Animation | null {
    const view = target.ownerDocument.defaultView;
    if (!view || view.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
        typeof target.animate !== "function") return null;
    const frames: Keyframe[] = [
        { backgroundColor: "#d8c6f2" },
        { backgroundColor: view.getComputedStyle(target).backgroundColor },
    ];
    const animation = target.animate(frames, { duration: 1000, easing: "ease-out" });
    animation.id = "cu-field-location";
    return animation;
}
