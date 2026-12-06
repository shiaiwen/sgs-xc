/** 视频背景等第一帧可播放的最长时间。 */
export const BACKGROUND_VIDEO_CAN_PLAY_WAIT_MS = 500;

/**
 * 帧循环里两次往显卡传视频画面的最小间隔，约每秒三十次。
 * 比 1000/30 略小：60 赫兹屏幕两帧之间有抖动，留一点余量才能稳定地隔一帧传一次。
 */
export const BACKGROUND_VIDEO_MIN_FRAME_INTERVAL_MS = 32;

/**
 * 解码用的视频必须落在画面里，浏览器才会持续出帧。
 * 只留一个几乎看不见的点，游戏画布盖在上面。放到画面外时，过一会儿浏览器会把视频停掉。
 */
export const BACKGROUND_VIDEO_KEEPALIVE_EDGE_PX = 2;
export const BACKGROUND_VIDEO_KEEPALIVE_OPACITY = 0.01;

/** 视频被浏览器停掉或解码失败后，最少隔这么久再试一次，避免每一帧都重新加载。 */
export const BACKGROUND_VIDEO_RESUME_INTERVAL_MS = 1000;
