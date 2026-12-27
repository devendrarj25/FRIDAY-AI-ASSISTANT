/**
 * The room of the voice loop proof (scripts/voice-loop-proof.cjs), put into FRIDAY's page before any of its code runs.
 *
 * It gives the page a microphone that hears what the proof plays, and it listens to what FRIDAY's speaker really gets:
 * the first sound, the last sound and the pauses are measured on the samples, never on what the code says it did. Her
 * sound can be let back into the microphone (`echo`), as a room does. Nothing of FRIDAY is replaced or changed.
 */
(() => {
  if (window.__proof) return;
  const SILENT = 0.0015;
  const events = [];
  const note = (kind, data = {}) =>
    events.push({ t: Math.round(performance.now()), kind, ...data });
  const Context = window.AudioContext;
  let room = null;
  const openRoom = () => {
    if (room) return room;
    const ctx = new Context({ sampleRate: 48000 });
    const mic = ctx.createMediaStreamDestination();
    const echo = ctx.createGain();
    echo.gain.value = 0;
    echo.connect(mic);
    // A room is never digital silence: a very low hiss keeps the noise floor real.
    const hiss = ctx.createBuffer(1, 48000 * 2, 48000);
    const data = hiss.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * 0.0006;
    const floor = ctx.createBufferSource();
    floor.buffer = hiss;
    floor.loop = true;
    floor.connect(mic);
    floor.start();
    room = { ctx, mic, echo, bed: null, saying: new Set() };
    return room;
  };
  const decode = async (base64) => {
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return openRoom().ctx.decodeAudioData(bytes.buffer);
  };

  // What reaches the speaker, in every audio graph FRIDAY opens.
  const connect = AudioNode.prototype.connect;
  const tapped = new WeakSet();
  let sounding = false;
  let last = 0;
  AudioNode.prototype.connect = function (target, ...rest) {
    const out = connect.call(this, target, ...rest);
    try {
      const ctx = this.context;
      if (ctx !== room?.ctx && target === ctx.destination && !tapped.has(this)) {
        tapped.add(this);
        const meter = ctx.createAnalyser();
        meter.fftSize = 1024;
        connect.call(this, meter);
        const buffer = new Float32Array(1024);
        setInterval(() => {
          if (ctx.state !== "running") return;
          meter.getFloatTimeDomainData(buffer);
          let sum = 0;
          for (const v of buffer) sum += v * v;
          const now = performance.now();
          if (Math.sqrt(sum / buffer.length) > SILENT) {
            if (!sounding) note("sound-on");
            sounding = true;
            last = now;
          } else if (sounding && now - last > 120) {
            sounding = false;
            events.push({ t: Math.round(last), kind: "sound-off" });
          }
        }, 8);
        const back = ctx.createMediaStreamDestination();
        connect.call(this, back);
        const here = openRoom();
        connect.call(here.ctx.createMediaStreamSource(back.stream), here.echo);
      }
    } catch (error) {
      note("proof-error", { detail: String(error) });
    }
    return out;
  };

  const media = navigator.mediaDevices;
  let opens = 0;
  media.getUserMedia = async (constraints) => {
    if (!constraints?.audio) throw new DOMException("no camera in this room", "NotFoundError");
    if (window.__proof.micGone) throw new DOMException("no microphone", "NotFoundError");
    const here = openRoom();
    await here.ctx.resume();
    opens += 1;
    note("mic-open", { opens });
    return here.mic.stream.clone();
  };

  const taken = [];
  /** 16 kHz samples as a base64 WAV. */
  const wav = (samples) => {
    const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const text = (at, value) => [...value].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF");
    out.setUint32(4, 36 + samples.length * 2, true);
    text(8, "WAVEfmt ");
    out.setUint32(16, 16, true);
    out.setUint16(20, 1, true);
    out.setUint16(22, 1, true);
    out.setUint32(24, 16000, true);
    out.setUint32(28, 32000, true);
    out.setUint16(32, 2, true);
    out.setUint16(34, 16, true);
    text(36, "data");
    out.setUint32(40, samples.length * 2, true);
    samples.forEach((v, i) => out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
    let raw = "";
    for (const byte of new Uint8Array(out.buffer)) raw += String.fromCharCode(byte);
    return btoa(raw);
  };

  window.__proof = {
    events,
    micGone: false,
    /** One utterance as the ear got it. */
    got: (samples) => {
      if (samples?.length) taken.push(Float32Array.from(samples));
    },
    /** The utterances since the last call. */
    clips: () => taken.splice(0).map(wav),
    /** Say one or more clips one after the other, with `gapMs` between them. Answers when the speech begins and ends. */
    say: async (clips, { gapMs = 0, gain = 1 } = {}) => {
      const here = openRoom();
      await here.ctx.resume();
      const buffers = [];
      for (const clip of clips) buffers.push(await decode(clip));
      const start = here.ctx.currentTime + 0.03;
      const wall = performance.now() + 30;
      let at = 0;
      for (const buffer of buffers) {
        const source = here.ctx.createBufferSource();
        source.buffer = buffer;
        const level = here.ctx.createGain();
        level.gain.value = gain;
        source.connect(level);
        level.connect(here.mic);
        source.start(start + at);
        here.saying.add(source);
        source.onended = () => here.saying.delete(source);
        at += buffer.duration + gapMs / 1000;
      }
      const ends = wall + (at - gapMs / 1000) * 1000;
      events.push({ t: Math.round(wall), kind: "say-start" });
      events.push({ t: Math.round(ends), kind: "say-end" });
      return { start: wall, end: ends };
    },
    /** A sound that goes on behind everything (a fan, a television); null ends it. */
    bed: async (clip, gain = 1) => {
      const here = openRoom();
      here.bed?.stop();
      here.bed = null;
      if (!clip) return;
      const source = here.ctx.createBufferSource();
      source.buffer = await decode(clip);
      source.loop = true;
      const level = here.ctx.createGain();
      level.gain.value = gain;
      source.connect(level);
      level.connect(here.mic);
      source.start();
      here.bed = source;
    },
    echo: (gain) => {
      openRoom().echo.gain.value = gain;
    },
    now: () => performance.now(),
    sounding: () => sounding,
    note,
  };
})();
