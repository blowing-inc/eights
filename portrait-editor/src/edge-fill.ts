// Flood fill leaves the anti-aliased edge of a line in the old color, which shows as a
// pale halo. Growing the fill instead eats into the line when both share a layer.
// Work out how much of each edge pixel is line, then replace only the old background in it.

const REACH = 3; // px an anti-aliased edge can span
const LINE_SEARCH = 3; // px around an edge pixel in which to look for the solid line
const NOISE = 1.5; // color distance that still counts as the tapped color
const SAME_BLEND = 0.97; // cosine. Edge pixels mix the tapped color with one line color.

type TEdgeFillParams = {
    composed: Uint8ClampedArray; // what the player sees, rgba
    filled: Uint8Array; // 255 where the flood fill reached
    target: Uint8ClampedArray; // rgba of the layer to paint, changed in place
    covered?: Uint8ClampedArray; // rgba of everything above the target layer
    width: number;
    height: number;
    start: number; // index of the tapped pixel
    rgb: { r: number; g: number; b: number };
};

export function fillWithEdges(p: TEdgeFillParams): void {
    const { composed, filled, target, covered, width, height } = p;
    const total = width * height;
    const fill = [p.rgb.r, p.rgb.g, p.rgb.b, 255];

    // premultiplied, so transparent pixels compare correctly
    const channel = (i: number, c: number): number => {
        const a = composed[i * 4 + 3];
        return c === 3 ? a : (composed[i * 4 + c] * a) / 255;
    };
    const from = [0, 1, 2, 3].map((c) => channel(p.start, c));
    // How much of the tapped color is on the target layer. None, if it shows from a layer below.
    const ownAlpha = target[p.start * 4 + 3];
    const own = [0, 1, 2].map((c) => (target[p.start * 4 + c] * ownAlpha) / 255).concat(ownAlpha);
    const distance = (i: number): number => {
        let sum = 0;
        for (let c = 0; c < 4; c++) {
            sum += (channel(i, c) - from[c]) ** 2;
        }
        return Math.sqrt(sum);
    };

    // Beyond a thin line lies another color. Its pixels are not part of this line's edge.
    const isSameBlend = (a: number, b: number): boolean => {
        const lengths = distance(a) * distance(b);
        if (lengths < 36) {
            return true; // too close to the tapped color for rounding to give a direction
        }
        let dot = 0;
        for (let c = 0; c < 4; c++) {
            dot += (channel(a, c) - from[c]) * (channel(b, c) - from[c]);
        }
        return dot / lengths > SAME_BLEND;
    };

    let ring: number[] = [];
    for (let i = 0; i < total; i++) {
        if (filled[i] === 255) {
            const x = i % width;
            if (
                (x > 0 && !filled[i - 1]) ||
                (x < width - 1 && !filled[i + 1]) ||
                (i >= width && !filled[i - width]) ||
                (i < total - width && !filled[i + width])
            ) {
                ring.push(i);
            }
        }
    }

    const visited = new Uint8Array(total);
    const edge: number[] = [];

    // Next to a dark line on a dark color, a partly covered pixel is close enough to the
    // tapped color to be filled. It still needs its share of the line back.
    let inside = ring;
    for (let step = 0; step < REACH; step++) {
        const next: number[] = [];
        for (const i of inside) {
            if (visited[i]) {
                continue;
            }
            visited[i] = 1;
            if (distance(i) > NOISE) {
                edge.push(i);
            }
            const x = i % width;
            x > 0 && filled[i - 1] && next.push(i - 1);
            x < width - 1 && filled[i + 1] && next.push(i + 1);
            i >= width && filled[i - width] && next.push(i - width);
            i < total - width && filled[i + width] && next.push(i + width);
        }
        inside = next;
    }
    const isEdge = new Uint8Array(total);
    edge.forEach((i) => (isEdge[i] = 1));

    for (let step = 0; step < REACH; step++) {
        const next: number[] = [];
        for (const i of ring) {
            const x = i % width;
            const y = (i - x) / width;
            const inner = distance(i);
            for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
                for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
                    const n = ny * width + nx;
                    // Only climb into the line. Never come out on its other side.
                    if (
                        !filled[n] &&
                        !visited[n] &&
                        distance(n) > inner + NOISE &&
                        (inner <= NOISE || isSameBlend(i, n))
                    ) {
                        visited[n] = 1;
                        edge.push(n);
                        next.push(n);
                    }
                }
            }
        }
        ring = next;
    }

    for (let i = 0; i < total; i++) {
        if (filled[i] && !isEdge[i]) {
            target.set(fill, i * 4);
        }
    }

    for (const i of edge) {
        if (covered && covered[i * 4 + 3] > 0) {
            // The line is on a layer above. Paint underneath it.
            target.set(fill, i * 4);
            continue;
        }
        const x = i % width;
        const y = (i - x) / width;
        let line = -1;
        let furthest = filled[i] ? 0 : distance(i) - 1e-6;
        for (let ny = Math.max(0, y - LINE_SEARCH); ny <= Math.min(height - 1, y + LINE_SEARCH); ny++) {
            for (let nx = Math.max(0, x - LINE_SEARCH); nx <= Math.min(width - 1, x + LINE_SEARCH); nx++) {
                const n = ny * width + nx;
                if (!filled[n] && distance(n) > furthest && isSameBlend(i, n)) {
                    furthest = distance(n);
                    line = n;
                }
            }
        }
        if (line === -1) {
            target.set(fill, i * 4);
            continue;
        }
        let dot = 0;
        for (let c = 0; c < 4; c++) {
            dot += (channel(i, c) - from[c]) * (channel(line, c) - from[c]);
        }
        const background = 1 - Math.min(1, Math.max(0, dot / furthest ** 2));
        if (background === 0) {
            continue;
        }

        const targetAlpha = target[i * 4 + 3];
        // The line is on a layer below when the target is empty here.
        const base = targetAlpha === 0 ? [0, 0, 0, 0] : own;
        const alpha = targetAlpha + background * (255 - base[3]);
        for (let c = 0; c < 3; c++) {
            const premultiplied =
                (target[i * 4 + c] * targetAlpha) / 255 + background * (fill[c] - base[c]);
            target[i * 4 + c] = alpha > 0 ? (premultiplied * 255) / alpha : 0;
        }
        target[i * 4 + 3] = alpha;
    }
}
