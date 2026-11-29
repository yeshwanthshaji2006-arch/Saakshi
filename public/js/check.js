// Runs the real system check on the server and lists every result.

import { el, icon } from './core.js';

const run = document.getElementById('run');
const result = document.getElementById('result');

run.addEventListener('click', async () => {
  run.disabled = true;
  result.replaceChildren(el('p', {}, 'Running…'));
  try {
    const response = await fetch('/api/system-check', { method: 'POST' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    result.replaceChildren(
      el('p', { class: `verdict ${data.passed === data.total ? 'good' : 'bad'}` },
        `${data.passed} of ${data.total} passed in ${(data.ms / 1000).toFixed(2)} seconds`),
      el('ul', { class: 'checks' }, data.results.map((item) => el('li', { class: item.ok ? '' : 'failed' },
        icon(item.ok ? 'check' : 'close'),
        el('strong', {}, `${item.title}: ${item.ok ? 'passed' : 'failed'}`),
        el('small', {}, `${item.ms} ms`),
        el('p', {}, item.detail)))));
  } catch (error) {
    result.replaceChildren(el('p', { class: 'verdict bad' }, error.message || 'The check could not run.'));
  }
  run.disabled = false;
});
