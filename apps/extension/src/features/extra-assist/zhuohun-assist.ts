export function createZhuohunTracker() {
  const seats = new Map<number, { color: number; seen: Set<number> }>();
  return {
    reset: () => seats.clear(),
    update(id: number, hp: number, maxHp: number): string {
      if (!Number.isFinite(hp) || !Number.isFinite(maxHp) || maxHp <= 0) return '';
      const red = Math.floor(maxHp / 3);
      const yellow = Math.floor(maxHp * 2 / 3);
      const color = hp <= red ? 1 : hp <= yellow ? 2 : 3;
      const state = seats.get(id) ?? { color, seen: new Set<number>() };
      while (state.color !== color) {
        state.color += Math.sign(color - state.color);
        state.seen.add(state.color);
      }
      seats.set(id, state);
      return [
        yellow && `${yellow}血黄${state.seen.has(2) ? '[灼魂]' : ''}`,
        red && `${red}血红${state.seen.has(1) ? '[灼魂]' : ''}`
      ].filter(Boolean).join('\n');
    }
  };
}
