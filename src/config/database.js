const mysql = require('mysql2/promise');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');

function parseDatabaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('DATABASE_URL must be a valid MySQL URI');
  }

  const database = decodeURIComponent(url.pathname.slice(1));
  if (url.protocol !== 'mysql:' || !url.username || !url.hostname ||
      !/^[a-z][a-z0-9_]{0,63}$/i.test(database)) {
    throw new Error('DATABASE_URL must be a MySQL URI with a valid database name');
  }

  return { url, database };
}

async function loadCaCertificate(env) {
  if (env.DB_CA_PEM) return env.DB_CA_PEM.replace(/\\n/g, '\n').trim();
  if (env.DB_CA_FILE) {
    const file = resolve(env.DB_CA_FILE);
    try {
      return (await readFile(file, 'utf8')).trim();
    } catch (error) {
      throw new Error('Unable to read DB_CA_FILE: ' + file, { cause: error });
    }
  }
  return undefined;
}

async function buildDatabaseOptions(env = process.env) {
  const { url, database } = parseDatabaseUrl(env.DATABASE_URL);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  const sslMode = (env.DB_SSL || 'require').toLowerCase();

  if (!['require', 'disable'].includes(sslMode)) {
    throw new Error('DB_SSL must be either require or disable');
  }
  if (sslMode === 'disable' && (!local || env.NODE_ENV === 'production')) {
    throw new Error('Plaintext MySQL is local development only');
  }

  const ca = sslMode === 'require' ? await loadCaCertificate(env) : undefined;
  const options = {
    host,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    port: Number(url.port || 3306),
    multipleStatements: false,
    timezone: 'Z',
    charset: 'utf8mb4',
    connectTimeout: Number(env.DB_CONNECT_TIMEOUT_MS || 10000),
    ssl: sslMode === 'disable'
      ? undefined
      : {
        rejectUnauthorized: true,
        ...(ca ? { ca } : {}),
      },
  };

  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error('DATABASE_URL contains an invalid port');
  }

  return { options, database, local };
}

async function connectDatabase(env = process.env) {
  const { options, database } = await buildDatabaseOptions(env);

  if (env.DB_AUTO_CREATE === 'true') {
    const conn = await mysql.createConnection(options);
    try {
      await conn.query(`CREATE DATABASE IF NOT EXISTS ${mysql.escapeId(database)} CHARACTER SET utf8mb4`);
    } finally {
      await conn.end();
    }
  }

  return mysql.createPool({
    ...options,
    database,
    connectionLimit: Number(env.DB_CONNECTION_LIMIT || 10),
    queueLimit: Number(env.DB_QUEUE_LIMIT || 100),
    enableCleartextPlugin: true,
  });
}

async function transaction(pool, work) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const result = await work(db);
    await db.commit();
    return result;
  } catch (error) {
    try { await db.rollback(); } catch { db.destroy(); }
    throw error;
  } finally { db.release(); }
}

module.exports = { connectDatabase, transaction, buildDatabaseOptions };
