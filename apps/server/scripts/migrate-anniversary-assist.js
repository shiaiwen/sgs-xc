import fs from 'node:fs';
import { inTransaction, getPool } from '../src/db.js';
import { ACTIVITY_LOCK_NAMESPACE, ACT_ID } from '../src/anniversary-assist/constants.js';

// 默认只打印迁移内容；只有运维显式传 --apply 才会连接数据库执行。
const schema = fs.readFileSync(new URL('../src/anniversary-assist/schema.sql', import.meta.url), 'utf8');
const schemaAlterDropCredit = fs.readFileSync(
  new URL('../src/anniversary-assist/schema-alter-drop-credit.sql', import.meta.url),
  'utf8'
);
const schemaAlterSimplifyStatus = fs.readFileSync(
  new URL('../src/anniversary-assist/schema-alter-simplify-status.sql', import.meta.url),
  'utf8'
);
const schemaAlterDropClosedReason = fs.readFileSync(
  new URL('../src/anniversary-assist/schema-alter-drop-closed-reason.sql', import.meta.url),
  'utf8'
);
const argumentsList = process.argv.slice(2);
if (argumentsList.some((value) => value !== '--apply')) throw new Error('只支持 --apply');
if (!argumentsList.includes('--apply')) {
  console.log(`${schema}\n\n-- 增量\n${schemaAlterDropCredit}\n\n${schemaAlterSimplifyStatus}\n\n${schemaAlterDropClosedReason}`);
} else {
  try {
    const legacyFile = 'data/anniversary-assist.json';
    if (fs.existsSync(legacyFile) && Object.keys(JSON.parse(fs.readFileSync(legacyFile, 'utf8')).scopes || {}).length) {
      throw new Error('检测到非空旧文件账本，需先离线审核并归档；本迁移未导入任何旧计数');
    }
    await inTransaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('anniversary-assist-schema'))");
      // 旧快照缺少可验证的凭据来源，不能静默把其中计数当成可靠账本导入。
      const oldTable = await client.query("SELECT to_regclass('anniversary_assist_snapshot') AS name");
      if (oldTable.rows[0]?.name) {
        const legacy = await client.query('SELECT document FROM anniversary_assist_snapshot');
        if (legacy.rows.some((row) => Object.keys(row.document?.scopes || {}).length)) {
          throw new Error('检测到非空旧快照，需先离线审核并归档；本迁移未导入任何旧计数');
        }
      }
      // 与接口共用活动锁，迁移期间不允许旧结构上的写事务穿插。
      await client.query('SELECT pg_advisory_xact_lock($1,$2)', [ACTIVITY_LOCK_NAMESPACE, ACT_ID]);
      await client.query(schema);
      await client.query(schemaAlterDropCredit);
      await client.query(schemaAlterSimplifyStatus);
      await client.query(schemaAlterDropClosedReason);
    });
    console.log('周年庆互助表迁移完成');
  } finally {
    await getPool().end();
  }
}
