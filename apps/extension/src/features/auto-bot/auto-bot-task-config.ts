/** 来自 Config_w 的百胜战功与官阶武将专精任务。 */
export interface AutoBotTaskConfig {
  achievements: readonly {
    id: number;
    generalId: number;
    description?: string;
    criteria: readonly { id: number; count: number }[];
  }[];
  skillAchievements?: readonly { id: number; generalId: number; description: string }[];
  officerTasks: readonly {
    id: number;
    taskId: number;
    generalId: number;
    required: number;
    level: number;
    /** 游戏里的前置任务 id；前置未领取时该任务不是当前任务。 */
    preTask: number;
  }[];
}

type Row = Record<string, unknown>;
const record = (value: unknown): Row => value !== null && typeof value === 'object' ? value as Row : {};
const rows = (value: unknown): unknown[] => value == null ? [] : Array.isArray(value) ? value : [value];
const positive = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

/** 对照 1.7.07 的百胜和武将专精配置：精确 flags=0x800，官阶任务按 taskid 关联。 */
export function buildAutoBotTaskConfig(achievementRaw: unknown, officerRaw: unknown, questRaw: unknown): AutoBotTaskConfig {
  const achievements: AutoBotTaskConfig['achievements'][number][] = [];
  const skillAchievements: NonNullable<AutoBotTaskConfig['skillAchievements']>[number][] = [];
  for (const raw of rows(record(record(achievementRaw).AchievementAll).Achievement)) {
    const row = record(raw);
    const attributes = { ...row, ...record(row._attributes) };
    const id = positive(attributes.Id ?? attributes.id);
    const generalId = positive(attributes.characterId);
    if (!id || !generalId) continue;
    const flags = Number(attributes.flags);
    const description = [attributes.desc, row.desc, attributes.description, attributes.name, row.name]
      .map(value => typeof value === 'string' ? value.trim() : '')
      .find(Boolean) ?? '';
    if (flags === 0x400 || flags === 0x401 || id === 0x4cd) {
      skillAchievements.push({ id, generalId, description });
    }
    if (flags !== 0x800) continue;
    const criteria = rows(row.CriteriaEntry ?? row.criteriaEntry).flatMap((rawCriterion) => {
      const criterion = record(rawCriterion);
      const fields = { ...criterion, ...record(criterion._attributes) };
      const criterionId = positive(fields.Id ?? fields.id);
      const count = positive(fields.count);
      return criterionId && count ? [{ id: criterionId, count }] : [];
    });
    if (criteria.length) achievements.push({ id, generalId, criteria, description });
  }

  const quests = new Map<number, { generalId: number; required: number }>();
  for (const raw of rows(record(record(questRaw).TaskAll).Task)) {
    const row = record(raw);
    const attributes = { ...row, ...record(row._attributes) };
    const conditionRow = record(row.ConditionReq);
    const condition = { ...conditionRow, ...record(conditionRow._attributes) };
    const id = positive(attributes.id ?? attributes.Id);
    const generalId = positive(condition.param2);
    const required = positive(condition.count);
    if (id && generalId && required && attributes.name === '武将专精' && Number(condition.reqType) === 2) {
      quests.set(id, { generalId, required });
    }
  }
  const officerTasks: AutoBotTaskConfig['officerTasks'][number][] = [];
  for (const raw of rows(record(record(officerRaw).root).task)) {
    const row = record(raw);
    const fields = { ...row, ...record(row._attributes) };
    const id = positive(fields.id);
    const taskId = positive(fields.taskid);
    const level = Number(fields.officer);
    const preTask = positive(fields.preTask ?? fields.preTaskid ?? fields.pre_task) ?? 0;
    const quest = taskId ? quests.get(taskId) : null;
    if (id && taskId && quest && fields.officer != null && Number.isSafeInteger(level) && level >= 0) {
      officerTasks.push({ id, taskId, ...quest, level, preTask });
    }
  }
  officerTasks.sort((a, b) => a.level - b.level || a.id - b.id);
  return { achievements, skillAchievements, officerTasks };
}
