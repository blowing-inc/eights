import type { TKlProjectLayer, TRgb } from '../klecks/kl-types';
import type { TBackground, TBackgroundId } from './background';
import type { TFrame } from './frame';

export type TPortraitTool = 'pen' | 'eraser' | 'fill' | 'picker' | 'select' | 'hand';
export type TPortraitSelectShape = 'lasso' | 'rect';
export type TPortraitBlankLayer = TKlProjectLayer & { image: { fill: string } };

/** What the compact controls give KlApp. */
export type TPortraitOptions = {
    parent: HTMLElement; // the canvas fills this element
    fillTolerance: number; // 0 - 255
    createBlankLayers: () => TPortraitBlankLayer[]; // what an empty drawing is made of, bottom first
    onTool: (tool: TPortraitTool) => void;
    onColor: (color: TRgb) => void;
    onPicked: () => void;
    onUndoRedo: (canUndo: boolean, canRedo: boolean) => void;
    onMoving: (isMoving: boolean) => void; // a selection can be dragged
    onNothingSelected: () => void; // the active layer is empty there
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
    setSelectShape: (shape: TPortraitSelectShape) => void;
    moveLayer: () => void; // everything on the active layer
    applyMove: () => void;
    cancelMove: () => void;
    getLayerName: () => string;
    getBackground: () => TBackgroundId | undefined; // none in drawings from before backgrounds
    setBackground: (background: TBackground) => void;
    getFrame: () => TFrame | undefined; // the visible one
    canHaveFrame: () => boolean; // false when every layer is in use and none is a frame
    setFrame: (frame: TFrame | undefined) => void;
    layersEl: HTMLElement;
    showLayers: (isVisible: boolean) => void;
    getChangeCount: () => number;
    onChange: (listener: () => void) => void;
};
