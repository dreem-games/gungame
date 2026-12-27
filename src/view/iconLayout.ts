export const ICON_DISPLAY_BOX = { w: 140, h: 44 };

export const computeIconScale = (
    frameW: number,
    frameH: number,
    boxW = ICON_DISPLAY_BOX.w,
    boxH = ICON_DISPLAY_BOX.h
): number => (frameW > 0 && frameH > 0 ? Math.min(boxW / frameW, boxH / frameH) : 1);
