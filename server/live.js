'use strict';
// Live updates to open screens, using Server-Sent Events. Messages are small
// hints such as "ring". The app then loads the details through the normal,
// access-checked routes.

const HEARTBEAT_MS = 25000;
const MAX_PER_USER = 6;

function createLive() {
  const channels = new Map(); // channel -> Set of open responses

  function connect(channel, req, res) {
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
    res.write('retry: 2000\ndata: {"type":"connected"}\n\n');
    const timer = setInterval(() => res.write(': still here\n\n'), HEARTBEAT_MS);
    res.on('error', () => {});
    res.on('close', () => {
      clearInterval(timer);
      open.delete(res);
      if (!open.size && channels.get(channel) === open) channels.delete(channel);
    });
  }

  function send(channel, message) {
    for (const res of channels.get(channel) || []) res.write(`data: ${JSON.stringify(message)}\n\n`);
  }

  function close(channel) {
    for (const res of channels.get(channel) || []) res.end();
  }

  return {
    connect,
    send,
    close,
    isOnline: (channel) => channels.has(channel),
    closeAll: () => [...channels.keys()].forEach(close),
  };
}

module.exports = { createLive };
