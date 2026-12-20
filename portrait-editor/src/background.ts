// Backgrounds sit on the bottom layer, which is locked so that nobody draws on it by accident.
// They are drawn in code from flat colors, which keeps the saved file small. The layer's name
// says which one it is, because a name is all that a PSD keeps besides the pixels.

const SIZE = 1024; // the scenes below use these units

type TDraw = (ctx: CanvasRenderingContext2D) => void;

function shape(ctx: CanvasRenderingContext2D, fill: string, points: number[][]): void {
    ctx.fillStyle = fill;
    ctx.beginPath();
    points.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.fill();
}

function disc(
    ctx: CanvasRenderingContext2D,
    fill: string,
    x: number,
    y: number,
    rx: number,
    ry = rx,
): void {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
}

function ground(ctx: CanvasRenderingContext2D, fill: string, y = 0, height = SIZE - y): void {
    ctx.fillStyle = fill;
    ctx.fillRect(0, y, SIZE, height);
}

const sunburst: TDraw = (ctx) => {
    ground(ctx, '#ffd873');
    const at = (i: number) => {
        const angle = (i / 16) * Math.PI;
        return [512 + Math.cos(angle) * 1100, 600 + Math.sin(angle) * 1100];
    };
    for (let i = 0; i < 32; i += 2) {
        shape(ctx, '#ffb84d', [[512, 600], at(i), at(i + 1)]);
    }
};

const dots: TDraw = (ctx) => {
    ground(ctx, '#a5dcf7');
    for (let row = 0; row <= 16; row++) {
        for (let column = 0; column <= 16; column++) {
            disc(ctx, '#68bdea', column * 64 + (row % 2) * 32, row * 64, 3 + row * 1.6);
        }
    }
};

const stage: TDraw = (ctx) => {
    ground(ctx, '#43306f');
    shape(ctx, '#5b4590', [[90, 0], [230, 0], [800, 860], [330, 860]]);
    shape(ctx, '#5b4590', [[934, 0], [794, 0], [224, 860], [694, 860]]);
    ground(ctx, '#2d1f50', 800);
    disc(ctx, '#f3d98f', 512, 872, 340, 74);
    for (const side of [0, 1]) {
        for (let fold = 0; fold < 3; fold++) {
            const x = fold * 34;
            ctx.fillStyle = fold % 2 ? '#a32b45' : '#c23a55';
            ctx.fillRect(side ? SIZE - x - 34 : x, 0, 34, 800);
        }
    }
};

const ring: TDraw = (ctx) => {
    ground(ctx, '#2f3f6b');
    // Each row of the crowd is a little lighter than the one behind it.
    ['#35477a', '#3c5086', '#445a93', '#4c649f'].forEach((color, row) => {
        for (let seat = 0; seat <= 8; seat++) {
            const x = seat * 136 + (row % 2) * 68 - 34;
            disc(ctx, color, x, 150 + row * 110, 36);
            disc(ctx, color, x, 262 + row * 110, 70, 72);
        }
        ground(ctx, color, 262 + row * 110);
    });
    shape(ctx, '#e6ebf2', [[110, 730], [914, 730], [1024, 900], [1024, 1024], [0, 1024], [0, 900]]);
    ['#d9414e', '#f4f4f4', '#3f7bd9'].forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect(110, 470 + i * 80, 804, 14);
    });
    for (const x of [96, 900]) {
        ctx.fillStyle = '#1c2748';
        ctx.fillRect(x, 430, 28, 320);
    }
};

const meadow: TDraw = (ctx) => {
    ground(ctx, '#b4e3f7');
    disc(ctx, '#ffe58a', 850, 170, 84);
    for (const [x, y] of [[220, 210], [610, 120]]) {
        disc(ctx, '#ffffff', x - 70, y + 16, 48);
        disc(ctx, '#ffffff', x, y - 10, 66);
        disc(ctx, '#ffffff', x + 74, y + 14, 50);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x - 70, y + 14, 144, 50);
    }
    disc(ctx, '#a3d97c', 800, 1010, 620, 300);
    disc(ctx, '#83c45f', 210, 1060, 640, 290);
};

const night: TDraw = (ctx) => {
    ground(ctx, '#27336b');
    const stars = [
        [90, 120], [210, 300], [330, 90], [430, 230], [560, 110], [640, 330], [930, 90],
        [960, 360], [120, 480], [370, 440], [540, 520], [860, 520], [270, 180], [720, 60],
    ];
    stars.forEach(([x, y], i) => disc(ctx, '#f4efcf', x, y, i % 3 ? 5 : 9));
    disc(ctx, '#f6eec6', 800, 210, 92);
    disc(ctx, '#e6dba8', 770, 184, 18);
    disc(ctx, '#e6dba8', 828, 244, 26);
    shape(ctx, '#1c2551', [[0, 800], [210, 600], [400, 790], [640, 560], [860, 780], [1024, 660], [1024, 1024], [0, 1024]]);
    shape(ctx, '#141b3d', [[0, 900], [300, 780], [560, 900], [800, 800], [1024, 900], [1024, 1024], [0, 1024]]);
};

export const BACKGROUNDS = [
    { id: 'white', label: 'White', draw: (ctx) => ground(ctx, '#ffffff') },
    { id: 'clear', label: 'Clear', draw: () => {} },
    { id: 'sunburst', label: 'Sunburst', draw: sunburst },
    { id: 'dots', label: 'Dots', draw: dots },
    { id: 'stage', label: 'Stage', draw: stage },
    { id: 'ring', label: 'Ring', draw: ring },
    { id: 'meadow', label: 'Meadow', draw: meadow },
    { id: 'night', label: 'Night', draw: night },
] as const satisfies { id: string; label: string; draw: TDraw }[];
export type TBackground = (typeof BACKGROUNDS)[number];
export type TBackgroundId = TBackground['id'];

// The separator keeps apart a layer that a player named "Background" themselves.
export const backgroundLayerName = (background: TBackground) => 'Background · ' + background.label;

/** The background a drawing's layers start with. Drawings from before backgrounds have none. */
export function getBackground(layers: { name: string }[]): TBackground | undefined {
    return BACKGROUNDS.find((item) => backgroundLayerName(item) === layers[0]?.name);
}

/** How many layers at the bottom are locked. They can't be drawn on, moved, merged or removed. */
export const countLockedLayers = (layers: { name: string }[]) => (getBackground(layers) ? 1 : 0);

export function drawBackground(ctx: CanvasRenderingContext2D, background: TBackground): void {
    ctx.save();
    ctx.setTransform(ctx.canvas.width / SIZE, 0, 0, ctx.canvas.height / SIZE, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    (background.draw as TDraw)(ctx);
    ctx.restore();
}
