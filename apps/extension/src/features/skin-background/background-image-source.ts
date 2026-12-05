import { toWallpaperApplyImageUrl } from '../../const/wallpaper-skin-image-url.ts';

/** 背景优先使用官方壁纸全图，不能把皮肤展示图当作背景再放大。 */
export async function fetchBackgroundImage(
  url: string,
  fetchImage: typeof fetch = fetch
): Promise<{ response: Response; url: string } | null> {
  const urls = [...new Set([toWallpaperApplyImageUrl(url), url])].filter(Boolean);
  for (const candidate of urls) {
    try {
      const response = await fetchImage(candidate);
      if (response.ok) return { response, url: candidate };
    } catch {
      // 全图缺失或网络不可用时再尝试原地址。
    }
  }
  return null;
}
