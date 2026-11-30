'use strict';
// Runs Saakshi on Vercel, with Postgres instead of files. Docker does not use this.

const { attachDatabasePool, waitUntil } = require('@vercel/functions');
const { createApp } = require('../server/index');
const { createDatabase } = require('../server/db');

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is needed. Connect a Postgres database to this project.');

const database = createDatabase({
  url: process.env.DATABASE_URL,
  directUrl: process.env.DATABASE_URL_UNPOOLED, // live messages need a direct connection
  onPool: attachDatabasePool,
});

module.exports = createApp({ database, background: waitUntil });
