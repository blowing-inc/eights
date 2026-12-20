// A frame sits on the top layer, which is locked like the background's. It is drawn in code, and
// its name says which one it is. A circle hides the corners only where the layers are combined
// (layer-compositor.ts), so whatever is drawn there stays in the saved file.

const SIZE = 1024; // the frames below use these units
const CUT_RADIUS = 504; // under the outermost band, so no drawing shows around the edge

type TShape = 'square' | 'circle';
type TContext = CanvasRenderingContext2D;

/** The area between two distances from the edge. */
function band(shape: TShape, inset: number, width: number): Path2D {
    const path = new Path2D();
    for (const at of [inset, inset + width]) {
        if (shape === 'square') {
            path.rect(at, at, SIZE - at * 2, SIZE - at * 2);
        } else {
            path.moveTo(SIZE - at - 2, SIZE / 2);
            path.arc(SIZE / 2, SIZE / 2, SIZE / 2 - at - 2, 0, Math.PI * 2);
        }
    }
    return path;
}

function bands(ctx: TContext, shape: TShape, items: [number, number, string][]): void {
    for (const [inset, width, color] of items) {
        ctx.fillStyle = color;
        ctx.fill(band(shape, inset, width), 'evenodd');
    }
}

/** Evenly spaced points at a distance from the edge. */
function around(shape: TShape, inset: number): [number, number][] {
    if (shape === 'circle') {
        return Array.from({ length: 28 }, (_, i) => {
            const angle = (i / 14) * Math.PI;
            const radius = SIZE / 2 - inset - 2;
            return [SIZE / 2 + Math.cos(angle) * radius, SIZE / 2 + Math.sin(angle) * radius];
        });
    }
    const far = SIZE - inset;
    return Array.from({ length: 9 }, (_, i) => inset + (i * (far - inset)) / 9).flatMap(
        (at): [number, number][] => [[at, inset], [far, at], [SIZE - at, far], [inset, SIZE - at]],
    );
}

const STYLES: { id: string; label: string; draw: (ctx: TContext, shape: TShape) => void }[] = [
    {
        id: 'gold',
        label: 'Gold',
        draw: (ctx, shape) =>
            bands(ctx, shape, [
                [0, 12, '#4a2f0a'],
                [12, 18, '#ffe9a8'],
                [30, 28, '#e3ae3c'],
                [58, 14, '#ad7318'],
                [72, 10, '#4a2f0a'],
            ]),
    },
    {
        // Dark and light bands, so it shows on both dark and light cards.
        id: 'comic',
        label: 'Comic',
        draw: (ctx, shape) =>
            bands(ctx, shape, [
                [0, 14, '#14141c'],
                [14, 40, '#ffffff'],
                [54, 22, '#14141c'],
            ]),
    },
    {
        id: 'marquee',
        label: 'Marquee',
        draw: (ctx, shape) => {
            bands(ctx, shape, [
                [0, 10, '#4b0d18'],
                [10, 66, '#c8283c'],
                [76, 10, '#4b0d18'],
            ]);
            for (const [radius, color] of [[21, '#8c1526'], [16, '#ffdf7a'], [8, '#fffbe6']] as const) {
                ctx.fillStyle = color;
                for (const [x, y] of around(shape, 43)) {
                    ctx.beginPath();
                    ctx.arc(x, y, radius, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
        },
    },
    {
        id: 'hazard',
        label: 'Hazard',
        draw: (ctx, shape) => {
            // Solid lines on both sides hold the stripes together on any card color.
            bands(ctx, shape, [
                [0, 8, '#1b1b20'],
                [8, 66, '#ffd02e'],
                [74, 10, '#1b1b20'],
            ]);
            ctx.save();
            ctx.clip(band(shape, 18, 58), 'evenodd');
            ctx.fillStyle = '#1b1b20';
            const stripe = (points: number[][]) => {
                ctx.beginPath();
                points.forEach(([x, y]) => ctx.lineTo(x, y));
                ctx.fill();
            };
            if (shape === 'square') {
                for (let x = -SIZE; x < SIZE; x += 128) {
                    stripe([[x, 0], [x + 64, 0], [x + 64 + SIZE, SIZE], [x + SIZE, SIZE]]);
                }
            } else {
                // Slanted like the square's, but turning with the circle.
                const at = (step: number, radius: number) => {
                    const angle = (step / 24) * Math.PI;
                    return [SIZE / 2 + Math.cos(angle) * radius, SIZE / 2 + Math.sin(angle) * radius];
                };
                for (let i = 0; i < 48; i += 2) {
                    stripe([at(i, 520), at(i + 1, 520), at(i + 2, 420), at(i + 1, 420)]);
                }
            }
            ctx.restore();
        },
    },
];

export const FRAMES = (['square', 'circle'] as const).flatMap((shape) =>
    STYLES.map(({ id, label, draw }) => ({
        id: id + '-' + shape,
        label,
        shape,
        draw: (ctx: TContext) => draw(ctx, shape),
    })),
);
export type TFrame = (typeof FRAMES)[number];

export const frameLayerName = (frame: TFrame) => `Frame · ${frame.label} ${frame.shape}`;

/** The frame on top of a drawing's layers, if there is one. */
export function getFrame(layers: { name: string }[]): TFrame | undefined {
    const name = layers.length > 1 ? layers[layers.length - 1].name : undefined;
    return FRAMES.find((frame) => frameLayerName(frame) === name);
}

/** How many layers belong to the player or the background. A frame does not use one up. */
export const countLayersBelowFrame = (layers: { name: string }[]) =>
    layers.length - (getFrame(layers) ? 1 : 0);

/** Clears what is outside the circle. The context uses the drawing's own coordinates. */
export function cutCircle(ctx: TContext, width: number, height: number): void {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    const radius = CUT_RADIUS / SIZE;
    ctx.ellipse(width / 2, height / 2, width * radius, height * radius, 0, 0, Math.PI * 2);
    ctx.fill('evenodd');
    ctx.restore();
}

export function drawFrame(ctx: TContext, frame: TFrame): void {
    ctx.save();
    ctx.setTransform(ctx.canvas.width / SIZE, 0, 0, ctx.canvas.height / SIZE, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    frame.draw(ctx);
    ctx.restore();
}
