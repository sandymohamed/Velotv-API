const { connectDatabase } = require('../src/config/database');

async function test(name, callback) {
  try {
    const result = await callback();
    console.log(`PASS: ${name}`, result ?? '');
  } catch (error) {
    console.log(`FAIL: ${name}`);
    console.log('  Code:', error.code || error.name);
    console.log('  Message:', error.message);
  }
}

async function main() {
  let pool;

  try {
    pool = await connectDatabase();

    await test('Database connection', async () => {
      const [rows] = await pool.execute(
        'SELECT VERSION() AS version'
      );
      return { version: rows[0]?.version };
    });

    for (const offset of [0, 1]) {
      await test(`execute LIMIT/OFFSET - offset ${offset}`, async () => {
        const [rows] = await pool.execute(
          'SELECT 1 AS marker LIMIT 50 OFFSET ?',
          [offset]
        );
        return { returnedRows: rows.length };
      });

      await test(`query LIMIT/OFFSET - offset ${offset}`, async () => {
        const [rows] = await pool.query(
          'SELECT 1 AS marker LIMIT 50 OFFSET ?',
          [offset]
        );
        return { returnedRows: rows.length };
      });
    }

    await test('Original testing collation expression', async () => {
      const [rows] = await pool.execute(`
        SELECT CONCAT(LEFT(d.device_digest, 8), '…') AS device_ref
        FROM velotv_testing_devices d
        LIMIT 1
      `);
      return { returnedRows: rows.length };
    });

    await test('UTF8MB4 conversion candidate', async () => {
      const [rows] = await pool.execute(`
        SELECT CONCAT(
          CONVERT(LEFT(d.device_digest, 8) USING utf8mb4),
          '…'
        ) AS device_ref
        FROM velotv_testing_devices d
        LIMIT 1
      `);
      return { returnedRows: rows.length };
    });

  } catch (error) {
    console.error('TEST SETUP FAILED:', error.code || error.message);
    process.exitCode = 1;
  } finally {
    if (pool) await pool.end();
  }
}

main();
