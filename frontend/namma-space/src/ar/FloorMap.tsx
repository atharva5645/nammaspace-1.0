import { useEffect, useMemo, useRef } from 'react';

import type { WalkableGrid } from '../navigation/walkableGrid';
import type { SceneBounds, Vec3Tuple } from '../types/scene';

type FloorMapProps = {
    /** Walkable floor; without it, all of `bounds` is drawn as floor. */
    grid: WalkableGrid | null;
    bounds: SceneBounds;
    className: string;
    position: Vec3Tuple | null;
    heading: number;
    route: Vec3Tuple[];
    target: Vec3Tuple | null;
};

const LONG_SIDE = 264;

/** Small map seen from above: walkable floor, route, destination, and where the visitor is. */
export function FloorMap({ grid, bounds, className, position, heading, route, target }: FloorMapProps) {
    const ref = useRef<HTMLCanvasElement>(null);
    const [left, top] = grid?.origin ?? [bounds.min[0], bounds.min[2]];
    const [across, down] = grid ? [grid.cols * grid.cell, grid.rows * grid.cell] : [bounds.max[0] - left, bounds.max[2] - top];
    const scale = LONG_SIDE / Math.max(across, down);
    const width = Math.round(across * scale), height = Math.round(down * scale);
    const floor = useMemo(() => {
        const image = new ImageData(width, height);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const open = !grid || grid.isWalkable(left + (x + 0.5) / scale, top + (y + 0.5) / scale);
            if (open) image.data.set([148, 163, 184, 150], (y * width + x) * 4);
        }
        return image;
    }, [grid, left, top, width, height, scale]);

    useEffect(() => {
        const context = ref.current?.getContext('2d');
        if (!context) return;
        const at = (p: Vec3Tuple): [number, number] => [(p[0] - left) * scale, (p[2] - top) * scale];
        context.putImageData(floor, 0, 0);
        if (route.length > 1) {
            context.beginPath();
            route.forEach((point) => context.lineTo(...at(point)));
            context.strokeStyle = '#5b9bff';
            context.lineWidth = 5;
            context.lineJoin = 'round';
            context.stroke();
        }
        if (target) {
            context.beginPath();
            context.arc(...at(target), 8, 0, Math.PI * 2);
            context.fillStyle = '#ff4d4d';
            context.fill();
        }
        if (position) {
            context.save();
            // Someone outside the map stays visible at its edge
            const [x, y] = at(position);
            context.translate(Math.max(15, Math.min(width - 15, x)), Math.max(15, Math.min(height - 15, y)));
            context.rotate(Math.PI - heading);
            context.beginPath();
            context.moveTo(0, -15);
            context.lineTo(11, 12);
            context.lineTo(0, 6);
            context.lineTo(-11, 12);
            context.closePath();
            context.fillStyle = '#ffffff';
            context.strokeStyle = '#0b1220';
            context.lineWidth = 3;
            context.stroke();
            context.fill();
            context.restore();
        }
    }, [floor, left, top, width, height, scale, position, heading, route, target]);

    return <canvas ref={ref} className={className} width={width} height={height} role="img" aria-label="Map with your position and the route" />;
}
