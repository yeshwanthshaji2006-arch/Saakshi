// The "Demo for judges" button and its sheet. It only appears in demo mode.
// It is in English, for judges. Each visitor gets a separate made-up demo.

import { state, device, el, icon, button, api, action, sheet, confirmSheet, toast, rupees } from './core.js';
import { closeCall } from './call.js';

let enterApp = () => {};
let switchAccount = (change) => change();
let expectCall = () => {};

const PEOPLE = [['worker', 'Sunita (worker)', 'person'], ['joshi', 'Mrs Joshi', 'home'], ['sharma', 'Mrs Sharma', 'home']];

async function load(url, close) {
  const { home, month } = await switchAccount(() => api(url, { lang: state.lang || 'en' }));
  close();
  await enterApp({ view: 'record', recordHome: home, recordMonth: month });
  toast(url === 'demo/reset' ? 'The demo has been reset.' : 'Demo loaded. You are now Sunita.', 'good');
}

const line = (ok, text) => el('p', { class: `demo-line ${ok ? 'good' : 'bad'}` }, icon(ok ? 'check' : 'close'), el('span', {}, text));

function openPanel() {
  closeCall();
  const isDemo = Boolean(state.user?.demo);
  const part = state.demo?.part;
  const result = el('div', { class: 'demo-result', 'aria-live': 'polite' });
  const run = (title, fn) => action(async () => {
    result.replaceChildren(el('div', { class: 'skeleton line' }), el('div', { class: 'skeleton line short' }));
    try {
      result.replaceChildren(el('h3', {}, title), ...await fn());
    } catch (error) {
      result.replaceChildren(line(false, error.message));
    }
  });

  const tamper = run('Tamper test', async () => {
    const r = await api('demo/tamper', {});
    return [
      line(r.before, 'Before: the record is verified'),
      el('p', {}, `In memory only, record ${r.seq} was changed from ${rupees(r.from)} to ${rupees(r.to)}.`),
      line(r.after, r.after ? 'The change was not caught' : `After: tampering found at record ${r.brokenAt} ❌`),
      line(r.real.ok, r.real.ok ? `The saved record is unchanged: all ${r.real.count} records verified ✅` : 'The saved record did not verify'),
    ];
  });

  const privacy = run('Privacy check', async () => {
    const r = await api('demo/privacy', {});
    return [
      ...r.checked.map((item) => line(r.ok, `Checked the ${item.name} views (${item.pages})`)),
      el('p', { class: `demo-verdict ${r.ok ? 'good' : 'bad'}` }, r.ok ? 'No private support data found ✅' : 'Private support data found ❌'),
    ];
  });

  const silence = run('Simulate 2 silent days', async () => {
    const r = await api('demo/silence', { device });
    if (!r.isDue) return [line(false, 'The check-in rule did not fire')];
    close();
    expectCall({ check: true });
    toast(`${r.days} silent days simulated. Saakshi is calling…`);
    return [];
  });

  const loadButton = button(isDemo ? 'Load fresh demo data' : 'Load demo data', 'primary wide', action(async () => {
    if (state.user && !isDemo) {
      close();
      confirmSheet('Load the demo?', 'You will be signed out of your account. Your own data will not change.', 'Sign out and load demo', () => load('demo/load', () => {}));
      return;
    }
    await load('demo/load', close);
  }), 'download');

  const { close } = sheet('Demo for judges',
    el('p', { class: 'muted' }, 'This loads made-up people just for you. It uses the real app code and never opens anyone else’s data.'),
    el('div', { class: 'demo-story' },
      el('p', {}, el('strong', {}, 'Sunita, a cook in Pune')),
      el('p', {}, 'Mrs Joshi: ₹7,500 a month for 26 days. 24 worked, 2 paid leave and a ₹1,000 advance. ', el('strong', {}, '₹6,500 due.')),
      el('p', {}, 'Mrs Sharma: one entry waiting and one disputed.')),
    loadButton,
    isDemo && el('section', { class: 'demo-section' }, el('h3', {}, 'View as'),
      el('div', { class: 'picker' }, PEOPLE.map(([id, name, iconName]) => el('button', {
        type: 'button',
        'aria-pressed': String(id === part),
        onclick: action(async () => {
          await switchAccount(() => api('demo/switch', { part: id }));
          close();
          await enterApp({ view: 'home' });
        }),
      }, icon(iconName), name)))),
    isDemo && el('section', { class: 'demo-section' }, el('h3', {}, 'Run a check'),
      el('div', { class: 'demo-grid' },
        button('Tamper test', 'quiet', tamper, 'shield'),
        button('Privacy check', 'quiet', privacy, 'lock'),
        part === 'worker' && button('Simulate 2 silent days', 'quiet', silence, 'phone'),
        button('Reset demo', 'quiet', action(() => load('demo/reset', close)), 'back')),
      part !== 'worker' && el('p', { class: 'muted' }, 'View as Sunita to simulate silent days.'),
      result),
    isDemo && part === 'worker' && el('p', { class: 'note' }, icon('lock'), el('span', {},
      'Practice private support is on for Sunita. In a call, say your work, then: ', el('strong', { lang: state.user.lang }, `“${state.demo.sentence}”`),
      ' Nobody is alerted, and no real help is sent.')),
    isDemo && button('Leave the demo', 'text-danger', action(async () => {
      await switchAccount(() => api('demo/leave', {}));
      window.location.reload();
    }), 'exit'));
}

export function setupDemo(options) {
  ({ enterApp, switchAccount, expectCall } = options);
  if (!state.status.demoOn) return;
  document.body.append(el('button', {
    type: 'button', class: 'demo-fab', lang: 'en', 'aria-label': 'Demo for judges', onclick: openPanel,
  }, icon('certificate'), el('span', {}, 'Demo for judges')));
}
