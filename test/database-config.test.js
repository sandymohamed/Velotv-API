const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDatabaseOptions } = require('../src/config/database');

test('builds TLS options for a remote TiDB-compatible MySQL URL', async () => {
  const { options, database, local } = await buildDatabaseOptions({
    DATABASE_URL: 'mysql://user:pass@tidb.example.com:4000/velotv',
    NODE_ENV: 'production',
  });

  assert.equal(database, 'velotv');
  assert.equal(local, false);
  assert.equal(options.host, 'tidb.example.com');
  assert.equal(options.port, 4000);
  assert.equal(options.ssl.rejectUnauthorized, true);
});

test('allows local development without TLS only when explicitly disabled', async () => {
  const { options, local } = await buildDatabaseOptions({
    DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/velotv',
    DB_SSL: 'disable',
    NODE_ENV: 'development',
  });

  assert.equal(local, true);
  assert.equal(options.ssl, undefined);
});

test('rejects disabling TLS for a remote or production database', async () => {
  await assert.rejects(
    buildDatabaseOptions({
      DATABASE_URL: 'mysql://user:pass@tidb.example.com:4000/velotv',
      DB_SSL: 'disable',
      NODE_ENV: 'development',
    }),
    /Plaintext MySQL is local development only/
  );

  await assert.rejects(
    buildDatabaseOptions({
      DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/velotv',
      DB_SSL: 'disable',
      NODE_ENV: 'production',
    }),
    /Plaintext MySQL is local development only/
  );
});

test('rejects invalid database names and SSL modes', async () => {
  await assert.rejects(
    buildDatabaseOptions({ DATABASE_URL: 'mysql://user:pass@host:4000/Bad-Name' }),
    /valid database name/
  );
  await assert.rejects(
    buildDatabaseOptions({
      DATABASE_URL: 'mysql://user:pass@host:4000/velotv',
      DB_SSL: 'preferred',
    }),
    /DB_SSL must be either require or disable/
  );
});
