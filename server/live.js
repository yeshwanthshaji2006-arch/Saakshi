'use strict';
// Live updates to open screens, using Server-Sent Events. Messages are small
// hints such as "ring". The app then loads the details through the normal,
// access-checked routes. With a database, messages reach screens connected to
// any server. Without one, there is only this server.

const HEARTBEAT_MS = 25000;
const MAX_PER_USER = 6;
// Hosts such as Vercel end long requests. Closing just before that lets the
// browser reconnect straight away.
const HOSTED_LIFE_MS = 280000;
const CLOSE = 'close-screens';

function createLive({ database = null } = {}) {
  const channels = new Map(); // channel -> Set of open responses
  const listener = database && database.createListener({
    onMessage: ({ channel, message }) => deliver(channel, message),
    onRestored: () => [...channels.keys()].forEach((channel) => deliver(channel, { type: 'changed' })),
  });

  async function connect(channel, req, res) {
    if (listener) await listener.start(); // ready first, so no message is missed
    const open = channels.get(channel) || new Set();
    if (open.size >= MAX_PER_USER) [...open][0].end();
    channels.set(channel, open);
    open.add(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write(`retry: ${database ? 500 : 2000}\ndata: {"type":"connected"}\n\n`);
    const timer = setInterval(() => res.write(': still here\n\n'), HEARTBEAT_MS);
    const lifeTimer = database ? setTimeout(() => res.end(), HOSTED_LIFE_MS) : null;
    const tidy = () => {
      clearInterval(timer);
      clearTimeout(lifeTimer);
      open.delete(res);
      if (!open.size && channels.get(channel) === open) channels.delete(channel);
      if (listener && !channels.size) listener.stop();
    };
    res.on('error', () => {});
    res.on('close', tidy);
    if (res.destroyed) tidy(); // it closed while the listener was starting
  }

  function deliver(channel, message) {
    for (const res of channels.get(channel) || []) {
      if (message.type === CLOSE) res.end();
      else res.write(`data: ${JSON.stringify(message)}\n\n`);
    }
  }

  function send(channel, message) {
    if (database) return database.publish({ channel, message });
    deliver(channel, message);
    return Promise.resolve();
  }

  return {
    connect,
    send,
    close: (channel) => send(channel, { type: CLOSE }),
    isOnline: (channel) => channels.has(channel),
    closeAll: () => [...channels.keys()].forEach((channel) => deliver(channel, { type: CLOSE })),
  };
}

module.exports = { createLive };
