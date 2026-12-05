/** 退出请求期间旧牌局仍在显示；实际场景换掉后立即停止沿用旧背景。 */
export function shouldKeepMatchBackground(
  hasMatchScene: boolean,
  leavingMatch: boolean,
  currentScene: unknown,
  outgoingScene: unknown
): boolean {
  return hasMatchScene && (!leavingMatch || (outgoingScene != null && currentScene === outgoingScene));
}
