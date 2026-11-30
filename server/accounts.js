'use strict';
// People, homes, invites and sign-in. Kept apart from the work record, so a
// person's name and phone number can be deleted.

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { readJson, writeJson, createMap, sha256, StoreError } = require('./store');
const { normalise } = require('./text');

const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SHARING = ['ask', 'always', 'private'];

function cleanPhone(value) {
  const digits = String(value || '').replace(/[\s()+-]/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) throw new StoreError('Enter a 10-digit Indian mobile number');
  return `+91${digits}`;
}

function cleanName(value) {
  const name = String(value || '').replace(/[\p{C}<>]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!normalise(name) || name.length > 40) throw new StoreError('Enter a name of up to 40 letters');
  return name;
}

function cleanPin(value) {
  const pin = String(value || '');
  if (!/^\d{6}$/.test(pin)) throw new StoreError('The PIN must be 6 numbers');
  if (/^(\d)\1{5}$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin)) {
    throw new StoreError('Choose a PIN that is harder to guess');
  }
  return pin;
}

function createAccounts(file) {
  const failures = createMap(`${file}.failures`); // phone or user -> { count, until }

  const load = () => readJson(file, { users: [], homes: [], sessions: [] });

  // Reads, changes and saves in one step.
  function change(fn) {
    const data = load();
    const result = fn(data);
    writeJson(file, data);
    return result;
  }

  const publicUser = ({ id, role, name, phone, lang, phoneCalls, demo }) => ({
    id, role, name, phone: demo ? null : phone, lang, phoneCalls, ...(demo && { demo: true }),
  });
  const hashPin = async (pin, salt) => (await scrypt(pin, Buffer.from(salt, 'hex'), 32)).toString('hex');

  async function checkPin(user, pin, lockKey) {
    const lock = failures.get(lockKey);
    if (lock && lock.count >= MAX_FAILURES && Date.now() < lock.until) {
      throw new StoreError('Too many wrong tries. Please wait 15 minutes.', 429);
    }
    // Counted before the slow check, so tries sent together are all counted.
    if (failures.size > 5000) failures.clear();
    const count = (lock && Date.now() < lock.until ? lock.count : 0) + 1;
    failures.set(lockKey, { count, until: Date.now() + LOCK_MS });
    // Do the same work when there is no account, so timing reveals nothing.
    const hash = Buffer.from(await hashPin(String(pin || '').slice(0, 20), user ? user.pinSalt : '00'.repeat(16)), 'hex');
    const ok = Boolean(user) && crypto.timingSafeEqual(hash, Buffer.from(user.pinHash, 'hex'));
    if (ok) failures.delete(lockKey);
    return ok;
  }

  async function signUp({ role, name, phone, pin, lang }) {
    if (!['worker', 'employer'].includes(role)) throw new StoreError('Choose worker or employer');
    const clean = { name: cleanName(name), phone: cleanPhone(phone) };
    const pinSalt = crypto.randomBytes(16).toString('hex');
    const pinHash = await hashPin(cleanPin(pin), pinSalt);
    return publicUser(change((data) => {
      if (data.users.some((u) => u.phone === clean.phone && u.role === role)) {
        throw new StoreError('This number already has an account. Please sign in.', 409);
      }
      const user = {
        id: crypto.randomUUID(), role, ...clean, lang, phoneCalls: false, pinSalt, pinHash, createdAt: new Date().toISOString(),
      };
      data.users.push(user);
      return user;
    }));
  }

  async function signIn({ role, phone, pin }) {
    const number = cleanPhone(phone);
    const user = load().users.find((u) => u.phone === number && u.role === role);
    if (!await checkPin(user, pin, `${role}:${number}`)) throw new StoreError('The number or PIN is not right', 401);
    return publicUser(user);
  }

  async function confirmPin(userId, pin) {
    const user = load().users.find((u) => u.id === userId);
    if (!await checkPin(user, pin, userId)) throw new StoreError('The PIN is not right', 403);
  }

  function startSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    change((data) => {
      data.sessions = data.sessions.filter((s) => s.expires > Date.now());
      data.sessions.push({ hash: sha256(token), userId, expires: Date.now() + SESSION_MS });
    });
    return token;
  }

  function userForToken(token) {
    if (!token) return null;
    const data = load();
    const hash = sha256(token);
    const session = data.sessions.find((s) => s.hash === hash && s.expires > Date.now());
    const user = session && data.users.find((u) => u.id === session.userId);
    return user ? publicUser(user) : null;
  }

  const endSession = (token) => change((data) => {
    data.sessions = data.sessions.filter((s) => s.hash !== sha256(token));
  });

  function getUser(id) {
    const user = load().users.find((u) => u.id === id);
    return user ? publicUser(user) : null;
  }

  function workerByPhone(phone) {
    const user = load().users.find((u) => u.role === 'worker' && u.phone === phone);
    return user ? publicUser(user) : null;
  }

  const workers = () => load().users.filter((u) => u.role === 'worker').map(publicUser);

  const updateUser = (id, changes) => publicUser(change((data) => (
    Object.assign(data.users.find((u) => u.id === id), changes)
  )));

  // ---- Homes ----

  const homesFor = (user) => load().homes.filter((h) => (user.role === 'worker' ? h.workerId : h.employerId) === user.id);

  // Every home route goes through here, so nobody can open another person's home.
  function getHome(user, homeId) {
    const home = homesFor(user).find((h) => h.id === homeId);
    if (!home) throw new StoreError('Home not found', 404);
    return home;
  }

  const changeHome = (homeId, fn) => change((data) => {
    const home = data.homes.find((h) => h.id === homeId);
    fn(home);
    return home;
  });

  function addHome(user, { name, spokenName }) {
    const clean = cleanName(name);
    const names = [clean];
    if (spokenName) names.push(cleanName(spokenName));
    return change((data) => {
      const mine = data.homes.filter((h) => h.workerId === user.id);
      if (mine.length >= 12) throw new StoreError('You can add up to 12 homes');
      if (mine.some((h) => normalise(h.name) === normalise(clean))) throw new StoreError('You already have a home with this name', 409);
      const home = {
        id: crypto.randomUUID(),
        workerId: user.id,
        employerId: null,
        name: clean,
        names: [...new Set(names)],
        sharing: 'ask',
        invite: null,
        createdAt: new Date().toISOString(),
      };
      data.homes.push(home);
      return home;
    });
  }

  function setSharing(user, homeId, sharing) {
    if (!SHARING.includes(sharing)) throw new StoreError('Choose ask, always or private');
    getHome(user, homeId);
    return changeHome(homeId, (home) => { home.sharing = sharing; });
  }

  // Only a hash of the invite code is stored. A new invite replaces the old one.
  function createInvite(user, homeId) {
    if (getHome(user, homeId).employerId) throw new StoreError('This home already has an employer', 409);
    const code = Array.from({ length: 10 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
    changeHome(homeId, (home) => { home.invite = { hash: sha256(code), expires: Date.now() + INVITE_MS }; });
    return code;
  }

  function findInvite(code) {
    const hash = sha256(String(code || '').toUpperCase().replace(/[\s-]/g, ''));
    const home = load().homes.find((h) => h.invite?.hash === hash && h.invite.expires > Date.now() && !h.employerId);
    if (!home) throw new StoreError('This invite has expired or was already used', 404);
    return home;
  }

  function acceptInvite(user, code) {
    if (user.role !== 'employer') throw new StoreError('Sign in as an employer to accept this invite', 403);
    const { id } = findInvite(code);
    return changeHome(id, (home) => Object.assign(home, { employerId: user.id, invite: null }));
  }

  function unlink(user, homeId) {
    const home = getHome(user, homeId);
    if (!home.employerId) throw new StoreError('This home has no employer', 409);
    changeHome(homeId, (item) => Object.assign(item, { employerId: null, invite: null }));
    return home;
  }

  // Deletes the person, their sign-ins, and for a worker, their homes.
  function removeUser(user) {
    change((data) => {
      data.users = data.users.filter((u) => u.id !== user.id);
      data.sessions = data.sessions.filter((s) => s.userId !== user.id);
      data.homes = data.homes.filter((h) => h.workerId !== user.id);
      data.homes.forEach((h) => { if (h.employerId === user.id) h.employerId = null; });
    });
  }

  // ---- Demo people. They have no real phone number, and a PIN that cannot match ----

  function addDemoPerson({ group, part, role, name, lang }) {
    const user = {
      id: crypto.randomUUID(),
      role,
      name,
      phone: `demo:${crypto.randomUUID()}`,
      lang,
      phoneCalls: false,
      demo: { group, part },
      pinSalt: crypto.randomBytes(16).toString('hex'),
      pinHash: crypto.randomBytes(32).toString('hex'),
      createdAt: new Date().toISOString(),
    };
    return publicUser(change((data) => {
      data.users.push(user);
      return user;
    }));
  }

  function addDemoHome({ worker, employer, name, names }) {
    return change((data) => {
      const home = {
        id: crypto.randomUUID(), workerId: worker.id, employerId: employer.id, name, names, sharing: 'ask', invite: null, createdAt: new Date().toISOString(),
      };
      data.homes.push(home);
      return home;
    });
  }

  const demoOf = (id) => load().users.find((u) => u.id === id)?.demo || null;
  const demoPeople = (group) => load().users.filter((u) => group && u.demo?.group === group).map(publicUser);
  const oldDemoGroups = (ms) => [...new Set(load().users
    .filter((u) => u.demo && Date.now() - Date.parse(u.createdAt) > ms).map((u) => u.demo.group))];

  return {
    addDemoPerson, addDemoHome, demoPeople, oldDemoGroups, demoGroup: (id) => demoOf(id)?.group, demoPart: (id) => demoOf(id)?.part,
    signUp, signIn, confirmPin, startSession, userForToken, endSession, getUser, workers, workerByPhone, updateUser, removeUser,
    homesFor, getHome, addHome, setSharing, createInvite, findInvite, acceptInvite, unlink,
  };
}

module.exports = { createAccounts, cleanPhone };
