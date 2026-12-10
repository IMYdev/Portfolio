/*
 * Audio engine for the LECP interface.
 * Everything is synthesized live with the Web Audio API: no samples.
 *
 * Idea: the ambience is a slow chord progression. Every interface sound
 * (focus, select, back, notifications) is drawn from the tones of the chord
 * that is playing *right now*, and panned to where the element sits on
 * screen. Whatever the person does, it resonates with the room.
 */
(function (g) {
  'use strict';

  var AC = g.AudioContext || g.webkitAudioContext;

  var PLACES = {
    'first-light': {
      name: 'First light', key: 'd major', texture: 'wind', cutoff: 1500, period: 11,
      blurb: 'Rooftops before anyone is awake. Warm, open, a little wind.',
      layers: ['wind'],
      chords: [
        { n: 'dmaj9', notes: [50, 57, 61, 64, 66] },
        { n: 'bm11', notes: [47, 54, 57, 62, 64] },
        { n: 'gmaj7♯11', notes: [43, 50, 54, 59, 61] },
        { n: 'a6/9', notes: [45, 52, 59, 61, 66] }
      ]
    },
    'glass-rain': {
      name: 'Glass rain', key: 'f major', texture: 'rain', cutoff: 1050, period: 12,
      blurb: 'Rain on a high window. Soft, close, unhurried.',
      layers: ['rain'],
      chords: [
        { n: 'fmaj9', notes: [41, 48, 52, 55, 57] },
        { n: 'am9', notes: [45, 52, 55, 59, 60] },
        { n: 'dm9', notes: [38, 50, 53, 57, 64] },
        { n: 'b♭maj7♯11', notes: [46, 50, 53, 57, 64] }
      ]
    },
    'underpass': {
      name: 'Underpass', key: 'e minor', texture: 'rumble', cutoff: 700, period: 13,
      blurb: 'Concrete overhead, the city far away. Low and sheltered.',
      layers: ['rumble'],
      chords: [
        { n: 'em9', notes: [40, 47, 55, 62, 66] },
        { n: 'cmaj9', notes: [36, 43, 52, 59, 62] },
        { n: 'am11', notes: [45, 48, 55, 62, 64] },
        { n: 'bsus4', notes: [47, 52, 54, 59, 64] }
      ]
    },
    'high-wire': {
      name: 'High wire', key: 'a lydian', texture: 'air', cutoff: 1900, period: 10,
      blurb: 'Nothing above you but sky. Bright, weightless, wide.',
      layers: ['air'],
      chords: [
        { n: 'amaj9', notes: [45, 52, 56, 59, 61] },
        { n: 'b/a', notes: [45, 54, 59, 63, 66] },
        { n: 'f♯m11', notes: [42, 49, 52, 57, 59] },
        { n: 'dmaj9♯11', notes: [38, 45, 49, 52, 56] }
      ]
    }
  };

  var ctx = null;
  var master, uiBus, ambBus, padBus, padFilter, revIn, delIn, noiseBuf, breathBp, breathGain;
  var cfg = { sfx: true, amb: true, vol: 0.75, muted: false };
  var placeId = 'first-light', place = PLACES[placeId], chordIdx = 0;
  var pad = null, layers = [], ambRunning = false, chordTimer = 0, shimmerTimer = 0, stopTimer = 0;
  var lastFocusAt = 0;
  var listeners = [];

  /* ---------- helpers ---------- */

  function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function now() { return ctx.currentTime; }
  function ready() { return !!ctx; }
  function chord() { return place.chords[chordIdx]; }

  function gain(v) { var n = ctx.createGain(); n.gain.value = v; return n; }
  function filter(type, f, q) {
    var n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f;
    if (q != null) n.Q.value = q;
    return n;
  }
  function osc(type, f) { var o = ctx.createOscillator(); o.type = type; o.frequency.value = f; return o; }
  function panTo(p, bus) {
    var n = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    if (n.pan) n.pan.value = clamp(p || 0, -1, 1);
    n.connect(bus || uiBus);
    return n;
  }
  function send(from, to, amt) { var s = gain(amt); from.connect(s); s.connect(to); }
  function env(param, t, a, peak, d) {
    param.setValueAtTime(0.0001, t);
    param.exponentialRampToValueAtTime(peak, t + a);
    param.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  function hold(param, t) {
    param.cancelScheduledValues(t);
    param.setValueAtTime(param.value, t);
  }

  function makeNoise(sec) {
    var len = (ctx.sampleRate * sec) | 0, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  // Stereo impulse: decaying noise that darkens as it fades, like a big, still room.
  function makeImpulse(sec, decay) {
    var rate = ctx.sampleRate, len = (rate * sec) | 0, b = ctx.createBuffer(2, len, rate);
    for (var c = 0; c < 2; c++) {
      var d = b.getChannelData(c), lp = 0;
      for (var i = 0; i < len; i++) {
        var t = i / len;
        lp += ((Math.random() * 2 - 1) - lp) * (0.12 + 0.75 * (1 - t));
        d[i] = lp * Math.pow(1 - t, decay) * (i < rate * 0.012 ? i / (rate * 0.012) : 1);
      }
    }
    return b;
  }

  function loopNoise() {
    var s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    s.start(0, Math.random() * 4);
    return s;
  }

  /* ---------- graph ---------- */

  function build() {
    ctx = new AC({ latencyHint: 'interactive' });

    master = gain(0);
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 14; comp.ratio.value = 3;
    comp.attack.value = 0.008; comp.release.value = 0.35;
    master.connect(comp); comp.connect(ctx.destination);

    // Reverb
    var rev = ctx.createConvolver(); rev.buffer = makeImpulse(4.8, 2.3);
    revIn = gain(1);
    var revHp = filter('highpass', 200, 0.5);
    var revOut = gain(0.85);
    revIn.connect(revHp); revHp.connect(rev); rev.connect(revOut); revOut.connect(master);

    // Soft dotted-eighth echo, darkening each repeat
    delIn = gain(1);
    var dl = ctx.createDelay(2); dl.delayTime.value = 0.42;
    var fb = gain(0.34), dlp = filter('lowpass', 2400, 0.3), dOut = gain(0.42);
    delIn.connect(dl); dl.connect(dlp); dlp.connect(fb); fb.connect(dl);
    dlp.connect(dOut); dOut.connect(master); dOut.connect(revIn);

    // Interface bus
    uiBus = gain(cfg.sfx ? 1 : 0);
    uiBus.connect(master); send(uiBus, revIn, 0.34); send(uiBus, delIn, 0.17);

    // Ambience bus
    ambBus = gain(0);
    ambBus.connect(master); send(ambBus, revIn, 0.55);

    // Pad goes through one shared filter, so places and breathing can shape it
    padBus = gain(1);
    padFilter = filter('lowpass', place.cutoff, 0.4);
    padBus.connect(padFilter); padFilter.connect(ambBus);
    var lfo = osc('sine', 0.045), lfoAmt = gain(140);
    lfo.connect(lfoAmt); lfoAmt.connect(padFilter.frequency); lfo.start();

    noiseBuf = makeNoise(5);

    // Breath: filtered noise that rises and falls with the guide
    var bsrc = loopNoise();
    breathBp = filter('bandpass', 500, 0.8);
    breathGain = gain(0);
    bsrc.connect(breathBp); breathBp.connect(breathGain); breathGain.connect(uiBus);
  }

  function levels() {
    if (!ready()) return;
    var t = now();
    var v = cfg.muted ? 0 : cfg.vol * cfg.vol * 0.95;
    master.gain.setTargetAtTime(v, t, 0.2);
    uiBus.gain.setTargetAtTime(cfg.sfx ? 1 : 0, t, 0.04);
    ambBus.gain.setTargetAtTime(cfg.amb ? 0.6 : 0, t, 0.8);
    clearTimeout(stopTimer);
    if (cfg.amb && !ambRunning) startAmbience();
    if (!cfg.amb && ambRunning) stopTimer = setTimeout(function () { if (!cfg.amb) stopAmbience(); }, 4000);
  }

  /* ---------- ambience ---------- */

  function playChord(ch, fadeIn) {
    var t = now(), set = { nodes: [], out: gain(0) };
    set.out.gain.setValueAtTime(0, t);
    set.out.gain.linearRampToValueAtTime(1, t + fadeIn);
    set.out.connect(padBus);
    var per = 0.055 / Math.sqrt(ch.notes.length);
    ch.notes.forEach(function (m, i) {
      [-7, 6].forEach(function (cents, k) {
        var o = osc('sawtooth', mtof(m));
        o.detune.value = cents + rand(-2, 2);
        var gg = gain(per);
        var p = panTo((k ? 1 : -1) * (0.25 + 0.1 * (i % 3)), set.out);
        o.connect(gg); gg.connect(p);
        o.start(t); set.nodes.push(o);
      });
    });
    var sub = osc('sine', mtof(ch.notes[0])), sg = gain(0.07);
    sub.connect(sg); sg.connect(set.out); sub.start(t); set.nodes.push(sub);
    return set;
  }

  function releaseSet(set, fade) {
    if (!set) return;
    var t = now();
    hold(set.out.gain, t);
    set.out.gain.linearRampToValueAtTime(0, t + fade);
    set.nodes.forEach(function (o) { o.stop(t + fade + 0.1); });
    setTimeout(function () { set.out.disconnect(); }, (fade + 0.5) * 1000);
  }

  function makeLayer(type) {
    var t = now(), out = gain(0), srcs = [], alive = true, target = 0.05;
    out.connect(ambBus);

    if (type === 'wind' || type === 'air') {
      var air = type === 'air';
      [-0.6, 0.6].forEach(function (pan, i) {
        var s = loopNoise();
        var bp = filter('bandpass', air ? 1500 + i * 450 : 420 + i * 160, air ? 2.4 : 1.1);
        var l = osc('sine', rand(0.03, 0.08)), lg = gain(air ? 600 : 260);
        l.connect(lg); lg.connect(bp.frequency); l.start();
        s.connect(bp); bp.connect(panTo(pan, out));
        srcs.push(s, l);
      });
      target = air ? 0.05 : 0.09;
    } else if (type === 'rain') {
      var s = loopNoise(), hp = filter('highpass', 900, 0.5), lp = filter('lowpass', 6500, 0.5);
      s.connect(hp); hp.connect(lp); lp.connect(out); srcs.push(s);
      target = 0.045;
      (function drip() {
        if (!alive) return;
        glass(rand(1800, 4200), now(), { a: 0.001, peak: rand(0.004, 0.012), d: rand(0.03, 0.09), pan: rand(-0.9, 0.9), bus: out, simple: true });
        setTimeout(drip, rand(40, 220));
      })();
    } else if (type === 'rumble') {
      var r = loopNoise(), rl = filter('lowpass', 140, 0.7);
      r.connect(rl); rl.connect(out); srcs.push(r);
      target = 0.22;
    }

    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(target, t + 4);

    return {
      stop: function (f) {
        alive = false;
        var t2 = now();
        hold(out.gain, t2);
        out.gain.linearRampToValueAtTime(0, t2 + f);
        srcs.forEach(function (s) { s.stop(t2 + f + 0.1); });
        setTimeout(function () { out.disconnect(); }, (f + 0.5) * 1000);
      }
    };
  }

  function shimmer() {
    if (!ambRunning) return;
    var arr = tones(74, 91);
    glass(mtof(arr[(Math.random() * arr.length) | 0]), now(), { peak: 0.022, d: 3.4, pan: rand(-0.7, 0.7), bus: ambBus });
    shimmerTimer = setTimeout(shimmer, rand(2400, 6800));
  }

  function scheduleChord() {
    clearTimeout(chordTimer);
    chordTimer = setTimeout(function () { advance(); }, place.period * 1000);
  }

  function advance() {
    chordIdx = (chordIdx + 1) % place.chords.length;
    if (ambRunning) {
      var old = pad;
      pad = playChord(chord(), 3.5);
      releaseSet(old, 5);
      scheduleChord();
    }
    emit();
  }

  function startAmbience() {
    ambRunning = true;
    pad = playChord(chord(), 5);
    layers = place.layers.map(makeLayer);
    scheduleChord();
    clearTimeout(shimmerTimer);
    shimmerTimer = setTimeout(shimmer, 3000);
    emit();
  }

  function stopAmbience() {
    ambRunning = false;
    clearTimeout(chordTimer); clearTimeout(shimmerTimer);
    releaseSet(pad, 1.5); pad = null;
    layers.forEach(function (l) { l.stop(1.5); }); layers = [];
    emit();
  }

  /* ---------- voices ---------- */

  // Glass: a sine with a faint octave and twelfth. Clear, soft, resonant.
  function glass(f, t, o) {
    o = o || {};
    var a = o.a || 0.004, d = o.d || 0.9;
    var out = panTo(o.pan, o.bus);
    var g1 = gain(0); g1.connect(out);
    var o1 = osc('sine', f); o1.connect(g1);
    var nodes = [o1];
    if (!o.simple) {
      var o2 = osc('sine', f * 2.002), g2 = gain(0.16);
      var o3 = osc('triangle', f * 3.01), g3 = gain(0.035);
      o2.connect(g2); g2.connect(g1); o3.connect(g3); g3.connect(g1);
      nodes.push(o2, o3);
    }
    env(g1.gain, t, a, o.peak || 0.1, d);
    nodes.forEach(function (n) { n.start(t); n.stop(t + a + d + 0.05); });
  }

  // Bell: two-operator FM, the brightness falls away faster than the tone.
  // Kept soft on purpose: a rounded onset, a low modulation index and a gentle
  // lowpass, so it reads as a felt "yes" rather than a ring.
  function bell(f, t, peak, dur, pan) {
    var out = panTo(pan);
    var car = osc('sine', f), mod = osc('sine', f * 3.5), mg = gain(0);
    mg.gain.setValueAtTime(f * 0.55, t);
    mg.gain.exponentialRampToValueAtTime(f * 0.02, t + dur * 0.35);
    mod.connect(mg); mg.connect(car.frequency);
    var lp = filter('lowpass', Math.min(2800, f * 4), 0.3);
    var g1 = gain(0); car.connect(lp); lp.connect(g1); g1.connect(out);
    env(g1.gain, t, 0.014, peak, dur);
    car.start(t); mod.start(t); car.stop(t + dur + 0.1); mod.stop(t + dur + 0.1);
  }

  function thump(t, peak) {
    var o = osc('sine', 95), g1 = gain(0), lp = filter('lowpass', 300, 0.5);
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.14);
    o.connect(lp); lp.connect(g1); g1.connect(uiBus);
    env(g1.gain, t, 0.004, peak, 0.18);
    o.start(t); o.stop(t + 0.25);
  }

  function tock(t, pan) {
    var o = osc('triangle', 150), lp = filter('lowpass', 520, 0.6), g1 = gain(0);
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(110, t + 0.08);
    o.connect(lp); lp.connect(g1); g1.connect(panTo(pan));
    env(g1.gain, t, 0.003, 0.16, 0.09);
    o.start(t); o.stop(t + 0.15);
  }

  function whoosh(t, pan, dur, from, to, peak) {
    var s = ctx.createBufferSource(); s.buffer = noiseBuf;
    var bp = filter('bandpass', from, 0.9);
    bp.frequency.setValueAtTime(from, t);
    bp.frequency.exponentialRampToValueAtTime(to, t + dur);
    var g1 = gain(0);
    g1.gain.setValueAtTime(0.0001, t);
    g1.gain.exponentialRampToValueAtTime(peak, t + dur * 0.35);
    g1.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    var p = panTo(0);
    if (p.pan) { p.pan.setValueAtTime(0, t); p.pan.linearRampToValueAtTime(clamp(pan, -1, 1), t + dur); }
    s.connect(bp); bp.connect(g1); g1.connect(p);
    s.start(t, Math.random() * 3); s.stop(t + dur + 0.05);
  }

  // All chord tones between two MIDI notes.
  function tones(lo, hi) {
    var pcs = chord().notes.map(function (m) { return m % 12; }), arr = [];
    for (var m = lo; m <= hi; m++) if (pcs.indexOf(m % 12) >= 0) arr.push(m);
    return arr;
  }

  // Position on screen -> a chord tone. Left is low, right is high; higher on screen is brighter.
  function noteAt(x, y, lo, hi) {
    var arr = tones(lo, hi);
    var i = Math.round(clamp(x * 0.72 + (1 - y) * 0.28, 0, 1) * (arr.length - 1));
    return arr[i];
  }

  function rootNear(lo) {
    var pc = chord().notes[0] % 12, m = lo;
    while (m % 12 !== pc) m++;
    return m;
  }

  function emit() {
    var info = { place: placeId, placeName: place.name, chord: chord().n, playing: ambRunning };
    listeners.forEach(function (fn) { fn(info); });
  }

  /* ---------- public ---------- */

  g.LECPAudio = {
    places: PLACES,

    start: function () {
      if (!AC) return Promise.resolve();
      if (!ctx) build();
      var p = ctx.resume();
      levels();
      return p;
    },

    configure: function (o) {
      Object.keys(o).forEach(function (k) { cfg[k] = o[k]; });
      levels();
    },

    get muted() { return cfg.muted; },

    onChange: function (fn) { listeners.push(fn); fn({ place: placeId, placeName: place.name, chord: chord().n, playing: ambRunning }); },

    setPlace: function (id) {
      if (!PLACES[id]) return;
      var changed = id !== placeId;
      placeId = id; place = PLACES[id]; chordIdx = 0;
      if (ready()) {
        hold(padFilter.frequency, now());
        padFilter.frequency.linearRampToValueAtTime(place.cutoff, now() + 3);
        if (ambRunning && changed) {
          var old = pad, oldLayers = layers;
          pad = playChord(chord(), 4);
          releaseSet(old, 5);
          oldLayers.forEach(function (l) { l.stop(4); });
          layers = place.layers.map(makeLayer);
          scheduleChord();
        }
      }
      emit();
    },

    nextChord: function () { advance(); },

    focus: function (x, y) {
      if (!ready()) return;
      var t = now();
      if (t - lastFocusAt < 0.03) return;
      lastFocusAt = t;
      glass(mtof(noteAt(x, y, 74, 93)), t, { peak: 0.1, d: 0.95, pan: (x * 2 - 1) * 0.7 });
    },

    select: function (x, y) {
      if (!ready()) return;
      var t = now(), pan = (x * 2 - 1) * 0.6, r = rootNear(62);
      bell(mtof(r + 12), t, 0.036, 1.5, pan);
      bell(mtof(r + 19), t + 0.04, 0.016, 1.3, pan);
      glass(mtof(noteAt(x, y, 79, 98)), t + 0.07, { peak: 0.022, d: 1.4, pan: -pan });
      thump(t, 0.05);
    },

    back: function () {
      if (!ready()) return;
      var t = now(), arr = tones(72, 90), k = arr.length - 1;
      glass(mtof(arr[k]), t, { peak: 0.07, d: 0.6, pan: 0.2 });
      glass(mtof(arr[Math.max(0, k - 2)]), t + 0.09, { peak: 0.06, d: 0.9, pan: -0.2 });
    },

    edge: function (dir) {
      if (!ready()) return;
      tock(now(), dir === 'left' ? -0.6 : dir === 'right' ? 0.6 : 0);
    },

    tick: function (dir) {
      if (!ready()) return;
      var arr = tones(84, 96);
      glass(mtof(dir === 'up' ? arr[arr.length - 1] : arr[0]), now(), { peak: 0.03, d: 0.3 });
    },

    dismiss: function (pan, soft) {
      if (!ready()) return;
      var t = now();
      whoosh(t, (pan || 0) * 0.85, soft ? 0.36 : 0.32, 1900, 420, soft ? 0.03 : 0.06);
    },

    // A page change. dir: -1 travelling left, 1 travelling right, 0 in place.
    page: function (dir) {
      if (!ready()) return;
      whoosh(now(), (dir || 0) * 0.7, dir ? 0.7 : 0.45, 500, 1800, dir ? 0.03 : 0.022);
    },

    toast: function (kind) {
      if (!ready()) return;
      var t = now(), arr = tones(67, 88);
      if (kind === 'critical') {
        var r = rootNear(52);
        bell(mtof(r), t, 0.035, 1.2, 0.5);
        bell(mtof(r + 6), t + 0.16, 0.025, 1.2, 0.5);
        thump(t, 0.05);
      } else if (kind === 'important') {
        var n = arr[Math.floor(arr.length / 2)];
        glass(mtof(n), t, { peak: 0.08, d: 0.5, pan: 0.6 });
        glass(mtof(n), t + 0.16, { peak: 0.07, d: 0.9, pan: 0.6 });
      } else {
        var s = Math.floor(arr.length / 3);
        [0, 1, 2].forEach(function (i) {
          glass(mtof(arr[Math.min(arr.length - 1, s + i)]), t + i * 0.07, { peak: 0.06, d: 1.1, pan: 0.6 });
        });
      }
    },

    toggle: function (on) {
      if (!ready()) return;
      var t = now(), arr = tones(72, 90), m = Math.floor(arr.length / 2);
      var a = arr[m - 1], b = arr[m + 1];
      glass(mtof(on ? a : b), t, { peak: 0.08, d: 0.5 });
      glass(mtof(on ? b : a), t + 0.08, { peak: 0.08, d: 1.0 });
    },

    theme: function (day) {
      if (!ready()) return;
      var t = now(), arr = day ? tones(76, 96) : tones(55, 76);
      (day ? arr.slice(0, 4) : arr.slice(0, 4).reverse()).forEach(function (n, i) {
        glass(mtof(n), t + i * 0.06, { peak: 0.06, d: 1.4, pan: (i - 1.5) * 0.3 });
      });
    },

    breath: function (phase, dur) {
      if (!ready()) return;
      var t = now(), base = place.cutoff;
      hold(breathGain.gain, t); hold(breathBp.frequency, t); hold(padFilter.frequency, t);
      if (phase === 'in') {
        breathGain.gain.linearRampToValueAtTime(0.07, t + dur);
        breathBp.frequency.exponentialRampToValueAtTime(1300, t + dur);
        padFilter.frequency.linearRampToValueAtTime(base * 2.2, t + dur);
        glass(mtof(rootNear(60)), t, { peak: 0.05, d: 2.2 });
      } else if (phase === 'out') {
        breathGain.gain.linearRampToValueAtTime(0.0, t + dur);
        breathBp.frequency.exponentialRampToValueAtTime(380, t + dur);
        padFilter.frequency.linearRampToValueAtTime(base, t + dur);
        glass(mtof(rootNear(60) + 7), t, { peak: 0.04, d: 2.2 });
      } else if (phase === 'hold') {
        glass(mtof(noteAt(0.5, 0.5, 72, 88)), t, { peak: 0.025, d: 1.6 });
      } else {
        breathGain.gain.linearRampToValueAtTime(0, t + 1.2);
        padFilter.frequency.linearRampToValueAtTime(base, t + 1.5);
      }
    }
  };
})(window);
