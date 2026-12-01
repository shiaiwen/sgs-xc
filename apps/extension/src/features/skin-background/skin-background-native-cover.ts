/** 皮肤背景正在显示时，游戏再铺自己的底图，由这里立刻盖回去。 */
let coverNativeWallpaperNow: (() => void) | null = null;
/** 自己的图已经铺在画面上。这时游戏再画默认图，会从自己的图上面闪出来。 */
let nativeWallpaperCoveredNow: (() => boolean) | null = null;
/** 正在显示的自己的图地址。游戏要铺默认图时改铺这张。 */
let presentedWallpaperUrlNow: (() => string) | null = null;

export function setNativeWallpaperCover(cover: (() => void) | null): void {
  coverNativeWallpaperNow = cover;
}

export function setNativeWallpaperCovered(covered: (() => boolean) | null): void {
  nativeWallpaperCoveredNow = covered;
}

export function setPresentedWallpaperUrl(presentedUrl: (() => string) | null): void {
  presentedWallpaperUrlNow = presentedUrl;
}

export function coverNativeWallpaper(): void {
  coverNativeWallpaperNow?.();
}

/** 自己的背景已经在显示。游戏这次要铺的默认图不能再画上去。 */
export function nativeWallpaperCovered(): boolean {
  return nativeWallpaperCoveredNow?.() === true;
}

/** 有地址时，游戏这次铺的静态底图要换成这张，避免闪出默认图。 */
export function presentedWallpaperUrl(): string {
  return presentedWallpaperUrlNow?.() ?? '';
}
