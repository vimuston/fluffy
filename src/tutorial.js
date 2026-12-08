// A short guided tour: an intro to the story, then each control in turn. A pointing hand shows where to
// tap, the card says what the control does, and every "try it" step waits until the player has
// actually done it (with a little progress bar) before saying what just happened and moving on.

const HAND_SVG = `<svg viewBox="0 0 48 64" aria-hidden="true">
  <path d="M19 61c-2.8 0-4.6-2-4.6-4.6V36.5c-1.6.9-3.9.9-5.6-.4-2.4-1.8-3-5-1.3-7.4l5.4-7.9V12C12.9 6.5 17.4 2 22.9 2h8.7C37.1 2 41.6 6.5 41.6 12v13.6c0 5.6-3.5 9.7-8.4 10.9H23.6v19.9c0 2.6-1.9 4.6-4.6 4.6z"
    fill="#fff" stroke="#6b4170" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M23.6 36.5V25.8M29.8 36.3V24.2M35.6 34.4V23.6" stroke="#d9b2cf" stroke-width="2.2" stroke-linecap="round"/>
  <ellipse cx="19" cy="55.6" rx="2.4" ry="1.6" fill="#ffd3e6"/>
</svg>`;

const CSS = `
#coach { position: fixed; left: 50%; transform: translateX(-50%); z-index: 5; width: min(340px, calc(100vw - 32px));
  padding: 16px 18px 14px; border-radius: 28px; display: grid; gap: 8px; color: var(--ink);
  transition: top 0.35s, bottom 0.35s, opacity 0.3s; }
#coach::before { content: ""; position: absolute; left: 22px; right: 22px; top: -12px; height: 14px; pointer-events: none;
  background: radial-gradient(circle at 11px 14px, var(--puff) 10px, transparent 11px) 0 0 / 22px 14px repeat-x; }
#coach.intro { width: min(380px, calc(100vw - 32px)); padding: 22px 22px 18px; text-align: center; }
#coach .kicker { font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ink-soft); }
#coach h2 { margin: 0; font-size: 18px; line-height: 1.2; text-wrap: balance; }
#coach.intro h2 { font-size: 22px; }
#coach p { margin: 0; font-weight: 700; font-size: 13.5px; line-height: 1.45; color: #7d5a80; }
#coach .keys kbd { display: inline-block; min-width: 1.6em; padding: 1px 5px; border-radius: 6px; font: inherit; font-size: 11.5px;
  text-align: center; background: #fff; border: 1.5px solid #ecd3e6; box-shadow: 0 1.5px 0 #ecd3e6; }
#coach .do { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--accent); }
#coach .do::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); animation: coachBlink 1s infinite alternate; }
#coach .bar { height: 8px; border-radius: 99px; background: #f6e3ef; overflow: hidden; }
#coach .bar i { display: block; height: 100%; width: 0; border-radius: inherit; background: linear-gradient(90deg, var(--accent), var(--accent2)); transition: width 0.15s; }
#coach .nice { font-size: 14px; color: #3fa37a; }
#coach .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 2px; }
#coach.intro .row { justify-content: center; flex-direction: column; }
#coach .dotsrow { display: flex; gap: 4px; }
#coach .dotsrow i { width: 6px; height: 6px; border-radius: 50%; background: #ecd3e6; }
#coach .dotsrow i.f { background: var(--accent); }
#coach .btns { display: flex; gap: 8px; align-items: center; }
#coach .go { padding: 9px 18px; border-radius: 999px; color: #fff; background: linear-gradient(160deg, var(--accent), var(--accent2));
  box-shadow: 0 5px 14px rgba(220, 90, 170, 0.35); }
#coach .skip { padding: 6px 8px; font-size: 12px; color: var(--ink-soft); text-decoration: underline; text-underline-offset: 3px; }
#coachHand { position: fixed; left: 0; top: 0; width: 44px; height: 58px; z-index: 6; pointer-events: none; display: none;
  filter: drop-shadow(0 4px 6px rgba(120, 50, 110, 0.3)); }
#coachHand svg { width: 100%; height: 100%; display: block; animation: coachPoke 0.9s ease-in-out infinite alternate; }
#coachSpot { position: fixed; left: 0; top: 0; z-index: 4; pointer-events: none; display: none; border-radius: 50%;
  border: 3px solid #fff; box-shadow: 0 0 0 3px rgba(240, 122, 184, 0.75), 0 0 22px 6px rgba(255, 255, 255, 0.7);
  animation: coachRing 1.1s ease-in-out infinite; }
#coachHand.drag svg { animation: coachDrag 1.6s ease-in-out infinite; }
@keyframes coachDrag { 0% { transform: translate(-46px, -8px); } 15% { transform: translate(-46px, 0); } 70% { transform: translate(46px, 0); }
  85% { transform: translate(46px, -8px); } 100% { transform: translate(-46px, -8px); } }
@keyframes coachPoke { from { transform: translateY(-9px); } to { transform: translateY(0); } }
@keyframes coachRing { 0%, 100% { scale: 1; opacity: 1; } 50% { scale: 1.12; opacity: 0.75; } }
@keyframes coachBlink { from { opacity: 0.35; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { #coachHand svg, #coachSpot, #coach .do::before { animation: none; } }
`;

const k = (s) => `<span class="keys">${s.replace(/\[([^\]]+)\]/g, '<kbd>$1</kbd>')}</span>`;

export class Tutorial {
  // api: { store, project(v3) -> {x, y, ok}, leaderPos() -> v3, friendPos() -> v3,
  //        el(name) -> HTMLElement, openFlyout(bool), state() -> { tool, growMode, size, down }, onEnd() }
  constructor(api) {
    this.api = api;
    this.active = false;
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.card = Object.assign(document.createElement('div'), { id: 'coach', className: 'puff', hidden: true });
    this.card.setAttribute('role', 'dialog'); this.card.setAttribute('aria-live', 'polite');
    this.hand = Object.assign(document.createElement('div'), { id: 'coachHand', innerHTML: HAND_SVG });
    this.spot = Object.assign(document.createElement('div'), { id: 'coachSpot' });
    document.body.append(this.spot, this.hand, this.card);
    this.steps = this.buildSteps();
  }

  buildSteps() {
    return [
      { id: 'intro', intro: true, kicker: 'Welcome to fluffy',
        title: 'Fluffy’s friends are lost!',
        body: 'Nine little cloud friends are scattered across the coloured clouds in the sky. Shape the clouds so Fluffy can hop over to every one of them — and when everybody’s together, something magical happens.',
        next: 'Show me how', skip: 'I know how to play' },
      { id: 'fluffy', kicker: 'Meet Fluffy', title: 'This little pink cloud is Fluffy',
        body: 'That’s you! Fluffy can hop and climb, but can’t fly — and every tool comes out of Fluffy’s mouth. Shape the clouds to make the way.',
        target: () => ({ world: this.api.leaderPos(), r: 34 }), next: 'Next' },
      { id: 'walk', kicker: 'You are Fluffy', title: 'Walk Fluffy about',
        body: k('Click the sky to look around with the mouse ([Esc] frees it). Waddle with [W][A][S][D], hold [Shift] to hurry, hold [Space] while walking to hop. Scroll zooms.'),
        target: () => ({ world: this.api.leaderPos(), r: 34 }),
        task: 'Walk Fluffy a few hops', goal: 4, measure: 'walk',
        nice: 'Hop hop! The camera follows wherever Fluffy goes.' },
      { id: 'blow', kicker: 'Tool 1 of 4', title: 'Blow',
        body: 'Fluffy blows a gust at wherever you point, carving dips and gaps. Fluffy’s breath only reaches so far, so walk close to what you want to shape.',
        tool: 'blow', pick: 'Press 1 for Blow',
        task: 'Now drag across a cloud to blow it', goal: 1.4, measure: 'use',
        nice: 'Poof! The cloud thins where you blow.' },
      { id: 'grow', kicker: 'Tool 2 of 4', title: 'Grow cloud · Billow',
        body: 'Fluffy puffs out fresh cloud wherever you drag — great for hills and steps to climb.',
        tool: 'condense', mode: 'billow', pick: 'Press 2 for Grow cloud (press 2 again to switch to Billow)',
        task: 'Now drag on a cloud to billow it up', goal: 1.4, measure: 'use',
        nice: 'Fluffy! New cloud billows up where you aim.' },
      { id: 'path', kicker: 'Tool 2 of 4', title: 'Grow cloud · Path',
        body: 'Fluffy breathes out a flat strip of cloud at the height you start on — a bridge to walk across. Keep walking along it as you build.',
        tool: 'condense', mode: 'path', pick: 'Press 2 again to switch to Path',
        task: 'Start on Fluffy’s cloud and drag outward', goal: 1.6, measure: 'use',
        nice: 'A path! Fluffy will walk anywhere it leads.' },
      { id: 'rain', kicker: 'Tool 3 of 4', title: 'Make it rain',
        body: 'Soak a cloud and it pours. Some friends can only be reached with a little help from the rain…',
        tool: 'rain', pick: 'Press 3 for Rain',
        task: 'Drag over a cloud to soak it', goal: 1.4, measure: 'use',
        nice: 'Drip drop — a soaked cloud rains below it.' },
      { id: 'zap', kicker: 'Tool 4 of 4', title: 'Lightning',
        body: 'Click and Fluffy zaps a little bolt there. Lightning cracks things that are stuck — but it startles everyone nearby!',
        tool: 'zap', pick: 'Press 4 for Lightning',
        task: 'Click the sky or a cloud twice', goal: 2, measure: 'zap',
        nice: 'Crack! Use it gently around friends.' },
      { id: 'size', kicker: 'Sizes', title: 'Bigger or smaller',
        body: 'Press the number of the tool you’re holding again to change its size. The little dots show how big it is.',
        target: () => ({ el: this.api.el(this.api.state().tool) }),
        task: 'Press your tool’s number again', goal: 1, measure: 'size',
        nice: 'Bigger brush, bigger clouds.' },
      { id: 'bubble', kicker: 'If someone falls', title: 'Pop the bubble',
        body: 'If a friend tumbles off a cloud, they float up in a bubble and everyone waits for them. Click the bubble to pop it, and they drop back down.',
        next: 'Got it' },
      { id: 'go', kicker: 'Your first friend', title: 'Someone’s waiting on the blue cloud!',
        body: 'Grow a path from your cloud to the blue one over there and walk across to say hi.',
        target: () => ({ world: this.api.friendPos(), r: 46 }), next: 'Let’s go!' },
    ];
  }

  start() {
    this.active = true;
    this.i = 0;
    this.enter();
  }

  end() {
    this.active = false;
    this.card.hidden = true;
    this.hand.style.display = this.spot.style.display = 'none';
    this.api.openFlyout(false);
    this.api.store.set('tourDone', true);
    this.api.onEnd?.();
  }

  enter() {
    const s = this.steps[this.i];
    this.s = s;
    this.progress = 0; this.done = false; this.doneT = 0;
    this.lastSize = this.api.state().size;
    this.lastCam = null;
    this.lastLeader = null;
    this.zaps = 0;
    this.render();
  }

  advance() {
    if (this.s.intro) this.api.onIntroEnd?.();
    if (this.i >= this.steps.length - 1) return this.end();
    this.i++;
    this.enter();
  }

  // the step's phase: pick the tool first (when it has one), then try it
  picked() {
    const s = this.s, st = this.api.state();
    if (!s.tool) return true;
    return st.tool === s.tool && (!s.mode || st.growMode === s.mode);
  }

  render() {
    const s = this.s, n = this.steps.length;
    this.card.hidden = false;
    this.card.classList.toggle('intro', !!s.intro);
    const dots = s.intro ? '' : `<span class="dotsrow">${this.steps.slice(1).map((_, j) => `<i class="${j < this.i ? 'f' : ''}"></i>`).join('')}</span>`;
    let action = '';
    if (this.done) action = `<div class="nice">✓ ${s.nice}</div>`;
    else if (s.measure) {
      action = !this.picked() ? `<div class="do">${s.pick}</div>`
        : `<div class="do">${s.task}</div><div class="bar"><i style="width:${Math.min(100, (this.progress / s.goal) * 100)}%"></i></div>`;
    }
    this._phase = this.done ? 'done' : this.picked() ? 'try' : 'pick';
    this.card.innerHTML = `
      ${s.kicker ? `<div class="kicker">${s.kicker}</div>` : ''}
      <h2>${s.title}</h2>
      <p>${s.body}</p>
      ${action}
      <div class="row">${dots}<div class="btns">
        ${s.next ? `<button class="go" data-a="next">${s.next}</button>` : ''}
        ${this.done || this.i === n - 1 ? '' : `<button class="skip" data-a="skip">${s.skip || (s.measure ? 'Skip step' : 'End tour')}</button>`}
      </div></div>`;
    this.card.querySelectorAll('button').forEach((b) => (b.onclick = (e) => {
      e.stopPropagation();
      const a = b.dataset.a;
      if (a === 'next') this.advance();
      else if (s.intro || !s.measure || this.done) this.end();
      else this.advance(); // skip just this step
    }));
    this.bar = this.card.querySelector('.bar i');
    this.api.openFlyout(!!s.mode && !this.picked() && !this.done);
  }

  // where the hand should point right now
  target() {
    const s = this.s;
    if (s.target) return s.target();
    if (s.tool && !this.picked() && !this.done) {
      if (s.mode) {
        // the grow menu option (or the grow button itself, until the menu is open)
        const opt = this.api.el('grow-' + s.mode);
        return opt && opt.offsetParent ? { el: opt, side: true } : { el: this.api.el('condense') };
      }
      return { el: this.api.el(s.tool) };
    }
    if (s.tool && !this.done) return { world: this.api.leaderPos(), r: 60, near: true, mime: s.measure === 'zap' ? 'tap' : 'drag' }; // try it on Fluffy's cloud
    return null;
  }

  update(dt, cam) {
    if (!this.active) return;
    const s = this.s, st = this.api.state();
    // progress on the current "try it"
    if (s.mode && !this.picked() && !this.done) this.api.openFlyout(true); // keep the grow menu open while pointing into it
    if (cam.flying) this.lastCam = null; // the camera gliding in after the title doesn't count as looking around
    if (s.measure && !this.done) {
      if (this._phase === 'pick' && this.picked()) this.render();
      else if (this._phase === 'try' && !this.picked()) this.render();
      if (s.measure === 'look') {
        if (cam.flying) { /* wait */ } else if (this.lastCam) {
          const d = cam.pos.distanceTo(this.lastCam.pos) / 10;
          let da = cam.az - this.lastCam.az;
          if (da > Math.PI) da -= Math.PI * 2; else if (da < -Math.PI) da += Math.PI * 2;
          this.progress += d + Math.abs(da) * 0.9 + Math.abs(cam.polar - this.lastCam.polar) * 0.9 + Math.abs(cam.dist - this.lastCam.dist) / 12;
        }
        if (!cam.flying) this.lastCam = { pos: cam.pos.clone(), az: cam.az, polar: cam.polar, dist: cam.dist };
      } else if (s.measure === 'walk') {
        const lp = this.api.leaderPos();
        if (this.lastLeader) this.progress += Math.min(0.5, Math.hypot(lp.x - this.lastLeader.x, lp.z - this.lastLeader.z));
        this.lastLeader = lp;
      } else if (s.measure === 'use' && this.picked() && st.down) this.progress += dt;
      else if (s.measure === 'zap' && this.picked()) this.progress = this.zaps;
      else if (s.measure === 'size' && st.size !== this.lastSize) this.progress = 1;
      if (this.bar) this.bar.style.width = `${Math.min(100, (this.progress / s.goal) * 100)}%`;
      if (this.progress >= s.goal) { this.done = true; this.api.onNice?.(); this.render(); }
    } else if (this.done) {
      this.doneT += dt;
      if (this.doneT > 2.2) this.advance();
    }
    this.place();
  }

  report(kind) { if (kind === 'zap') this.zaps++; }

  // put the hand, the highlight ring and the card where they belong this frame
  place() {
    const t = this.target();
    const H = innerHeight;
    let x = 0, y = 0, r = 0, ok = false;
    if (t?.el) {
      const b = t.el.getBoundingClientRect();
      if (b.width) { x = b.left + b.width / 2; y = b.top + b.height / 2; r = Math.max(b.width, b.height) / 2 + 7; ok = true; }
    } else if (t?.world) {
      const p = this.api.project(t.world);
      if (p.ok) { x = p.x; y = p.y; r = t.r; ok = true; }
    }
    this.hand.style.display = this.spot.style.display = ok ? 'block' : 'none';
    this.hand.classList.toggle('drag', !!(ok && t.mime === 'drag')); // show the gesture: a drag across, or a tap
    if (ok) {
      this.spot.style.width = this.spot.style.height = `${r * 2}px`;
      this.spot.style.transform = `translate(${x - r}px, ${y - r}px)`;
      this.spot.style.opacity = t.near ? '0.55' : '1';
      // the hand comes from above (or from below, for things near the top of the screen)
      const below = y < 150;
      if (t.side) this.hand.style.transform = `translate(${x + r + 9}px, ${y - 24}px) rotate(90deg)`; // from the right, pointing left
      else this.hand.style.transform = `translate(${x - 18}px, ${below ? y + r + 2 : y - r - 60}px)${below ? ' rotate(180deg)' : ''}`;
    }
    // the card sits clear of what it points at: above things in the lower half, below things up top
    const c = this.card;
    if (this.s.intro) { c.style.top = '63%'; c.style.bottom = 'auto'; c.style.transform = 'translate(-50%, -50%)'; return; }
    c.style.transform = 'translateX(-50%)';
    const ch = c.offsetHeight || 200;
    if (!ok) { c.style.top = `${Math.max(70, (H - ch) / 2 - 60)}px`; c.style.bottom = 'auto'; return; }
    if (y > H * 0.45) {
      const top = Math.max(64, Math.min(y - r - 74 - ch, H * 0.5 - ch));
      c.style.top = `${top}px`; c.style.bottom = 'auto';
    } else {
      c.style.top = `${Math.min(H - ch - 110, y + r + 70)}px`; c.style.bottom = 'auto';
    }
  }
}
