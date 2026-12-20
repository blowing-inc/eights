# Eights Portrait Editor

The drawing page players open to draw a combatant. It is a small, pinned fork of
[Klecks](https://github.com/bitbof/klecks) (MIT), the painting application behind Kleki.com.
Do not use the Kleki name for it. The license does not cover that name.

The decisions behind it are in [the plan](../docs/eights-klecks-portrait-plan.txt).

## What is here

| Path | Purpose |
|---|---|
| `klecks.patch` | Every change to Klecks' own files |
| `src/` | New files: the page, its controls, the message handling and the fill |
| `build.js` | Fetches Klecks, applies both, and writes `public/portrait-editor/` |
| `../public/portrait-editor/` | The committed build, with `LICENSES.txt` |

The build is committed so `npm run build` needs no network and no Klecks toolchain. Never edit it by hand.

**Upstream commit:** `b86ba7d0edb2c48ad21ca58aae4775fccf329632` (2026-11-12), the one the plan examined.

## Build

```bash
node portrait-editor/build.js
npm run test -- portrait-editor && npm run test:browser -- portrait-editor
```

Needs Node 24, Git and npm. The same commit gives identical files each time.
`--klecks <checkout>` reads the commit from a local clone. `--out <dir>` builds elsewhere.

## Update Klecks

1. Change `COMMIT` in `build.js`.
2. In a Klecks checkout at that commit, run `git apply --3way klecks.patch`, resolve conflicts, and save
   `git diff` over `klecks.patch`.
3. Compare `licenses.ts` and the dependencies with `BUNDLED` in `build.js`.
4. Build, run the tests above, and open a drawing saved by the old version.

## Changes to Klecks

- `kl-canvas.ts`: 8 layers instead of 16, with the background and frame included. New `portraitFill`, which fills line edges without a
  halo, `setPortraitBackground` and `setPortraitFrame`.
- `layer-compositor.ts`: cuts the corners for a round frame. The view, the PNG and the PSD preview all use it.
- `project-to-composed.ts`, `kl-canvas.ts`: the active layer in the history is never the background or the frame. Klecks
  records each stroke on that layer, so Undo would otherwise miss it.
- `kl-app.ts`: an optional `portrait` mode. It hides Klecks' own toolbars, sizes the canvas to its parent
  element, limits shortcuts to the offered tools, and leaves unsaved-work warnings to Eights.
- `line-smoothing.ts`: a stroke ends where the pointer was lifted. Klecks stops short when a quick stroke ends,
  which left outlines open and let fills leak.
- `kl-app-select.ts`: in `portrait` mode a selection can be moved as soon as it is drawn and is gone when the move
  ends. It never becomes an undo step, so one Undo reverts one move. Klecks keeps selections as masks for painting,
  which would leave a player wondering why the pen stopped working.
- `kl-canvas-to-psd-blob.ts`: a copy made during a move shows the moved pixels where the player sees them.
- `free-transform.ts`: a class on the handles, so `portrait.css` can give fingers a larger target.
- `easel.config.ts`: no double-tap to fit the view. Waiting for a second tap delayed every fill and dot by 300 ms,
  so a fill could land in the next color. The View panel has a Fit button.
- `layers-ui.ts`: in `portrait` mode the panel has no blending, clipping or advanced merge menu, and the background and frame are locked.
  Rows take the keyboard focus and keep it when the list is redrawn, and have a grip for dragging.
- `easel.ts`: `isFitted`, so resizing the page refits the canvas only if the player has not zoomed.

Filters, shapes, text, warping, image import and the other brushes are hidden, not removed, which keeps the patch small.

## Layers

`createBlankLayers` in `portrait.ts` starts a new drawing with a white background layer and a clear `Drawing` layer
above it. The top layer is active when a drawing opens. Saved drawings open with exactly the layers they have,
including older ones with a single white `Drawing` layer, where erasing still paints white.

The Layers list stays open until its **Close** or **Layers** button is pressed. It is a row or column of the page grid,
so it never covers the canvas: above the tools on upright screens, below them in landscape. The canvas fits itself to
the space left, unless the player has zoomed. On the shortest screens, size and colors share one row while it is open.
A finger scrolls the list or taps a layer, and drags one by its grip. Layers can be shown, selected, added, removed,
merged and renamed from the keyboard. Reordering and opacity still need a pointer, as in Klecks.

## Galleries

Background and Frame are choices, not tools, so they sit in a tray of their own (`#scene`). Each button shows its name and
a small picture of the current choice, drawn by the same code as the drawing itself. They and View open over the canvas
and close when drawing continues or on Escape.

## Backgrounds

`background.ts` draws each background in code from flat colors, so there are no image files and a saved drawing grows by
at most about 0.2 MB. To add one, add it to `BACKGROUNDS`. Keep the names of existing ones, because saved drawings rely on them.

The background is an ordinary PSD layer, the lowest one, named `Background · Sunburst` and so on. The name is how the
editor knows it again. The separator keeps it apart from a layer that a player called "Background". While it is there:

- It can be hidden but not selected, drawn on, moved, merged, renamed or removed (`countLockedLayers`).
- A shape in it never stops a fill, because Fill looks only at the selected layer.
- Choosing another is one undo step. Clear drawing keeps it.
- It counts toward the limit of eight layers.

Older drawings have no such layer and are never given one. Their white is part of the drawing and would cover it.
A clear background gives a transparent PNG. Cards then show their own color behind it, which is dark in the dark theme.

## Frames

`frame.ts` draws each frame in code, as square and as circle. To add one, add it to `STYLES`. Keep existing names here too.

A frame is the top PSD layer, named `Frame · Gold circle` and so on. It is locked like the background, can be added to any
drawing, including older ones, and is added, replaced or removed in one undo step. Clear drawing keeps it.

It counts toward the eight layers, so no file ever has more. When all eight are in use and none is a frame, the Frame
panel says how to make room and its choices are off. The editor never merges or drops a layer by itself. A frame that is
already there can always be replaced or removed.

A circle makes everything outside it transparent, but only when the layers are combined. The layers themselves stay whole in
the PSD and in recovery copies, so removing the frame brings the corners back exactly. Other PSD programs show the layers
without the cut.

## Select and move

**Select** is Klecks' own lasso, box and transform tool. Drawing around something on the active layer opens the box to
drag, resize or turn it. **Apply**, Enter, another tool, another layer, saving and submitting all finish the move.
**Cancel move**, Escape and Undo put it back. An open move is part of the local recovery copy.

## Messages

Both sides check the sender's window and origin. Drawings travel as Blobs. The editor never receives a
session token, a storage address or game state.

| Direction | Message |
|---|---|
| Editor to Eights | `ready`, `changed`, `save {psd}`, `submit {psd, png}`, `cancel`, `error {message, fatal}` |
| Eights to editor | `open {name, psd, isHeld}`, `copy` |

`changed` carries a `psd` after a short pause in drawing, and about every ten seconds while strokes keep coming.
Eights keeps it as the local recovery copy. `copy` asks for one at once, before the game moves the player on.

`isHeld` means the combatant has no saved record yet, or its form is still open. Eights holds the drawing on the device
until the form is saved, so the editor hides "Save for later" and its submit button reads "Done".

The page is on the Eights origin, so the browser does not stop its code from reading Eights' own storage.
It is pinned, self-hosted and limited by a content security policy that only allows its own files. Review changes to it like any other Eights code.

Touches on the canvas never become browser gestures. Otherwise Chromium reads a quick stroke as a scroll that is
still moving and ignores the next tap on a color.

## Trial results (2026-12-18)

Measured in headless Chromium and WebKit in a container, not on a phone.

| Question | Result |
|---|---|
| PSD round trip | Layer order, names, visibility and pixels identical in a separate browser. Opacity rounds to 1/255. **PSD is the saved format.** |
| Open and reopen | 0.26 to 0.38 s to open. Five reopens without reloading Eights, nothing left behind |
| Download when opened | 1.2 MB, about 330 KB compressed |
| File sizes, six-layer drawing | PSD 0.5 MB, 1024 px PNG 54 to 84 KB, 512 px PNG 26 to 35 KB |
| File sizes, eight layers of dense noise | PSD 14 MB, taking 5.4 s to write in Chromium and 0.5 s in WebKit |
| Memory | About 5 MB of page heap, unchanged after nine openings. Canvas memory is not included |

Fill comparison on one drawing with thin, medium and thick curves and diagonals. The numbers are pixels that differ
visibly from a perfect fill, at canvas size and card size (Chromium, WebKit was similar).

| Fill | Canvas | Card |
|---|---|---|
| Klecks default, 20% tolerance | 4956 | 2106 |
| 50% tolerance | 4956 | 1356 |
| 80% tolerance | 5188 | 2564 |
| 20%, Grow 1 | 15863 | 5634 |
| 20%, Grow 2 | 24936 | 7580 |
| **`edge-fill.ts`** | **0** | **0** |
| `edge-fill.ts`, recolored through navy and brown | 0 | 0 |
| Separate Lines and Colors layers, Grow 2 | 0 | 0 |

No Klecks setting removes the halo on a single layer, and Grow eats the outline. `edge-fill.ts` works out how much of each
edge pixel is line and replaces only the rest. That makes separate Lines and Colors layers unnecessary, so lines and fills
share the `Drawing` layer.

Fill works as if the selected layer were the only one. Its pixels alone decide where the fill starts and stops and how the
edges are smoothed, so artwork above or below never blocks it or leaves a fringe. The other side of that: on an empty
layer under an outline drawn on another layer, Fill covers everything. Use Fill on the layer that holds the outline.

Gaps in an outline still leak, as in any flood fill. Parts of a line thinner than the smallest pen can pick up some of the old color
when recolored from a very dark one.
