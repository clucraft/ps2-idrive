'use strict';
/**
 * picture.js - how big the game's picture is drawn on the screen, and where across it.
 *
 * A PlayStation 2 game's picture is 448 lines high for most games (224 where a game draws only one of a TV's two
 * fields, 480 or 512 in others) and 512 or 640 pixels wide - and whatever its size, it was made to fill a TV
 * screen four wide to three high. The head unit's screen is far wider than that: 1920 x 720, less a column on
 * the left that the head unit keeps. So the picture is as high as the screen, and the setting "Picture width"
 * says how wide:
 *
 *   tv       four wide to three high, as a TV showed it: 960 x 720. Circles are round.
 *   wider    16 to 9: 1280 x 720. A third wider; right for a game set to its own wide-screen mode.
 *   full     all the room the screen has: about 1790 x 720. Everything is nearly twice as wide as it was meant.
 *
 * None of them shows more of the game unless the game itself is told to draw for a wide screen: a wider picture
 * is the same picture, stretched. Nothing is drawn finer than the console drew it. The stretching is the
 * graphics chip's (the renderer scales the image it is handed), so no width costs the app more than another.
 *
 *   size(pic, room, mode) -> { w, h }        pic: { w, h } as the emulator gives it; room: { w, h } free on the screen
 *   across(w, screen, left, panelAt, wanted) -> { x, side }
 *                                            at the right edge, with a panel left of it (side) when one is wanted
 *                                            and has room from panelAt on; else in the middle of what is free
 *
 * MIT. Runs on the head unit's Node 8.
 */
const MODES = ['tv', 'wider', 'full'];
const SHAPE = { tv: 4 / 3, wider: 16 / 9 };
const PANEL = 600;                  // screen pixels the panel beside the picture wants at least

function size(pic, room, mode) {
    if (!(pic.w > 0 && pic.h > 0 && room.w > 0 && room.h > 0)) return { w: 0, h: 0 };
    const h = Math.floor(room.h);
    const w = SHAPE[mode] ? Math.round(h * SHAPE[mode]) : mode === 'full' ? Math.floor(room.w) : Math.round(h * SHAPE.tv);
    return { w: Math.min(w, Math.floor(room.w)), h };
}

function across(w, screen, left, panelAt, wanted) {
    const side = !!wanted && screen - w - panelAt >= PANEL;
    return { x: side ? screen - w : left + Math.round((screen - left - w) / 2), side };
}

module.exports = { MODES, PANEL, size, across };
