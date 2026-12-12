export function assetGuidance(
  target: string,
  layer: string,
  rectangle?: { width: number; height: number } | null,
): {
  width: number;
  height: number;
  aspect: string;
  recommended: string;
  gif: string;
  measured: boolean;
};
