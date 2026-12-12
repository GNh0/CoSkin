/** Colors are `#rrggbb` strings. */
export function blendColors(
  foreground: string,
  background: string,
  opacity: number,
): string;
export function contrastRatio(left: string, right: string): number;
export function readableThemeColor(
  accent: string,
  background: string | string[],
): string;
/** `pixels` is RGBA data such as `ImageData.data`. */
export function paletteFromPixels(pixels: Uint8ClampedArray | number[]): {
  accent: string;
  background: string;
  bounds: [string, string];
};
