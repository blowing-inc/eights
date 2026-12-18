import type { TRgb } from '../klecks/kl-types';

export type TPortraitTool = 'pen' | 'eraser' | 'fill' | 'picker' | 'hand';

/** What the compact controls give KlApp. */
export type TPortraitOptions = {
    parent: HTMLElement; // the canvas fills this element
    fillTolerance: number; // 0 - 255
    onTool: (tool: TPortraitTool) => void;
    onColor: (color: TRgb) => void;
    onPicked: () => void;
    onUndoRedo: (canUndo: boolean, canRedo: boolean) => void;
};

/** What KlApp offers the compact controls. */
export type TPortraitApi = {
    setTool: (tool: TPortraitTool) => void;
    setColor: (color: TRgb) => void;
    setSize: (radius: number) => void;
    undo: () => void;
    redo: () => void;
    clear: () => void;
    fit: () => void;
    zoom: (factor: number) => void;
    layersEl: HTMLElement;
    showLayers: (isVisible: boolean) => void;
    getChangeCount: () => number;
    onChange: (listener: () => void) => void;
};
