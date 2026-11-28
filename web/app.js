const element = (id) => document.getElementById(id);
const input = element('message');
const log = element('conversation');
const notice = element('notice');
const record = element('record');
const language = element('language');
let history = [];
let recorder = null;
let busy = false;
let deadline = 0;
let timerId;
let piperEnabled = false;
let speechController;
let playback;

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

function append(speaker, text) {
  const item = document.createElement('p');
  const label = document.createElement('strong');
  label.textContent = `${speaker} · `;
  item.append(label, text);
  log.append(item);
  log.scrollTop = log.scrollHeight;
}

function stopSpeech() {
  speechController?.abort();
  speechController = undefined;
  playback?.stop();
  window.speechSynthesis?.cancel();
}

async function say(text) {
  if (!element('speak').checked) return;
  stopSpeech();
  if (piperEnabled) {
    const controller = new AbortController();
    speechController = controller;
    try {
      const response = await fetch(`/api/speak?language=${language.value}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text.slice(0, 800) }), signal: controller.signal,
      });
      if (!response.ok) throw new Error('The local Piper service could not read the reply.');
      const audioBlob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(audioBlob);
      const audio = new Audio(url);
      const stop = () => { audio.pause(); URL.revokeObjectURL(url); playback = undefined; };
      playback = { stop };
      audio.onended = stop;
      audio.onerror = stop;
      try { await audio.play(); }
      catch (error) { if (playback?.stop === stop) stop(); throw error; }
    } catch (error) {
      if (!controller.signal.aborted) notice.textContent = error.message;
    }
    return;
  }
  const voices = window.speechSynthesis?.getVoices() ?? [];
  const matching = voices.filter(voice => voice.localService && voice.lang.toLowerCase().split('-')[0] === language.value);
  const voice = matching.find(item => item.lang.toLowerCase() === 'pt-pt') ?? matching[0];
  if (!voice) { notice.textContent = 'Install a local system voice for the chosen language to hear replies.'; return; }
  const speech = new SpeechSynthesisUtterance(text);
  speech.voice = voice;
  speech.lang = voice.lang;
  speechSynthesis.cancel();
  speechSynthesis.speak(speech);
}

function tick() {
  const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  element('remaining').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  if (seconds === 0) {
    clearInterval(timerId);
    element('timer').hidden = true;
    append('LumeVoice', 'Time is up.');
    say('Time is up.');
  }
}

function startTimer(seconds) {
  clearInterval(timerId);
  deadline = Date.now() + seconds * 1000;
  element('timer').hidden = false;
  tick();
  timerId = setInterval(tick, 250);
}

element('cancel').onclick = () => { clearInterval(timerId); element('timer').hidden = true; };
element('clear').onclick = () => { stopSpeech(); history = []; log.replaceChildren(); notice.textContent = ''; };
element('composer').onsubmit = async (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message || busy) return;
  busy = true;
  element('send').disabled = true;
  element('clear').disabled = true;
  notice.textContent = 'Waiting for LumeVoice…';
  try {
    const result = await request('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, history }),
    });
    append('You', message);
    append(result.source === 'local' ? 'LumeVoice · local command' : 'LumeVoice · local model', result.reply);
    if (result.source === 'ollama') {
      history = [...history, { role: 'user', content: message }, { role: 'assistant', content: result.reply }].slice(-8);
    }
    if (result.action?.type === 'timer') startTimer(result.action.seconds);
    if (input.value.trim() === message) input.value = '';
    notice.textContent = '';
    say(result.reply);
  } catch (error) { notice.textContent = error.message; }
  finally { busy = false; element('send').disabled = false; element('clear').disabled = false; input.focus(); }
};

record.onclick = async () => {
  if (recorder?.state === 'recording') { recorder.stop(); return; }
  stopSpeech();
  record.disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = ({ data }) => chunks.push(data);
    recorder.onstop = async () => {
      clearTimeout(stopAfter);
      stream.getTracks().forEach(track => track.stop());
      record.disabled = true;
      record.textContent = 'Record';
      document.querySelector('.eyes').classList.remove('listening');
      notice.textContent = 'Transcribing on this computer…';
      try {
        const bytes = new Blob(chunks, { type: recorder.mimeType });
        const { text } = await request(`/api/transcribe?language=${language.value}`, {
          method: 'POST', body: bytes,
        });
        if (text) input.value = text;
        notice.textContent = text ? 'Review the transcript and press Send.' : 'No speech was detected.';
        if (text && element('send-voice').checked && !busy) element('composer').requestSubmit();
        input.focus();
      } catch (error) { notice.textContent = error.message; }
      finally { record.disabled = false; }
    };
    recorder.start();
    const stopAfter = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 15_000);
    document.querySelector('.eyes').classList.add('listening');
    record.textContent = 'Stop recording';
    record.disabled = false;
    notice.textContent = 'Recording for up to 15 seconds…';
  } catch {
    stream?.getTracks().forEach(track => track.stop());
    record.disabled = false;
    notice.textContent = 'Microphone unavailable.';
  }
};

request('/api/status').then(({ conversation, microphone, speaker }) => {
  piperEnabled = speaker;
  element('connection').textContent = `${conversation ? 'Local conversation enabled' : 'Local commands ready'} · ${microphone ? 'Microphone enabled' : 'Text input'}`;
  record.disabled = !microphone || !navigator.mediaDevices || !window.MediaRecorder;
  element('send-voice').disabled = record.disabled;
}).catch(error => { element('connection').textContent = error.message; });
