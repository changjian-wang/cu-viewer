import { describe, expect, it } from "vitest";
import { createPageGeometry, GeometryError, getRevealOffset, projectRegion } from "./geometry";
import { getResultRevealOffset } from "./sourceOverlays";
import type { CuRegion } from "../model/types";

describe("conditional source viewport reveal", () => {
    const viewport = { width: 400, height: 300 };
    it("does not move a region already fully visible, including exact viewport edges", () => {
        expect(getRevealOffset([{ x: 10, y: 20 }, { x: 390, y: 280 }], viewport)).toEqual({ x: 0, y: 0 });
        expect(getRevealOffset([{ x: 0, y: 0 }, { x: 400, y: 300 }], viewport)).toEqual({ x: 0, y: 0 });
    });

    describe("Result source region reveal", () => {
        const viewport = { width: 400, height: 300 };
        const box = (left: number, top: number, right: number, bottom: number) => [
            { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom },
        ];

        it("reveals all matching regions when they fit and leaves fully visible edges in place", () => {
            expect(getResultRevealOffset([box(0, 250, 40, 260), box(50, 320, 80, 340)], viewport))
                .toEqual({ x: 0, y: -48 });
            expect(getResultRevealOffset([box(0, 0, 40, 20), box(380, 280, 400, 300)], viewport))
                .toEqual({ x: 0, y: 0 });
        });

        it("reveals the closest actual region when the viewport is in an oversized group's empty gap", () => {
            expect(getResultRevealOffset([box(10, -200, 40, -180), box(50, 330, 80, 360)], viewport))
                .toEqual({ x: 0, y: -68 });
        });

        it("does not scroll a visible match away to find other parts of an oversized group", () => {
            expect(getResultRevealOffset([box(10, 130, 40, 140), box(50, 520, 80, 540)], viewport))
                .toEqual({ x: 0, y: 0 });
        });
    });

    it("moves only as much as required on each offscreen axis", () => {
        expect(getRevealOffset([{ x: 420, y: 20 }, { x: 460, y: 60 }], viewport)).toEqual({ x: -60, y: 0 });
        expect(getRevealOffset([{ x: 10, y: -40 }, { x: 50, y: -20 }], viewport)).toEqual({ x: 0, y: 40 });
        expect(getRevealOffset([{ x: -60, y: 350 }, { x: -20, y: 390 }], viewport)).toEqual({ x: 60, y: -90 });
    });

    it("does not move an oversized union already covering the viewport", () => {
        expect(getRevealOffset([{ x: -100, y: -50 }, { x: 700, y: 450 }], viewport)).toEqual({ x: 0, y: 0 });
        expect(getRevealOffset([{ x: -100, y: -50 }, { x: 500, y: 350 }], viewport)).toEqual({ x: 0, y: 0 });
    });

    it("handles large region collections without spreading points into function arguments", () => {
        const points = Array.from({ length: 150_000 }, (_, index) => ({ x: 420 + index % 40, y: 20 }));
        expect(getRevealOffset(points, viewport)).toEqual({ x: -59, y: 0 });
    });

    it.each([0, 90, 180, 270])("uses projected quarter-turn coordinates at rotation %s", rotation => {
        const region: CuRegion = { pageNumber: 1, polygon: [{ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 40 }] };
        const geometry = createPageGeometry({ pageNumber: 1, width: 100, height: 100 },
            { width: 400, height: 400 }, { zoom: 2, rotation, pan: { x: 0, y: 0 } });
        const projected = projectRegion(region, geometry).polygon.map(point => ({ x: point.x - 1200, y: point.y - 1200 }));
        const offset = getRevealOffset(projected, viewport);
        const revealed = projected.map(point => ({ x: point.x + offset.x, y: point.y + offset.y }));
        expect(Math.min(...revealed.map(point => point.x))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...revealed.map(point => point.x))).toBeLessThanOrEqual(viewport.width);
        expect(Math.min(...revealed.map(point => point.y))).toBeGreaterThanOrEqual(0);
        expect(Math.max(...revealed.map(point => point.y))).toBeLessThanOrEqual(viewport.height);
        expect(Math.min(...revealed.map(point => point.x))).toBe(0);
        expect(Math.min(...revealed.map(point => point.y))).toBe(0);
        expect(geometry.displaySize).toEqual({ width: 800, height: 800 });
    });

    it("rejects absent regions, nonfinite points and invalid viewport sizes explicitly", () => {
        expect(() => getRevealOffset([], viewport)).toThrow(GeometryError);
        expect(() => getRevealOffset([{ x: NaN, y: 0 }], viewport)).toThrow(GeometryError);
        expect(() => getRevealOffset([{ x: 0, y: 0 }], { width: 0, height: 10 })).toThrow(GeometryError);
    });
});
