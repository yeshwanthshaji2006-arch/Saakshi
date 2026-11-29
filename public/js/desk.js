// The practice counsellor desk. It has its own access code, and updates live.

import { el } from './core.js';

const $ = (id) => document.getElementById(id);
const NEXT = { new: ['contacted', 'Mark as contacted'], contacted: ['closed', 'Close request'] };
let events = null;

async function api(path, body) {
  const response = await fetch(`/api/desk/${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: response.status });
  return data;
}

function showSignIn() {
  events?.close();
  events = null;
  $('signin').hidden = false;
  $('desk').hidden = true;
  $('requests').replaceChildren();
}

const formatTime = (value) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const row = (label, value) => el('div', {}, el('dt', {}, label), el('dd', {}, value));

function requestCard(request) {
  const next = NEXT[request.status];
  const move = next && el('button', {
    type: 'button',
    class: 'btn primary',
    onclick: async () => {
      move.disabled = true;
      try {
        await api(`requests/${request.id}`, { status: next[0] });
      } catch (error) {
        $('message').textContent = error.message;
      }
      load();
    },
  }, next[1]);
  return el('article', { class: 'request' },
    el('dl', { class: 'figures' },
      row('Asked at', formatTime(request.requestedAt)), row('Safe callback time', formatTime(request.callbackAt)),
      row('Callback number', request.phone), row('Status', request.status)),
    move);
}

async function load() {
  try {
    const requests = await api('requests');
    $('signin').hidden = true;
    $('desk').hidden = false;
    $('requests').replaceChildren(...(requests.length ? requests.map(requestCard) : [el('p', { class: 'empty' }, 'There are no practice requests.')]));
    if (!events) {
      events = new EventSource('/api/desk/events');
      events.onmessage = (event) => { if (JSON.parse(event.data).type === 'changed') load(); };
      events.onerror = () => {
        if (events?.readyState !== EventSource.CLOSED) return;
        events = null;
        load(); // asks for the code again if this sign-in has ended
      };
    }
  } catch (error) {
    if (error.status === 401) showSignIn();
    else $('message').textContent = error.message;
  }
}

$('signin').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('message').textContent = '';
  try {
    await api('signin', { code: $('code').value.trim() });
    $('code').value = '';
    load();
  } catch (error) {
    $('message').textContent = error.message;
  }
});

$('signout').addEventListener('click', async () => {
  await api('signout', {}).catch(() => {});
  showSignIn();
});

load();
