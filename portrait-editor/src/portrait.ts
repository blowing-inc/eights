// Eights Portrait Editor. Runs in an iframe and talks only to the Eights page that opened it.
//
//   to Eights:   ready, changed, save, submit, cancel, error
//   from Eights: open
//
// Drawings travel as Blobs. No session, storage address or game state is ever sent here.

import '../bb/base/polyfills';
import { KlApp } from '../app/kl-app';
import { getIconSvg, IconName, initIconCss } from '../icon/icon';
import { loadAgPsd } from '../klecks/storage/load-ag-psd';
import { klPsdToKlProject, psdToKlPsd } from '../klecks/storage/psd';
import type { TKlProject, TRgb } from '../klecks/kl-types';
import { backgroundLayerName, BACKGROUNDS, drawBackground } from './background';
import { cutCircle, drawFrame, FRAMES } from './frame';
import type {
    TPortraitApi,
    TPortraitBlankLayer,
    TPortraitSelectShape,
    TPortraitTool,
} from './portrait-api';

const CANVAS_SIZE = 1024;
const FILL_TOLERANCE = 24;
let copyNow: (() => Promise<void>) | undefined;
const SNAPSHOT_AFTER_MS = 1200;
const SNAPSHOT_AT_LEAST_EVERY_MS = 10_000; // while strokes keep coming
const PALETTE: [string, string][] = [
    ['Black', '#000000'],
    ['Gray', '#8a8a8a'],
    ['White', '#ffffff'],
    ['Brown', '#7a4a21'],
    ['Tan', '#c98f5a'],
    ['Peach', '#ffd2ad'],
    ['Pink', '#ff8fc0'],
    ['Purple', '#8c4fd1'],
    ['Red', '#e0262b'],
    ['Orange', '#ff8a1f'],
    ['Yellow', '#ffdc2e'],
    ['Lime', '#9bdc3c'],
    ['Green', '#1f8f43'],
    ['Sky', '#63c8f2'],
    ['Blue', '#2158d6'],
    ['Navy', '#1b2559'],
];

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = byId('stage');
const statusEl = byId('status');
const sizeInput = byId<HTMLInputElement>('size');
const colorInput = byId<HTMLInputElement>('color');
const actions = ['cancel', 'save', 'submit'].map((id) => byId<HTMLButtonElement>(id));

const send = (type: string, data: object = {}) =>
    window.parent.postMessage({ source: 'eights-portrait', type, ...data }, window.location.origin);
const toHex = (c: TRgb) =>
    '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const toRgb = (hex: string): TRgb => ({
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
});

function showStatus(text: string): void {
    statusEl.textContent = text;
    statusEl.hidden = !text;
    actions.slice(1).forEach((button) => (button.disabled = !!text));
}

// Players draw on a clear layer, so erasing and moving never touch the background.
// Only a new or cleared drawing gets these. A saved one opens with the layers it has.
function createBlankLayers(): TPortraitBlankLayer[] {
    return [
        [backgroundLayerName(BACKGROUNDS[0]), '#ffffff'],
        ['Drawing', 'transparent'],
    ].map(([name, fill]) => ({
        name,
        isVisible: true,
        opacity: 1,
        hasClipping: false,
        mixModeStr: 'source-over',
        image: { fill },
    }));
}

async function readDrawing(psd: Blob | undefined): Promise<TKlProject> {
    if (psd) {
        const agPsd = await loadAgPsd();
        const project = klPsdToKlProject(psdToKlPsd(agPsd.readPsd(await psd.arrayBuffer())));
        if (project.width !== CANVAS_SIZE || project.height !== CANVAS_SIZE) {
            throw new Error('Unexpected drawing size');
        }
        return project;
    }
    return {
        projectId: crypto.randomUUID(),
        width: CANVAS_SIZE,
        height: CANVAS_SIZE,
        layers: createBlankLayers(),
    };
}

function button(parent: HTMLElement, label: string, onClick: () => void, icon?: IconName) {
    const el = document.createElement('button');
    el.type = 'button';
    icon && el.append(getIconSvg(icon));
    el.append(label);
    el.onclick = onClick;
    parent.append(el);
    return el;
}

function start(project: TKlProject): void {
    let api: TPortraitApi | undefined;
    let tool: TPortraitTool = 'pen';
    let drawingTool: TPortraitTool = 'pen'; // what the color picker returns to

    const toolsEl = byId('tools');
    const toolButtons = new Map<TPortraitTool, HTMLButtonElement>();
    const addTool = (id: TPortraitTool, label: string, icon: IconName) =>
        toolButtons.set(
            id,
            button(toolsEl, label, () => api!.setTool(id), icon),
        );
    addTool('pen', 'Pen', 'brush-pen');
    addTool('eraser', 'Eraser', 'brush-eraser');
    addTool('fill', 'Fill', 'tool-fill');
    addTool('picker', 'Pick', 'tool-picker');
    const undoButton = button(toolsEl, 'Undo', () => api!.undo(), 'tool-undo');
    const redoButton = button(toolsEl, 'Redo', () => api!.redo(), 'tool-undo');
    redoButton.className = 'flip';
    addTool('select', 'Select', 'tool-select');

    // Layers has a place of its own beside the canvas. Only its two buttons open or close it.
    const layersEl = byId('layers');
    const layersButton = button(toolsEl, 'Layers', () => showLayers(layersEl.hidden), 'tab-layers');
    layersButton.setAttribute('aria-controls', 'layers');
    const showLayers = (isOpen: boolean) => {
        togglePanel(); // a gallery left open would cover the list
        layersEl.hidden = !isOpen;
        layersButton.setAttribute('aria-expanded', '' + isOpen);
        document.body.dataset.layers = isOpen ? 'open' : 'closed';
        api!.showLayers(isOpen);
    };
    layersButton.setAttribute('aria-expanded', 'false');

    // These open over the canvas, one at a time, and go away when drawing continues.
    // Background and Frame are galleries, not tools, so each shows the current choice.
    const viewButton = button(toolsEl, 'View', () => togglePanel('view'), 'tool-zoom-in');
    const galleryButton = (id: 'background' | 'frame', label: string) => {
        const el = button(byId('scene'), '', () => togglePanel(id));
        const swatch = document.createElement('canvas');
        swatch.width = swatch.height = 80;
        const name = document.createElement('b');
        name.textContent = label;
        const choice = document.createElement('span');
        el.append(swatch, name, ' ', choice); // read as "Background Meadow"
        return { el, swatch: swatch.getContext('2d')!, choice };
    };
    const backgroundGallery = galleryButton('background', 'Background');
    const frameGallery = galleryButton('frame', 'Frame');
    const panels = [
        { id: 'background', button: backgroundGallery.el },
        { id: 'frame', button: frameGallery.el },
        { id: 'view', button: viewButton },
    ].map((panel) => ({ ...panel, el: byId(panel.id) }));
    const togglePanel = (id?: string) =>
        panels.forEach((panel) => {
            const isOpen = panel.id === id && panel.el.hidden;
            panel.el.hidden = !isOpen;
            panel.button.setAttribute('aria-expanded', '' + isOpen);
        });
    panels.forEach((panel) => {
        panel.button.setAttribute('aria-controls', panel.id);
        panel.button.setAttribute('aria-expanded', 'false');
        // Opened from the keyboard, the focus goes to the current choice.
        panel.button.addEventListener('click', (event) => {
            if (event.detail === 0 && !panel.el.hidden) {
                const choices = 'button:enabled';
                const current = panel.el.querySelector<HTMLElement>('[aria-pressed=true]:enabled');
                (current ?? panel.el.querySelector<HTMLElement>(choices))?.focus();
            }
        });
    });
    // Escape closes the gallery first. Only the next one cancels a move.
    window.addEventListener(
        'keydown',
        (event) => {
            const open = event.key === 'Escape' && panels.find((panel) => !panel.el.hidden);
            if (open) {
                event.stopImmediatePropagation();
                event.preventDefault();
                togglePanel();
                open.button.focus();
            }
        },
        true,
    );

    // Selecting has its own controls, in the place of size and color.
    let isMoving = false;
    let canUndo = false;
    const brushOptions = byId('brush-options');
    const selectOptions = byId('select-options');
    const hint = byId('select-hint');
    const shapesEl = byId('select-shapes');
    const movingEl = byId('select-moving');
    const shapeButtons = (
        [
            ['lasso', 'Lasso', 'select-shape-lasso'],
            ['rect', 'Box', 'select-shape-rect'],
        ] as [TPortraitSelectShape, string, IconName][]
    ).map(([shape, label, icon]) => ({
        shape,
        el: button(shapesEl, label, () => setShape(shape), icon),
    }));
    const setShape = (shape: TPortraitSelectShape) => {
        api!.setSelectShape(shape);
        shapeButtons.forEach((b) => b.el.setAttribute('aria-pressed', '' + (b.shape === shape)));
    };
    button(shapesEl, 'Whole layer', () => api!.moveLayer(), 'select-mode-move');
    button(movingEl, 'Apply', () => api!.applyMove()).className = 'main';
    button(movingEl, 'Cancel move', () => api!.cancelMove());
    const showSelect = (isEmpty = false) => {
        const isSelecting = tool === 'select';
        brushOptions.classList.toggle('off', isSelecting);
        selectOptions.classList.toggle('off', !isSelecting);
        shapesEl.hidden = isMoving;
        movingEl.hidden = !isMoving;
        undoButton.disabled = !canUndo && !isMoving;
        if (!isSelecting || !api) {
            return;
        }
        const layer = '“' + api.getLayerName() + '”';
        const text = isMoving
            ? 'Drag to move. Pull a corner to resize, or the blue dot to turn.'
            : isEmpty
              ? 'Nothing there on the ' + layer + ' layer. Use Layers to switch.'
              : 'Draw around something on the ' + layer + ' layer.';
        if (hint.textContent !== text) {
            hint.textContent = text;
        }
    };

    const paletteEl = byId('palette');
    const swatches = PALETTE.map(([name, hex]) => {
        const el = button(paletteEl, '', () => pickColor(hex));
        el.title = name;
        el.setAttribute('aria-label', name);
        el.style.background = hex;
        return { el, hex };
    });
    const pickColor = (hex: string) => {
        api!.setColor(toRgb(hex));
        if (tool === 'eraser' || tool === 'picker' || tool === 'hand') {
            api!.setTool(drawingTool);
        }
    };
    const showColor = (hex: string) => {
        colorInput.value = hex;
        swatches.forEach((s) => s.el.setAttribute('aria-pressed', '' + (s.hex === hex)));
    };
    colorInput.oninput = () => pickColor(colorInput.value);

    const setSize = () => {
        const radius = 1.5 + (Number(sizeInput.value) / 100) ** 2 * 70;
        api!.setSize(radius);
        const dot = byId('dot').firstElementChild as HTMLElement;
        dot.style.width = dot.style.height = Math.max(2, radius * 0.6) + 'px';
    };

    const app = new KlApp({
        project,
        embed: { url: '', onSubmit: () => {} },
        portrait: {
            parent: stage,
            createBlankLayers,
            fillTolerance: FILL_TOLERANCE,
            onTool: (next) => {
                tool = next;
                if (next === 'pen' || next === 'fill') {
                    drawingTool = next;
                }
                toolButtons.forEach((el, id) => el.setAttribute('aria-pressed', '' + (id === next)));
                moveButton?.setAttribute('aria-pressed', '' + (next === 'hand'));
                showSelect();
            },
            onColor: (color) => showColor(toHex(color)),
            onPicked: () => tool === 'picker' && api!.setTool(drawingTool),
            onUndoRedo: (hasUndo, hasRedo) => {
                canUndo = hasUndo;
                redoButton.disabled = !hasRedo;
                showSelect();
            },
            onMoving: (next) => {
                isMoving = next;
                showSelect();
            },
            onNothingSelected: () => showSelect(true),
        },
    });
    api = app.portraitApi!;
    stage.append(app.getElement());

    const layersTitle = document.createElement('h2');
    layersTitle.textContent = 'Layers';
    const closeLayers = button(layersEl, 'Close', () => {
        showLayers(false);
        layersButton.focus();
    });
    closeLayers.id = 'close-layers';
    closeLayers.setAttribute('aria-label', 'Close layers');
    layersEl.append(layersTitle, api.layersEl);
    const viewEl = byId('view');
    button(viewEl, 'Fit to screen', () => api!.fit());
    button(viewEl, 'Zoom in', () => api!.zoom(1.5));
    button(viewEl, 'Zoom out', () => api!.zoom(1 / 1.5));
    const moveButton = button(viewEl, 'Move around', () => {
        api!.setTool('hand');
        togglePanel();
    });
    button(viewEl, 'Clear drawing', () => {
        togglePanel();
        if (window.confirm('Clear the whole drawing? You can still undo it.')) {
            api!.clear();
        }
    });

    const backgroundsEl = byId('backgrounds');
    const backgroundButtons = BACKGROUNDS.map((background) => {
        const el = button(backgroundsEl, background.label, () => api!.setBackground(background));
        const thumb = document.createElement('canvas');
        thumb.width = thumb.height = 120;
        drawBackground(thumb.getContext('2d')!, background);
        el.prepend(thumb);
        el.setAttribute('aria-label', background.label + ' background'); // White is also a color
        return { id: background.id, el };
    });
    const showBackground = () => {
        const current = api!.getBackground();
        backgroundsEl.hidden = !current;
        byId('no-background').hidden = !!current;
        byId('clear-note').hidden = current !== 'clear';
        backgroundButtons.forEach((b) => b.el.setAttribute('aria-pressed', '' + (b.id === current)));
    };

    const noFrameButton = button(byId('frame'), 'No frame', () => api!.setFrame(undefined));
    byId('frame').prepend(noFrameButton);
    const frameButtons = FRAMES.map((frame) => {
        const el = button(byId('frames'), frame.label, () => api!.setFrame(frame));
        const thumb = document.createElement('canvas');
        thumb.width = thumb.height = 120;
        const ctx = thumb.getContext('2d')!;
        ctx.fillStyle = '#a5dcf7';
        ctx.fillRect(0, 0, 120, 120);
        frame.shape === 'circle' && cutCircle(ctx, 120, 120);
        const art = document.createElement('canvas');
        art.width = art.height = 120;
        drawFrame(art.getContext('2d')!, frame);
        ctx.drawImage(art, 0, 0);
        el.prepend(thumb);
        el.setAttribute('aria-label', `${frame.label} ${frame.shape} frame`);
        return { frame, el };
    });
    const showFrame = () => {
        const current = api!.getFrame();
        noFrameButton.setAttribute('aria-pressed', '' + !current);
        const isFull = !api!.canHaveFrame();
        byId('corner-note').hidden = current?.shape !== 'circle';
        byId('full-note').hidden = !isFull;
        frameButtons.forEach((b) => {
            b.el.setAttribute('aria-pressed', '' + (b.frame === current));
            b.el.disabled = isFull;
        });
    };

    // The swatches show the drawing's own background and frame.
    let shownScene = '';
    const showScene = () => {
        showBackground();
        showFrame();
        const background = BACKGROUNDS.find((b) => b.id === api!.getBackground());
        const frame = api!.getFrame();
        const scene = [background?.id, frame?.label, frame?.shape].join();
        if (scene === shownScene) {
            return;
        }
        shownScene = scene;
        // A drawing from before backgrounds has its white painted in.
        backgroundGallery.choice.textContent = background?.label ?? 'Painted in';
        frameGallery.choice.textContent = frame ? `${frame.label} ${frame.shape}` : 'None';
        for (const { swatch } of [backgroundGallery, frameGallery]) {
            swatch.clearRect(0, 0, 80, 80);
            drawBackground(swatch, background ?? BACKGROUNDS[0]);
        }
        frameGallery.el.dataset.empty = '' + !frame;
        if (frame) {
            const art = document.createElement('canvas');
            art.width = art.height = 80;
            drawFrame(art.getContext('2d')!, frame);
            frame.shape === 'circle' && cutCircle(frameGallery.swatch, 80, 80);
            frameGallery.swatch.drawImage(art, 0, 0);
        }
    };
    showScene();
    api.onChange(showScene);

    stage.addEventListener('pointerdown', () => togglePanel(), true);
    // Drawing uses pointer events. Without this, a browser can read a quick stroke as a
    // scroll that is still moving, and the next tap on a color only stops it.
    // Klecks' own Deselect control sits on the canvas and still needs its click.
    stage.addEventListener(
        'touchstart',
        (event) => (event.target as Element).closest('[title]') || event.preventDefault(),
        { passive: false },
    );

    undoButton.disabled = redoButton.disabled = true;
    showColor('#000000');
    sizeInput.value = '30';
    sizeInput.oninput = setSize;
    setSize();
    setShape('lasso');
    showSelect();
    api.onChange(() => showSelect()); // the active layer may have changed
    new ResizeObserver(() =>
        document.body.style.setProperty('--controls-height', byId('controls').offsetHeight + 'px'),
    ).observe(byId('controls'));

    // ---- changes and saving ----
    let snapshotTimer = 0;
    let snapshotCount = api.getChangeCount();
    let snapshotAt = performance.now();
    let snapshotTook = 0;
    let isBusy = false;

    const sendSnapshot = async (isRequested = false) => {
        window.clearTimeout(snapshotTimer);
        snapshotTimer = 0;
        snapshotCount = api!.getChangeCount();
        const startedAt = performance.now();
        const psd = await app.getPSD();
        snapshotAt = performance.now();
        snapshotTook = snapshotAt - startedAt;
        send('changed', { psd, isRequested });
    };

    // Eights keeps the latest snapshot on this device in case the tab is lost.
    const snapshot = async () => {
        window.clearTimeout(snapshotTimer);
        snapshotTimer = 0;
        if (isBusy || snapshotCount === api!.getChangeCount()) {
            return;
        }
        if (app.isDrawing()) {
            snapshotTimer = window.setTimeout(snapshot, 100);
            return;
        }
        await sendSnapshot();
    };
    api.onChange(() => {
        if (snapshotCount === api!.getChangeCount()) {
            return;
        }
        send('changed');
        // Each stroke postpones the copy, but not forever. Large drawings take
        // longer to copy, so they are copied less often.
        const limit = Math.max(SNAPSHOT_AT_LEAST_EVERY_MS, snapshotTook * 20);
        if (snapshotTimer && performance.now() - snapshotAt > limit) {
            return;
        }
        window.clearTimeout(snapshotTimer);
        snapshotTimer = window.setTimeout(snapshot, SNAPSHOT_AFTER_MS);
    });
    document.addEventListener('visibilitychange', () => document.hidden && snapshot());

    // Eights asks before the game moves this player on. Let a stroke finish first.
    copyNow = async () => {
        for (let i = 0; i < 40 && app.isDrawing(); i++) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await sendSnapshot(true);
    };

    const deliver = async (type: 'save' | 'submit') => {
        if (isBusy || app.isDrawing()) {
            return;
        }
        isBusy = true;
        api!.applyMove();
        showStatus('Preparing your drawing...');
        // let the message paint before the main thread is busy
        await new Promise((resolve) => setTimeout(resolve, 30));
        // Eights now has this drawing. Only later changes count as unsaved.
        window.clearTimeout(snapshotTimer);
        snapshotTimer = 0;
        snapshotCount = api!.getChangeCount();
        try {
            const psd = await app.getPSD();
            send(type, type === 'submit' ? { psd, png: await app.getPNG() } : { psd });
        } catch (e) {
            console.error(e);
            send('error', { message: 'Could not prepare the drawing. Try again.' });
        } finally {
            isBusy = false;
            showStatus('');
        }
    };
    actions[1].onclick = () => deliver('save');
    actions[2].onclick = () => deliver('submit');
    showStatus('');
}

let isOpened = false;
window.addEventListener('message', async (event) => {
    if (
        event.source !== window.parent ||
        event.origin !== window.location.origin ||
        event.data?.source !== 'eights'
    ) {
        return;
    }
    if (event.data.type === 'copy') {
        void copyNow?.().catch(console.error);
        return;
    }
    if (event.data.type !== 'open' || isOpened) {
        return;
    }
    isOpened = true;
    byId('name').textContent = event.data.name ?? '';
    // The form that opened this keeps the drawing until its combatant is saved.
    if (event.data.isHeld) {
        actions[1].hidden = true;
        actions[2].textContent = 'Done';
    }
    try {
        start(await readDrawing(event.data.psd));
        send('changed', { opened: true });
    } catch (e) {
        console.error(e);
        showStatus('This drawing could not be opened.');
        send('error', { message: 'This drawing could not be opened.', fatal: true });
    }
});
actions[0].onclick = () => send('cancel');
actions[1].disabled = actions[2].disabled = true;
initIconCss();
send('ready');
// Needed for the first snapshot. Loading it early also keeps saving quick.
void loadAgPsd();
