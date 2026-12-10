/*
 * Portfolio interface layer, following LECP:
 *  - the rail switches pages; old sections dismiss toward their nearest edge, new ones arrive (lecp.js)
 *  - every raw input (keys, controller, pointer, touch) becomes one intent: move, select, back, mute
 *  - focus moves to the spatial neighbor, read from the live layout
 *  - every focus change and activation goes through one acknowledgement path, in light and sound
 *  - the pages live along one skyline; changing page travels across it
 * Sound comes from audio.js, synthesized live with the Web Audio API.
 */
(() => {
    'use strict';

    const A = window.LECPAudio;
    const rail = document.getElementById('rail');
    const view = document.getElementById('view');
    const region = document.getElementById('toasts');
    const sky = document.getElementById('sky');
    const scroller = document.getElementById('scroller');
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

    const ROUTES = ['', 'about', 'projects', 'contact'];

    /* ======================================================================
       The sky
       ====================================================================== */

    const rng = (seed) => () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const f1 = (n) => n.toFixed(1);

    // Rooftops from a seed. If `wins` is given, windows are added and their x positions recorded.
    function buildings(r, W, H, lo, hi, minW, maxW, fill, extras, wins) {
        let s = '', x = -8;
        while (x < W) {
            const w = minW + r() * (maxW - minW), h = H * (lo + r() * (hi - lo)), y = H - h;
            s += `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w + 0.6)}" height="${f1(h + 1)}" fill="${fill}"/>`;
            if (extras && r() < 0.35) s += `<rect x="${f1(x + w * 0.2)}" y="${f1(y - 5)}" width="${f1(w * 0.22)}" height="5" fill="${fill}"/>`;
            if (extras && r() < 0.25) s += `<line x1="${f1(x + w * 0.7)}" y1="${f1(y)}" x2="${f1(x + w * 0.7)}" y2="${f1(y - 8 - r() * 14)}" stroke="${fill}" stroke-width="1.5"/>`;
            if (wins && h > 22) {
                const n = 1 + Math.floor(r() * 3);
                for (let i = 0; i < n; i++) {
                    const wx = x + 5 + r() * Math.max(1, w - 12), wy = y + 6 + r() * Math.max(1, h - 16);
                    s += `<rect class="win" x="${f1(wx)}" y="${f1(wy)}" width="4" height="6" fill="var(--lecp-accent)"/>`;
                    wins.push(wx);
                }
            }
            x += w + (r() < 0.25 ? 3 + r() * 8 : 0);
        }
        return s;
    }

    // Three depths. Each page is a step along the panorama; nearer layers travel further per step.
    const LAYERS = [
        { speed: 0.05, sun: true },
        { speed: 0.2, seed: 5, lo: 0.32, hi: 0.7, minW: 22, maxW: 64, fill: 'var(--sky-far)' },
        { speed: 0.55, seed: 11, lo: 0.1, hi: 0.42, minW: 46, maxW: 150, fill: 'var(--sky-near)', extras: true, windows: true }
    ];
    const NEAR_SPEED = LAYERS[2].speed;
    let skyW = 0, skyIdx = 0, winX = [], winEls = [];

    function buildSky() {
        const W = sky.clientWidth, H = sky.clientHeight;
        if (!W || !H) return;
        skyW = W;
        winX = [];
        sky.innerHTML = '';
        for (const L of LAYERS) {
            const Lw = Math.ceil(W * (1 + L.speed * (ROUTES.length - 1))) + 40;
            const el = document.createElement('div');
            el.className = 'sky-layer';
            el.style.width = Lw + 'px';
            el.dataset.speed = L.speed;
            let inner;
            if (L.sun) {
                el.dataset.sun = '';
                inner = `<circle cx="${f1(W * 0.72)}" cy="${f1(H * 0.8)}" r="${f1(Math.max(8, H * 0.085))}" fill="var(--sky-sun)"/>`;
            } else {
                inner = buildings(rng(L.seed), Lw, H, L.lo, L.hi, L.minW, L.maxW, L.fill, L.extras, L.windows ? winX : null);
            }
            el.innerHTML = `<svg viewBox="0 0 ${Lw} ${H}" preserveAspectRatio="none" focusable="false">${inner}</svg>`;
            sky.appendChild(el);
        }
        sky.insertAdjacentHTML('beforeend', '<div class="sky-horizon"></div>');
        winEls = $$('.win', sky);
        placeSky(skyIdx, true);
    }

    function placeSky(idx, instant) {
        skyIdx = idx;
        const rise = Math.min(16, sky.clientHeight * 0.11);
        for (const el of $$('.sky-layer', sky)) {
            if (instant || reduced()) el.style.transition = 'none';
            const dx = -idx * +el.dataset.speed * skyW;
            const dy = el.hasAttribute('data-sun') ? -idx * rise : 0; // the sun climbs as you go further in
            el.style.transform = `translate3d(${f1(dx)}px, ${f1(dy)}px, 0)`;
            if (instant || reduced()) { void el.offsetWidth; el.style.transition = ''; }
        }
    }

    // The city answers: windows near the focused element light up, then fade.
    function lightWindows(el, n) {
        if (reduced() || !winEls.length || !el || rail.contains(el)) return;
        const b = el.getBoundingClientRect(), sb = sky.getBoundingClientRect();
        const lx = b.left + b.width / 2 - sb.left + skyIdx * NEAR_SPEED * skyW;
        const order = winX.map((x, i) => [Math.abs(x - lx) + Math.random() * 40, i]).sort((a, c) => a[0] - c[0]);
        for (const [, i] of order.slice(0, n)) {
            const w = winEls[i];
            w.classList.add('lit');
            requestAnimationFrame(() => requestAnimationFrame(() => w.classList.remove('lit')));
        }
    }

    let resizeT = 0;
    addEventListener('resize', () => {
        clearTimeout(resizeT);
        resizeT = setTimeout(() => { if (sky.clientWidth !== skyW) buildSky(); }, 150);
    });

    /* ======================================================================
       Sound settings: opt-in, remembered
       ====================================================================== */

    const KEY = 'imy-sound-v1';
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* none yet */ }
    const S = Object.assign({ sfx: false, amb: false }, stored || {});
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* private mode */ } };

    A.setPlace('first-light');
    A.configure({ sfx: S.sfx, amb: S.amb, vol: 0.6 });

    // Audio may only start inside a gesture. If sound was left on last visit, the first gesture wakes it.
    const wake = () => { if (S.sfx || S.amb) A.start(); };
    document.addEventListener('pointerdown', wake, { once: true, capture: true });
    document.addEventListener('keydown', wake, { once: true, capture: true });

    function paintToggle(b, on) {
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', String(on));
    }

    function paintSound() {
        $$('[data-action="sound"]').forEach((b) => paintToggle(b, S.sfx));
        $$('[data-action="room"]').forEach((b) => paintToggle(b, S.amb));
    }

    paintSound();

    /* ======================================================================
       Notifications
       ====================================================================== */

    function toast(icon, text) {
        const el = document.createElement('div');
        el.className = 'lecp-toast';
        el.innerHTML = `<span class="toast-icon" aria-hidden="true">${icon}</span><div><p class="toast-text"></p><p class="lecp-caption">just now</p></div>`;
        el.querySelector('.toast-text').textContent = text;
        region.appendChild(el);
        A.toast('');
        const live = region.querySelectorAll('.lecp-toast:not(.lecp-toast--leaving)');
        if (live.length > 3) leave(live[0]);
        setTimeout(() => leave(el), Math.min(9000, 2800 + text.length * 55));
    }

    function leave(el) {
        if (!el.isConnected || el.classList.contains('lecp-toast--leaving')) return;
        A.dismiss(1, true);
        if (reduced()) { el.remove(); return; }
        el.classList.add('lecp-toast--leaving');
        el.addEventListener('animationend', () => el.remove(), { once: true });
        setTimeout(() => el.remove(), 600);
    }

    if (!stored) {
        setTimeout(() => {
            const where = innerWidth < 720 ? 'the bar below' : 'the rail';
            toast('♪', `This site can answer in sound. Turn it on from ${where}, or press M.`);
        }, 1600);
    }

    /* ======================================================================
       Acknowledgement: one path for every focus and activation
       ====================================================================== */

    function pos(el) {
        const b = el.getBoundingClientRect();
        return {
            x: Math.min(1, Math.max(0, (b.left + b.width / 2) / innerWidth)),
            y: Math.min(1, Math.max(0, (b.top + b.height / 2) / innerHeight))
        };
    }

    function restartClass(el, cls, ms) {
        el.classList.remove(cls);
        void el.offsetWidth;
        el.classList.add(cls);
        clearTimeout(el['_t' + cls]);
        el['_t' + cls] = setTimeout(() => el.classList.remove(cls), ms);
    }

    let lastPad = null;
    function haptic(strength) {
        if (lastPad == null || !navigator.getGamepads) return;
        const gp = navigator.getGamepads()[lastPad];
        const act = gp && gp.vibrationActuator;
        if (act && act.playEffect) act.playEffect('dual-rumble', { duration: 28, weakMagnitude: strength, strongMagnitude: 0 }).catch(() => {});
    }

    function ack(kind, el, arg) {
        const p = el ? pos(el) : { x: 0.5, y: 0.5 };
        if (kind === 'focus') {
            A.focus(p.x, p.y);
            lightWindows(el, 2);
            haptic(0.08);
        } else if (kind === 'select') {
            restartClass(el, 'is-pressed', 100);
            if (!reduced()) restartClass(el, 'is-pulse', 380);
            if (arg !== 'silent') A.select(p.x, p.y);
            lightWindows(el, 4);
            haptic(0.3);
        } else if (kind === 'edge') {
            A.edge(arg);
            if (el && !reduced()) {
                const d = { left: [-5, 0], right: [5, 0], up: [0, -5], down: [0, 5] }[arg] || [0, 0];
                el.style.setProperty('--nx', d[0] + 'px');
                el.style.setProperty('--ny', d[1] + 'px');
                restartClass(el, 'nudge', 200);
            }
        } else if (kind === 'back') {
            A.back();
        }
    }

    /* ======================================================================
       Pages
       ====================================================================== */

    let current = null;
    let keepRail = false;
    let booted = false;
    const memory = {};

    function parse() {
        const h = location.hash.replace(/^#\/?/, '').split('/')[0];
        return ROUTES.includes(h) ? h : '';
    }

    function setActiveNav(route) {
        for (const a of $$('[data-route]', rail)) {
            const on = a.dataset.route === route;
            a.classList.toggle('is-active', on && a.classList.contains('lecp-nav-item'));
            if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
        }
    }

    function render(route, instant) {
        const idx = ROUTES.indexOf(route);
        const dir = current == null ? 0 : Math.sign(idx - ROUTES.indexOf(current));
        current = route;
        setActiveNav(route);
        const tpl = document.getElementById('page-' + (route || 'home'));
        document.title = tpl.dataset.title;
        placeSky(idx, instant);
        if (!instant) A.page(dir);
        const draw = (host) => {
            host.replaceChildren(tpl.content.cloneNode(true));
            scroller.scrollTop = 0;
            afterRender(route);
        };
        if (instant) draw(view); else LECP.go(view, draw);
    }

    function afterRender(route) {
        if (!booted) return; // On first load, nothing grabs focus; the first arrow press does.
        const a = document.activeElement;
        if (keepRail && a && rail.contains(a)) { keepRail = false; return; }
        keepRail = false;
        const el = (memory[route] && view.querySelector(`[data-key="${memory[route]}"]`))
            || view.querySelector('[data-nav]');
        if (el) focusEl(el, { silent: true });
        else {
            const r = rail.querySelector('.lecp-nav-item.is-active');
            if (r) focusEl(r, { silent: true, noScroll: true });
        }
    }

    addEventListener('hashchange', () => {
        const r = parse();
        if (r !== current) render(r);
    });

    /* ======================================================================
       Directional navigation, read from the live layout
       ====================================================================== */

    let silentFocus = false;
    let lastMain = null;

    const navigable = (el) => el.getAttribute('aria-disabled') !== 'true' && !el.disabled && el.getClientRects().length > 0;
    const focusables = () => $$('[data-nav]').filter(navigable);
    const groupOf = (el) => (rail.contains(el) ? 'rail' : 'main');

    function pick(cur, list, dir) {
        const r = cur.getBoundingClientRect(), horiz = dir === 'left' || dir === 'right';
        const cands = [];
        for (const el of list) {
            const c = el.getBoundingClientRect();
            const ok = dir === 'right' ? c.left >= r.right - 4
                : dir === 'left' ? c.right <= r.left + 4
                : dir === 'down' ? c.top >= r.bottom - 4
                : c.bottom <= r.top + 4;
            if (ok) cands.push({ el, c });
        }
        if (!cands.length) return null;

        const overlap = (c) => horiz
            ? Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top)
            : Math.min(r.right, c.right) - Math.max(r.left, c.left);
        const gap = (c) => dir === 'right' ? c.left - r.right
            : dir === 'left' ? r.left - c.right
            : dir === 'down' ? c.top - r.bottom
            : r.top - c.bottom;

        const aligned = cands.filter((o) => overlap(o.c) > 1);
        if (aligned.length) {
            const min = Math.min(...aligned.map((o) => gap(o.c)));
            const row = aligned.filter((o) => gap(o.c) <= min + 4);
            // Up and down settle ties on the leftmost; left and right take the most overlap.
            row.sort((a, b) => horiz ? overlap(b.c) - overlap(a.c) || a.c.top - b.c.top : a.c.left - b.c.left);
            return row[0].el;
        }

        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const score = (o) => {
            const ox = o.c.left + o.c.width / 2, oy = o.c.top + o.c.height / 2;
            return Math.max(0, gap(o.c)) + (horiz ? Math.abs(oy - cy) : Math.abs(ox - cx)) * 2;
        };
        cands.sort((a, b) => score(a) - score(b));
        return cands[0].el;
    }

    function focusEl(el, o = {}) {
        silentFocus = !!o.silent;
        el.focus({ preventScroll: true });
        silentFocus = false;
        if (!o.noScroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
    }

    function inView(el) {
        const b = el.getBoundingClientRect();
        if (rail.contains(el)) return b.bottom > 0 && b.top < innerHeight;
        const s = scroller.getBoundingClientRect();
        return b.bottom > s.top && b.top < s.bottom;
    }

    function preferred() {
        const list = focusables().filter((e) => groupOf(e) === 'main');
        return (memory[current] && view.querySelector(`[data-key="${memory[current]}"]`))
            || list.find(inView) || list[0]
            || rail.querySelector('.lecp-nav-item.is-active') || focusables()[0];
    }

    function canScroll(dir) {
        if (dir === 'up') return scroller.scrollTop > 2;
        if (dir === 'down') return scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2;
        return false;
    }

    function move(dir) {
        const cur = document.activeElement;
        const all = focusables();
        if (!cur || !all.includes(cur)) { const p = preferred(); if (p) focusEl(p); return; }

        const g = groupOf(cur);
        let target = pick(cur, all.filter((e) => e !== cur && groupOf(e) === g), dir);

        // Cross between rail and content only toward where the rail lies.
        const railDir = innerWidth < 720 ? 'down' : 'left';
        const toward = g === 'main' ? railDir : { left: 'right', down: 'up' }[railDir];
        if (!target && dir === toward) {
            const other = pick(cur, all.filter((e) => groupOf(e) !== g), dir);
            target = other && g === 'rail' && lastMain && lastMain.isConnected && inView(lastMain) ? lastMain : other;
        }

        if (target) focusEl(target);
        else if (canScroll(dir)) {
            scroller.scrollBy({ top: (dir === 'up' ? -1 : 1) * scroller.clientHeight * 0.5, behavior: reduced() ? 'auto' : 'smooth' });
            A.tick(dir);
        } else ack('edge', cur, dir);
    }

    document.addEventListener('focusin', (e) => {
        const el = e.target.closest && e.target.closest('[data-nav]');
        if (!el) return;
        if (groupOf(el) === 'main') {
            lastMain = el;
            if (el.dataset.key) memory[current] = el.dataset.key;
        }
        if (!silentFocus) ack('focus', el);
    });

    /* ======================================================================
       Intents
       ====================================================================== */

    const actions = {
        sound() {
            A.start();
            if (S.sfx) {
                A.toggle(false);
                S.sfx = false;
                setTimeout(() => A.configure({ sfx: S.sfx }), 300);
            } else {
                S.sfx = true;
                A.configure({ sfx: true });
                A.toggle(true);
            }
            save();
            paintSound();
        },
        room() {
            A.start();
            S.amb = !S.amb;
            A.configure({ amb: S.amb });
            A.toggle(S.amb);
            save();
            paintSound();
            if (S.amb) toast('≈', 'Room sound on. Every tile is now tuned to it.');
        }
    };

    function activate(el) {
        const action = el.dataset.action;
        // Toggles speak for themselves; everything else gets the soft bell.
        ack('select', el, action ? 'silent' : '');
        if (action && actions[action]) { actions[action](); return; }

        const href = el.getAttribute('href');
        if (!href) return;
        if (href.charAt(0) === '#') {
            if (rail.contains(el)) keepRail = true;
            if (href === location.hash || (href === '#/' && !location.hash)) { keepRail = false; return; }
            location.hash = href;
        } else if (el.target === '_blank') {
            window.open(el.href, '_blank', 'noopener');
        } else {
            // Let the bell land, then leave.
            setTimeout(() => { location.href = el.href; }, reduced() ? 0 : 160);
        }
    }

    function back() {
        if (current) {
            ack('back');
            location.hash = '#/';
        } else ack('edge', document.activeElement, 'left');
    }

    function intent(name, arg) {
        if (name === 'move') move(arg);
        else if (name === 'select') {
            const el = document.activeElement;
            if (el && el.matches && el.matches('[data-nav]') && navigable(el)) activate(el);
            else { const p = preferred(); if (p) focusEl(p); }
        } else if (name === 'back') back();
        else if (name === 'mute') actions.sound();
    }

    /* keyboard */
    const ARROWS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    document.addEventListener('keydown', (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (ARROWS[e.key]) { e.preventDefault(); intent('move', ARROWS[e.key]); }
        else if (e.key === 'Enter' || e.key === ' ') {
            const a = document.activeElement;
            if (!a || !a.matches || !a.matches('[data-nav]')) return;
            e.preventDefault();
            if (!e.repeat) intent('select');
        } else if (e.key === 'Escape' || e.key === 'Backspace') { e.preventDefault(); intent('back'); }
        else if ((e.key === 'm' || e.key === 'M') && !e.repeat) intent('mute');
    });

    /* pointer and touch: they select directly, but through the focus model */
    let lastPointer = { x: -1, y: -1 };
    document.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse') return;
        if (e.clientX === lastPointer.x && e.clientY === lastPointer.y) return;
        lastPointer = { x: e.clientX, y: e.clientY };
        const el = e.target.closest && e.target.closest('[data-nav]');
        if (el && el !== document.activeElement && navigable(el)) focusEl(el, { noScroll: true });
    });

    document.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse') return;
        const el = e.target.closest && e.target.closest('[data-nav]');
        if (el && navigable(el)) focusEl(el, { silent: true, noScroll: true });
    });

    document.addEventListener('click', (e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; // keep new-tab clicks native
        const el = e.target.closest && e.target.closest('[data-nav]');
        if (!el || !navigable(el)) return;
        e.preventDefault();
        if (document.activeElement !== el) focusEl(el, { silent: true, noScroll: true });
        activate(el);
    });

    /* controller */
    const padState = {};
    let padLoop = 0;
    const btn = (gp, i) => { const b = gp.buttons[i]; return !!(b && (b.pressed || b.value > 0.5)); };

    function pollPads() {
        const gps = navigator.getGamepads ? navigator.getGamepads() : [];
        const t = performance.now();
        let any = false;
        for (const gp of gps) {
            if (!gp) continue;
            any = true;
            const st = padState[gp.index] || (padState[gp.index] = {});
            const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
            const dirs = {
                up: btn(gp, 12) || ay < -0.55, down: btn(gp, 13) || ay > 0.55,
                left: btn(gp, 14) || ax < -0.55, right: btn(gp, 15) || ax > 0.55
            };
            for (const d of Object.keys(dirs)) {
                if (dirs[d]) {
                    if (!st[d]) { st[d] = t + 380; lastPad = gp.index; intent('move', d); }
                    else if (t >= st[d]) { st[d] = t + 140; intent('move', d); }
                } else st[d] = 0;
            }
            for (const [i, name] of [[0, 'select'], [1, 'back'], [9, 'mute']]) {
                const down = btn(gp, i), k = 'b' + i;
                if (down && !st[k]) { lastPad = gp.index; intent(name); }
                st[k] = down;
            }
        }
        padLoop = any ? requestAnimationFrame(pollPads) : 0;
    }

    addEventListener('gamepadconnected', (e) => {
        lastPad = e.gamepad.index;
        toast('◎', 'Controller connected. The d-pad moves, A selects, B goes back.');
        if (!padLoop) padLoop = requestAnimationFrame(pollPads);
    });

    /* ======================================================================
       Boot
       ====================================================================== */

    // On compact screens the rail is a fixed bar at the bottom. Reserve exactly its height
    // so the city sits on it instead of underneath it, whatever the device does to its size.
    const bar = rail.querySelector('.lecp-nav');
    const fitBar = () => {
        const fixed = getComputedStyle(bar).position === 'fixed';
        document.documentElement.style.setProperty('--bar-h', fixed ? Math.ceil(bar.getBoundingClientRect().height) + 'px' : '0px');
    };
    if (window.ResizeObserver) new ResizeObserver(fitBar).observe(bar);
    addEventListener('resize', fitBar);
    fitBar();

    buildSky();
    render(parse(), true);
    booted = true;
})();
