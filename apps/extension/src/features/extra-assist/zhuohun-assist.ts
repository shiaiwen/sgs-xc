/**
 * 魔张飞灼魂血量临界值：x血绿/y血黄/z血红。
 * 黄线为 floor(上限 / 3 * 2)，高于黄线即进入绿档，因此绿档起点为黄线 + 1。
 * 纯函数按体力上限实时计算，不维护任何灼魂状态记录。
 */

export function formatZhuohunLine(maxHp: number): string {
  if (!Number.isFinite(maxHp) || maxHp <= 0) return ''
  const limit = Math.floor(maxHp)
  const red = Math.max(1, Math.floor(limit / 3))
  const yellow = Math.max(red, Math.floor((limit / 3) * 2))
  const green = Math.min(limit, yellow + 1)
  return `${green}血绿/${yellow}血黄/${red}血红`
}
