'use strict';
// Permanent storage for hosting with no disk, such as Vercel. Docker uses
// files instead. Saved data becomes rows in one Postgres table.
//
// run() gives one action at a time, across every server, the newest data. All
// of its changes are saved together, or none are. Live messages are sent only
// if that save works.

const { Pool, Client } = require('pg');

const LOCK_ID = 48201601;
const CHANNEL = 'haazri_live';
const SETUP = `
  CREATE TABLE IF NOT EXISTS haazri_state (key text PRIMARY KEY, value text, version bigint NOT NULL);
  CREATE SEQUENCE IF NOT EXISTS haazri_version;
  CREATE INDEX IF NOT EXISTS haazri_state_version ON haazri_state (version);`;

function createDatabase({ url, directUrl, onPool = () => {} }) {
  const pool = new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 5000, connectionTimeoutMillis: 10000 });
  pool.on('error', () => {}); // an idle connection closed. The next action opens another.
  onPool(pool);

  const cache = new Map(); // only ever holds saved data
  let version = 0;
  let isReady = false;
  let changes = null; // this action's unsaved changes: key -> text, or null if removed
  let messages = null;
  let queue = Promise.resolve();

  function read(key) {
    if (!changes) throw new Error('Storage was used outside run()');
    return changes.has(key) ? changes.get(key) : cache.get(key) ?? null;
  }

  function write(key, text) {
    if (!changes) throw new Error('Storage was used outside run()');
    changes.set(key, text);
  }

  async function transaction(action) {
    const client = await pool.connect();
    let broken = null;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '15s'");
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
      if (!isReady) await client.query(SETUP);
      const { rows } = await client.query('SELECT key, value, version FROM haazri_state WHERE version > $1 ORDER BY version', [version]);
      for (const row of rows) {
        if (row.value === null) cache.delete(row.key);
        else cache.set(row.key, row.value);
        version = Number(row.version);
      }

      changes = new Map();
      messages = [];
      let result;
      let problem = null;
      try {
        result = await action();
      } catch (error) {
        problem = error; // still saved below, such as a count of wrong PINs
      }
      for (const [key, value] of changes) {
        await client.query(`INSERT INTO haazri_state (key, value, version) VALUES ($1, $2, nextval('haazri_version'))
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, version = EXCLUDED.version`, [key, value]);
      }
      for (const message of messages) await client.query('SELECT pg_notify($1, $2)', [CHANNEL, message]);
      await client.query('COMMIT');
      isReady = true;
      // The next action reads these rows back, so the cache always matches.
      if (problem) throw Object.assign(problem, { wasSaved: true });
      return result;
    } catch (error) {
      if (!error.wasSaved) {
        broken = error;
        await client.query('ROLLBACK').catch(() => {});
      }
      throw error;
    } finally {
      changes = null;
      messages = null;
      client.release(broken || undefined);
    }
  }

  function run(action) {
    const job = queue.then(() => transaction(action));
    queue = job.catch(() => {});
    return job;
  }

  // During an action, messages wait for its save. Otherwise they go straight away.
  function publish(message) {
    const text = JSON.stringify(message);
    if (messages) messages.push(text);
    else return pool.query('SELECT pg_notify($1, $2)', [CHANNEL, text]).catch(() => {});
    return Promise.resolve();
  }

  // Listens for messages from every server while anyone has a screen open
  // here. After a break, onRestored tells those screens to load fresh data.
  function createListener({ onMessage, onRestored }) {
    let client = null;
    let starting = null;
    let wanted = false;

    async function open() {
      const next = new Client({ connectionString: directUrl || url, keepAlive: true, connectionTimeoutMillis: 10000 });
      next.on('error', () => {});
      next.on('notification', ({ payload }) => onMessage(JSON.parse(payload)));
      next.on('end', () => {
        if (client !== next) return;
        client = null;
        reopen();
      });
      await next.connect();
      await next.query(`LISTEN ${CHANNEL}`);
      client = next;
    }

    async function reopen() {
      while (wanted && !client) {
        try {
          await start();
          onRestored();
        } catch {
          await new Promise((resolve) => { setTimeout(resolve, 2000); });
        }
      }
    }

    function start() {
      wanted = true;
      if (client) return Promise.resolve();
      starting = starting || open().finally(() => { starting = null; });
      return starting;
    }

    function stop() {
      wanted = false;
      const old = client;
      client = null;
      old?.end().catch(() => {});
    }
    return { start, stop };
  }

  return { read, write, run, publish, createListener, end: () => pool.end() };
}

module.exports = { createDatabase };
