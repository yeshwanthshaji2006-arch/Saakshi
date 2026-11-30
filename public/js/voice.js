// Speaking, listening and ringing. Browser speech is the default. Sarvam AI is
// used when the server has a key, and falls back on any error.
//
// listen() rejects with one of these reasons, so the screen can say what is
// really wrong: denied, nomic, busy, insecure, unsupported, language, network,
// taken (another tab is using voice), silent (no sound at all from the
// microphone), unheard (a voice, but no words), empty (nothing heard), or stopped.

export const Voice = (() => {
  const CODES = { hi: 'hi-IN', ta: 'ta-IN', en: 'en-IN' };
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  // Phones often let only one part of a page use the microphone. So only
  // computers share one microphone stream with the recogniser.
  const isPhone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const LISTEN_MS = 20000; // counted only once the microphone is really on
  const SECOND_TRY_MS = 10000;
  const START_MS = isPhone ? 30000 : 8000; // phones ask for permission at this point
  const FINAL_MS = 1500;
  // How long a pause ends an answer. A yes or no still leaves time for "but…".
  const PAUSE = { answer: 1400, yesno: 1200 };
  const MIN_VOICE_MS = 150; // shorter sounds are clicks, not speech
  const NO_WORDS_MS = 4000; // speech for this long with no words means something is wrong
  const SILENT_LEVEL = 0.00002; // a muted or wrong microphone, not just a quiet room

  let useSarvam = { speak: false, listen: false };
  let sarvamFailures = 0;
  let sharesMic = !isPhone; // turned off if Chrome cannot understand the shared stream
  let onNotice = () => {};
  let onLevel = () => {};
  let stopSpeaking = () => {};
  let stopListening = () => {};
  let audioContext = null;
  let ringTimer = null;

  function setup({ sarvam, notice }) {
    useSarvam = { speak: sarvam, listen: sarvam };
    sarvamFailures = 0;
    if (notice) onNotice = notice;
  }

  const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  const canListen = () => Boolean(Recognition) || (useSarvam.listen && canRecord());

  function getAudioContext() {
    audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === 'suspended') audioContext.resume();
    return audioContext;
  }

  // ---- Microphone. One stream is shared by the level ring and the recogniser ----

  let mic = null; // { stream, track, level(), peak, isLoud, lastSound, stop() }
  let micOpening = null;
  let micHeld = false; // true for a whole call, so each answer starts at once

  const MIC_PROBLEMS = {
    NotAllowedError: 'denied', SecurityError: 'denied', NotFoundError: 'nomic', OverconstrainedError: 'nomic', NotReadableError: 'busy', AbortError: 'busy',
  };

  async function startMic() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(window.isSecureContext ? 'unsupported' : 'insecure');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      throw new Error(MIC_PROBLEMS[error.name] || 'busy');
    }
    const [track] = stream.getAudioTracks();
    const source = getAudioContext().createMediaStreamSource(stream);
    const analyser = getAudioContext().createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const opened = {
      stream,
      track,
      peak: 0,
      floor: 0.005, // this room's background noise
      isLoud: false,
      lastSound: 0,
      level() {
        analyser.getFloatTimeDomainData(samples);
        const level = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        opened.peak = Math.max(opened.peak, level);
        // Follow the background noise, so quiet voices and noisy rooms both work.
        opened.floor = level < opened.floor ? opened.floor * 0.8 + level * 0.2 : Math.min(0.02, opened.floor * 1.01);
        opened.isLoud = level > Math.min(0.06, Math.max(0.004, opened.floor * 3));
        if (opened.isLoud) opened.lastSound = Date.now();
        return level;
      },
      stop() {
        source.disconnect();
        stream.getTracks().forEach((item) => item.stop());
        if (mic === opened) mic = null;
      },
    };
    return opened;
  }

  function openMic() {
    if (mic?.track.readyState === 'live') return Promise.resolve(mic);
    mic?.stop(); // it was unplugged, so open the new one
    if (!micOpening) {
      micOpening = startMic().then((opened) => {
        mic = opened;
        return opened;
      }).finally(() => { micOpening = null; });
    }
    return micOpening;
  }

  const needsStream = () => sharesMic || (useSarvam.listen && canRecord());

  // Call this when a call opens. Any problem is reported by listen() instead.
  function holdMic() {
    micHeld = true;
    if (!needsStream()) return;
    openMic().then(() => { if (!micHeld) releaseMic(); }, () => {});
  }

  function releaseMic() {
    micHeld = false;
    mic?.stop();
  }

  // Follows the real microphone level until the returned function is called.
  function followLevel(opened) {
    let running = true;
    opened.peak = 0;
    const timer = setInterval(() => onLevel(opened.level()), 50);
    return () => {
      if (!running) return;
      running = false;
      clearInterval(timer);
      onLevel(0);
    };
  }

  // ---- Speaking ----

  // Chrome loads its voices a moment after the page opens.
  let voicesReady = null;
  function loadVoices() {
    voicesReady = voicesReady || new Promise((resolve) => {
      if (speechSynthesis.getVoices().length) resolve();
      else {
        speechSynthesis.addEventListener('voiceschanged', resolve, { once: true });
        setTimeout(resolve, 1000);
      }
    });
    return voicesReady;
  }

  function findVoice(lang) {
    const matches = speechSynthesis.getVoices().filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(lang));
    return matches.find((v) => v.lang.replace('_', '-') === CODES[lang]) || matches[0] || null;
  }

  // Short parts, because Chrome's online voices can stop part way through long ones.
  const sentences = (text) => text.match(/[^।.?!]+[।.?!]*\s*/gu) || [text];

  function speakPart(text, voice, isStopped) {
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      let timer = null;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve();
      };
      const giveUp = () => {
        speechSynthesis.cancel();
        finish();
      };
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.onstart = () => {
        clearTimeout(timer);
        timer = setTimeout(giveUp, 2500 + text.length * 150); // it never reported the end
      };
      utterance.onend = finish;
      utterance.onerror = finish;
      stopSpeaking = () => {
        isStopped.value = true;
        giveUp();
      };
      // If it never starts, do not hold up the call. Another Saakshi window may be
      // talking, and Chrome speaks for one window at a time, so wait a few seconds.
      timer = setTimeout(() => {
        isStopped.value = true;
        giveUp();
      }, 6000);
      speechSynthesis.speak(utterance);
    });
  }

  async function speakInBrowser(text, lang) {
    const stopped = { value: false };
    let wake = () => {};
    stopSpeaking = () => {
      stopped.value = true;
      wake();
    };
    const supported = Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance);
    if (supported) await loadVoices();
    if (stopped.value) return;
    const voice = supported && findVoice(lang);
    if (!voice) {
      // Nothing can be heard, so leave time to read the line on screen.
      onNotice('noVoice');
      await new Promise((resolve) => {
        wake = resolve;
        setTimeout(resolve, Math.min(4000, 800 + text.length * 40));
      });
      return;
    }
    speechSynthesis.cancel();
    for (const part of sentences(text)) {
      if (stopped.value) return;
      await speakPart(part, voice, stopped);
    }
  }

  async function speakWithSarvam(text, lang) {
    const abort = new AbortController();
    let stopped = false;
    stopSpeaking = () => {
      stopped = true;
      abort.abort();
    };
    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, lang }),
        signal: abort.signal,
      });
      if (!response.ok) throw new Error('tts');
      const url = URL.createObjectURL(await response.blob());
      if (stopped) return true;
      const audio = new Audio(url);
      await new Promise((resolve, reject) => {
        stopSpeaking = () => {
          audio.pause();
          resolve();
        };
        audio.onended = resolve;
        audio.onerror = reject;
        audio.play().catch(reject);
      }).finally(() => URL.revokeObjectURL(url));
      return true;
    } catch {
      return stopped;
    }
  }

  async function speak(text, lang) {
    stopSpeaking();
    if (useSarvam.speak) {
      if (await speakWithSarvam(text, lang)) return;
      useSarvam.speak = false;
      onNotice('sarvamDown');
    }
    await speakInBrowser(text, lang);
  }

  // ---- Listening in the browser. Words arrive live through onPartial ----

  const ERRORS = {
    'not-allowed': 'denied', 'service-not-allowed': 'denied', 'audio-capture': 'nomic', network: 'network', 'language-not-supported': 'language', aborted: 'taken',
  };

  const tidy = (text) => text.replace(/\s+/g, ' ').trim();

  function listenInBrowser(lang, shared, { quick, onPartial, onState }) {
    return new Promise((resolve, reject) => {
      let opened = shared;
      let track = opened?.track || null;
      let voiceMs = 0;
      let firstVoice = 0;
      let heardSpeech = false;
      let isSecondTry = false;
      let recognition = null;
      let words = '';
      let problem = null;
      let retries = 0;
      let ending = false;
      let done = false;
      let isOn = false;
      let pauseTimer = null;
      let endTimer = setTimeout(() => end('busy'), START_MS);
      const stopLevel = opened ? followLevel(opened) : () => {};
      const voiceTimer = setInterval(() => {
        if (!isOn || !opened?.isLoud) return;
        voiceMs += 100;
        firstVoice = firstVoice || Date.now();
        if (voiceMs > 1200 && !words && !ending && track && Date.now() - firstVoice > NO_WORDS_MS) useChromeMic();
      }, 100);

      // The microphone has sound, but Chrome finds no words in the shared
      // stream. Close it, and let Chrome open the microphone by itself.
      function useChromeMic() {
        sharesMic = false;
        heardSpeech = true;
        isSecondTry = true;
        track = null;
        stopLevel();
        opened.stop();
        opened = null;
        isOn = false;
        retries = 0;
        clearTimeout(endTimer);
        endTimer = setTimeout(() => end('busy'), START_MS);
        recognition.onend = null;
        recognition.onerror = null;
        recognition.onresult = null;
        recognition.abort();
        onState('again');
        setTimeout(() => { if (!done) begin(); }, 300);
      }

      function finish(reason) {
        if (done) return;
        done = true;
        clearInterval(voiceTimer);
        clearTimeout(pauseTimer);
        clearTimeout(endTimer);
        stopLevel();
        stopListening = () => {};
        const text = tidy(words);
        if (text && reason !== 'stopped') resolve(text);
        else if ((reason === 'empty' || reason === 'busy') && opened && opened.peak < SILENT_LEVEL) reject(new Error('silent'));
        else if (reason === 'empty' && (heardSpeech || voiceMs > 600)) reject(new Error('unheard'));
        else reject(new Error(reason));
      }

      // Asks Chrome for its final, corrected words, then finishes.
      function end(reason = 'empty') {
        if (ending || done) return;
        ending = true;
        clearTimeout(pauseTimer);
        clearTimeout(endTimer);
        endTimer = setTimeout(() => {
          recognition.abort();
          finish(reason);
        }, FINAL_MS);
        problem = problem || reason;
        if (words) onState('finishing');
        recognition.stop();
      }

      // Ends the answer after a pause. If there is still sound, the words may
      // just be late, so it waits a little longer (but not for ever).
      function waitForPause(ms, extra = 3) {
        clearTimeout(pauseTimer);
        pauseTimer = setTimeout(() => {
          if (extra && opened && Date.now() - opened.lastSound < 300) waitForPause(300, extra - 1);
          else end();
        }, ms);
      }

      function begin() {
        recognition = new Recognition();
        recognition.lang = CODES[lang];
        recognition.interimResults = true;
        recognition.continuous = true; // a short pause must not cut her off
        recognition.onaudiostart = () => {
          if (done || ending) return;
          if (!isOn) {
            isOn = true;
            clearTimeout(endTimer);
            endTimer = setTimeout(() => end(), isSecondTry ? SECOND_TRY_MS : LISTEN_MS);
          }
          onState(isSecondTry ? 'again' : 'listening');
        };
        recognition.onspeechstart = () => {
          if (done || ending) return;
          heardSpeech = true;
          onState('hearing');
        };
        recognition.onresult = (event) => {
          if (done) return;
          const before = tidy(words).toLowerCase();
          words = Array.from(event.results, (result) => result[0].transcript).join(' ');
          onPartial(tidy(words));
          // Chrome often repeats the same words. Only new ones restart the wait.
          if (!ending && words.trim() && tidy(words).toLowerCase() !== before) waitForPause(quick ? PAUSE.yesno : PAUSE.answer);
        };
        recognition.onerror = (event) => {
          if (!done && !ending && event.error !== 'no-speech') problem = ERRORS[event.error] || 'busy';
        };
        recognition.onend = () => {
          if (done) return;
          if (ending) {
            finish(problem || 'empty');
            return;
          }
          // Some browsers cannot use a shared stream, so let them open their own.
          const retryWithoutTrack = problem === 'nomic' && track;
          if (retryWithoutTrack) track = null;
          // Chrome can stop early after silence or a network blip. Try again a
          // few times, but never fight another tab for the recogniser.
          const canRetry = retryWithoutTrack || !problem || problem === 'network';
          if (words.trim()) finish('empty'); // finish() keeps the words
          else if (canRetry && retries < 2) {
            retries += 1;
            problem = null;
            setTimeout(() => { if (!done) begin(); }, 150);
          } else finish(problem || 'empty');
        };
        try {
          if (track) recognition.start(track);
          else recognition.start();
        } catch {
          if (!track) {
            finish('busy');
            return;
          }
          track = null;
          recognition.onend = null;
          begin();
        }
      }

      stopListening = () => {
        if (done) return;
        recognition.abort();
        finish('stopped');
      };
      begin();
    });
  }

  // ---- Listening with Sarvam AI. On computers, Chrome shows live words while
  // she speaks, then the AI gives the final ones ----

  // Live words only. Any problem here is ignored, because the AI does not need them.
  function startPreview(lang, opened, onPartial) {
    const preview = { words: '', lastWord: 0, stop() {} };
    if (!Recognition || !sharesMic) return preview;
    let recognition;
    try {
      recognition = new Recognition();
      recognition.lang = CODES[lang];
      recognition.interimResults = true;
      recognition.continuous = true;
      recognition.onresult = (event) => {
        const text = tidy(Array.from(event.results, (result) => result[0].transcript).join(' '));
        if (!text || text.toLowerCase() === preview.words.toLowerCase()) return;
        Object.assign(preview, { words: text, lastWord: Date.now() });
        onPartial(text);
      };
      recognition.start(opened.track);
    } catch {
      return preview;
    }
    preview.stop = () => {
      recognition.onresult = null;
      recognition.abort();
    };
    return preview;
  }

  function recordUntilPause(opened, preview, { quick, onState }) {
    return new Promise((resolve, reject) => {
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((item) => MediaRecorder.isTypeSupported(item));
      const recorder = new MediaRecorder(opened.stream, type ? { mimeType: type } : undefined);
      const parts = [];
      const started = Date.now();
      const pause = quick ? PAUSE.yesno : PAUSE.answer;
      let lastSound = 0;
      let voiceMs = 0;
      let reason = 'empty';
      opened.peak = 0;
      const timer = setInterval(() => {
        const level = opened.level();
        const now = Date.now();
        onLevel(level);
        if (opened.isLoud) {
          lastSound = now;
          voiceMs += 50;
          if (voiceMs === MIN_VOICE_MS) onState('hearing');
        }
        const spoke = voiceMs >= MIN_VOICE_MS || preview.words;
        const wordAge = now - preview.lastWord;
        // Quiet, with no new words. Or, in a noisy room, words that have stopped.
        const paused = spoke && ((now - lastSound > pause && wordAge > 500) || (preview.words && wordAge > pause + 800));
        if ((paused || (!spoke && now - started > 8000) || now - started > LISTEN_MS) && recorder.state !== 'inactive') recorder.stop();
      }, 50);
      recorder.ondataavailable = (event) => event.data.size && parts.push(event.data);
      recorder.onstop = () => {
        clearInterval(timer);
        onLevel(0);
        if (reason === 'stopped') reject(new Error(reason));
        else if (voiceMs >= MIN_VOICE_MS || preview.words) resolve(new Blob(parts, { type: recorder.mimeType }));
        else reject(new Error(opened.peak < SILENT_LEVEL ? 'silent' : 'empty'));
      };
      stopListening = () => {
        reason = 'stopped';
        if (recorder.state !== 'inactive') recorder.stop();
      };
      recorder.start();
    });
  }

  async function listenWithSarvam(lang, opened, options) {
    const preview = startPreview(lang, opened, options.onPartial);
    let audio;
    try {
      audio = await recordUntilPause(opened, preview, options);
    } finally {
      preview.stop();
    }
    let stopped = false;
    stopListening = () => { stopped = true; };
    options.onState('finishing');
    const form = new FormData();
    form.append('lang', lang);
    form.append('audio', audio, 'speech');
    const response = await fetch('/api/stt', { method: 'POST', body: form }).catch(() => null);
    if (stopped) throw new Error('stopped');
    const data = response ? await response.json().catch(() => ({})) : {};
    if (stopped) throw new Error('stopped');
    if (response?.ok && data.text?.trim()) {
      sarvamFailures = 0;
      return data.text.trim();
    }
    if (!response?.ok) {
      // One failure may be a network blip. After two in a row, use Chrome only.
      sarvamFailures += 1;
      if (sarvamFailures >= 2) useSarvam.listen = false;
      onNotice('sarvamDown', data.error || '');
    }
    if (preview.words) return preview.words; // what Chrome heard. It is read back as usual.
    throw new Error(response?.ok ? 'unheard' : 'empty');
  }

  // quick: true for a yes or no. onState is told "opening", "listening" (the
  // microphone is really on), "hearing" (speech detected), then "finishing".
  let latest = 0;

  async function listen(lang, { quick = false, onPartial = () => {}, onState = () => {} } = {}) {
    stopListening();
    stopSpeaking();
    latest += 1;
    const mine = latest;
    onState('opening');
    const options = { quick, onPartial, onState };
    let stopped = false;
    stopListening = () => { stopped = true; };
    if (!window.isSecureContext) throw new Error('insecure');
    if (!canListen()) throw new Error('unsupported');
    try {
      const opened = needsStream() ? await openMic() : null;
      if (stopped) throw new Error('stopped');
      if (useSarvam.listen && canRecord()) {
        onState('listening');
        return await listenWithSarvam(lang, opened, options);
      }
      return await listenInBrowser(lang, opened, options);
    } finally {
      if (!micHeld && mine === latest) mic?.stop();
    }
  }

  // Records a few seconds, so people can hear what their microphone picks up.
  // The sound stays in this page and is never sent anywhere.
  async function recordSample(ms) {
    stopAll();
    if (!canRecord()) throw new Error(window.isSecureContext ? 'unsupported' : 'insecure');
    const opened = await openMic();
    const stopLevel = followLevel(opened);
    const recorder = new MediaRecorder(opened.stream);
    const parts = [];
    recorder.ondataavailable = (event) => event.data.size && parts.push(event.data);
    const finished = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    await new Promise((resolve) => { setTimeout(resolve, ms); });
    if (recorder.state !== 'inactive') recorder.stop();
    await finished;
    stopLevel();
    if (!micHeld) opened.stop();
    return new Blob(parts, { type: recorder.mimeType });
  }

  // ---- Ringing ----

  function ringOnce() {
    const context = getAudioContext();
    [0, 0.5].forEach((offset) => {
      [440, 480].forEach((frequency) => {
        const tone = context.createOscillator();
        const volume = context.createGain();
        const start = context.currentTime + offset;
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(0.12, start + 0.03);
        volume.gain.setValueAtTime(0.12, start + 0.33);
        volume.gain.linearRampToValueAtTime(0, start + 0.38);
        tone.connect(volume).connect(context.destination);
        tone.start(start);
        tone.stop(start + 0.4);
      });
    });
    navigator.vibrate?.([350, 150, 350]);
  }

  function startRing() {
    stopRing();
    try {
      ringOnce();
      ringTimer = setInterval(ringOnce, 2400);
    } catch { /* the incoming call still shows without sound */ }
  }

  function stopRing() {
    clearInterval(ringTimer);
    ringTimer = null;
    navigator.vibrate?.(0);
  }

  // Browsers allow sound only after a tap, so call this inside one.
  function unlock() {
    try {
      getAudioContext();
    } catch { /* no Web Audio: carry on without ring sound */ }
    if (window.speechSynthesis) loadVoices();
  }

  function stopAll() {
    stopRing();
    stopSpeaking();
    stopListening();
  }

  return {
    setup,
    speak,
    listen,
    recordSample,
    holdMic,
    releaseMic,
    startRing,
    stopRing,
    unlock,
    stopAll,
    canListen,
    stopListening: () => stopListening(),
    stopSpeaking: () => stopSpeaking(),
    setLevel: (fn) => { onLevel = fn; },
    usesAI: () => useSarvam.listen && canRecord(),
    micName: () => mic?.track.label || '',
    async voiceName(lang) {
      if (!window.speechSynthesis) return null;
      await loadVoices();
      return findVoice(lang)?.name || null;
    },
  };
})();
