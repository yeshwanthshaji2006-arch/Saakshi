// Speaking, listening, ringing and recording. Browser speech is the default.
// Sarvam AI is used when the server has a key, and falls back on any error.

export const Voice = (() => {
  const CODES = { hi: 'hi-IN', ta: 'ta-IN', en: 'en-IN' };
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LISTEN_MS = 15000;

  let useSarvam = { speak: false, listen: false };
  let onNotice = () => {};
  let stopSpeaking = () => {};
  let stopListening = () => {};
  let audioContext = null;
  let ringTimer = null;
  let onLevel = () => {};
  const isPhone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

  function setup({ sarvam, notice, level }) {
    useSarvam = { speak: sarvam, listen: sarvam };
    if (notice) onNotice = notice;
    if (level) onLevel = level;
  }

  const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  const canListen = () => Boolean(Recognition) || (useSarvam.listen && canRecord());

  // ---- Speaking ----

  function findVoice(lang) {
    const voices = window.speechSynthesis?.getVoices() || [];
    const matches = voices.filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(lang));
    return matches.find((v) => v.lang.replace('_', '-') === CODES[lang]) || matches[0] || null;
  }

  function speakInBrowser(text, lang) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      onNotice('noVoice');
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = findVoice(lang);
      if (voice) utterance.voice = voice;
      else if (speechSynthesis.getVoices().length) onNotice('noVoice');
      utterance.lang = CODES[lang];
      utterance.rate = 0.95;
      // Some browsers never report the end, so never wait for ever.
      const timer = setTimeout(() => finish(), 3000 + text.length * 130);
      function finish() {
        clearTimeout(timer);
        resolve();
      }
      stopSpeaking = () => {
        speechSynthesis.cancel();
        finish();
      };
      utterance.onend = finish;
      utterance.onerror = finish;
      speechSynthesis.cancel();
      speechSynthesis.speak(utterance);
    });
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

  // ---- Listening. Resolves with the words, or rejects with a reason ----

  function listenInBrowser(lang, onPartial) {
    return new Promise((resolve, reject) => {
      const recognition = new Recognition();
      recognition.lang = CODES[lang];
      recognition.interimResults = true;
      recognition.continuous = false;
      let words = '';
      let problem = 'empty';
      let ended = false;
      let timer = setTimeout(() => {
        recognition.stop();
        timer = setTimeout(() => finish(), 2500);
      }, LISTEN_MS);

      function finish() {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        stopListening = () => {};
        if (words.trim()) resolve(words.trim());
        else reject(new Error(problem));
      }
      stopListening = () => {
        words = '';
        problem = 'stopped';
        recognition.abort();
        finish();
      };
      recognition.onresult = (event) => {
        words = Array.from(event.results, (result) => result[0].transcript).join(' ');
        onPartial(words);
      };
      recognition.onerror = (event) => {
        if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(event.error)) problem = 'blocked';
      };
      recognition.onend = finish;
      try {
        recognition.start();
      } catch {
        finish();
      }
    });
  }

  // Shows the real microphone level while the browser listens. Phones often
  // let only one part of a page use the microphone, so this is for computers.
  async function startMeter() {
    if (isPhone || !navigator.mediaDevices?.getUserMedia) return () => {};
    let stopped = false;
    let stopTracks = () => {};
    const begin = async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stopTracks = () => stream.getTracks().forEach((track) => track.stop());
      if (stopped) {
        stopTracks();
        return;
      }
      const source = getAudioContext().createMediaStreamSource(stream);
      const analyser = getAudioContext().createAnalyser();
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const draw = () => {
        if (stopped) {
          source.disconnect();
          return;
        }
        onLevel(readLevel(analyser, samples));
        requestAnimationFrame(draw);
      };
      draw();
    };
    begin().catch(() => {});
    return () => {
      stopped = true;
      stopTracks();
      onLevel(0);
    };
  }

  function readLevel(analyser, samples) {
    analyser.getFloatTimeDomainData(samples);
    return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
  }

  function recordingType() {
    return ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((type) => MediaRecorder.isTypeSupported(type));
  }

  // Starts a recording. Calling stop() gives the audio and frees the microphone.
  async function record() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = recordingType();
    const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const parts = [];
    recorder.ondataavailable = (event) => event.data.size && parts.push(event.data);
    const finished = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.start();
    return {
      stream,
      async stop() {
        if (recorder.state !== 'inactive') recorder.stop();
        await finished;
        stream.getTracks().forEach((track) => track.stop());
        return new Blob(parts, { type: recorder.mimeType });
      },
    };
  }

  // Resolves after she has spoken and then paused, or when the time is up.
  function waitForPause(stream) {
    const context = getAudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const started = Date.now();
    let lastSound = 0;
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const level = readLevel(analyser, samples);
        onLevel(level);
        const now = Date.now();
        if (level > 0.02) lastSound = now;
        const paused = lastSound && now - lastSound > 1600;
        const silent = !lastSound && now - started > 7000;
        if (paused || silent || now - started > LISTEN_MS) done(Boolean(lastSound));
      }, 100);
      let finished = false;
      function done(spoke) {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        source.disconnect();
        onLevel(0);
        resolve(spoke);
      }
      stopListening = () => done(false);
    });
  }

  async function listenWithSarvam(lang) {
    let stopped = false;
    let recording;
    stopListening = () => { stopped = true; };
    try {
      recording = await record();
    } catch {
      throw new Error('blocked');
    }
    if (stopped) {
      await recording.stop();
      throw new Error('stopped');
    }
    const pause = waitForPause(recording.stream);
    const endWait = stopListening;
    stopListening = () => {
      stopped = true;
      endWait();
    };
    const spoke = await pause;
    const audio = await recording.stop();
    if (stopped) throw new Error('stopped');
    if (!spoke) throw new Error('empty');
    const form = new FormData();
    form.append('lang', lang);
    form.append('audio', audio, 'speech');
    let response = null;
    try {
      response = await fetch('/api/stt', { method: 'POST', body: form });
    } catch { /* handled below */ }
    if (stopped) throw new Error('stopped');
    if (!response?.ok) throw new Error('sarvam');
    const { text } = await response.json();
    if (!text.trim()) throw new Error('empty');
    return text.trim();
  }

  async function listen(lang, onPartial = () => {}) {
    stopListening();
    stopSpeaking();
    if (useSarvam.listen && canRecord()) {
      try {
        return await listenWithSarvam(lang);
      } catch (error) {
        if (error.message !== 'sarvam') throw error;
        useSarvam.listen = false;
        onNotice('sarvamDown');
        throw new Error('empty'); // ask her to repeat, using browser speech
      }
    }
    if (!Recognition) throw new Error('blocked');
    const stopMeter = await startMeter();
    return listenInBrowser(lang, onPartial).finally(stopMeter);
  }

  // ---- Ringing ----

  function getAudioContext() {
    audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === 'suspended') audioContext.resume();
    return audioContext;
  }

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
    window.speechSynthesis?.getVoices();
  }

  function stopAll() {
    stopRing();
    stopSpeaking();
    stopListening();
  }

  return {
    setup, setLevel: (fn) => { onLevel = fn; }, speak, listen, startRing, stopRing, unlock, stopAll, canListen,
    stopListening: () => stopListening(),
  };
})();
