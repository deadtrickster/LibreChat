// @letibot/components: one renderer for the component language (letichat, artifactd, MCP Apps).
// Framework-free and dependency-free, so it can be inlined into an MCP App frame that has no origin.

export const VERSION = '0.1.0';
export const UI_VERSION = 1;

const ID_RE = /^[a-z0-9_-]{1,40}$/;
const TONES = ['', 'good', 'warn', 'bad', 'dim', 'accent'];
const LIVE_STATES = ['live', 'final', 'orphan'];

// ---------------------------------------------------------------------------------------------
// Schema: one table per type. The wire crate's field tables replace this at P2.

const ITEM = { src: 'str!', alt: 'str', w: 'num', h: 'num', caption: 'str', thumb: 'str' };
const LIVE = { state: ['live', 'final', 'orphan'], at: 'time', expect_s: 'num', reason: 'str', owner: 'str' };
const TIMED = { at: 'time', expect_s: 'num', stale_after_s: 'num', source: 'str', bind: 'any' };

export const SCHEMA = {
  stack: { props: { direction: ['column', 'row'], gap: ['s', 'm', 'l'] }, children: 'children' },
  text: { props: { markdown: 'str!' } },
  notice: { props: { tone: TONES, text: 'str!' } },
  image: { props: { src: 'str!', alt: 'str', w: 'num', h: 'num', caption: 'str', zoom: 'bool' } },
  gallery: {
    props: { items: ['items!', ITEM], layout: ['grid', 'strip'], start: 'num', lightbox: 'bool' },
  },
  carousel: {
    props: { items: ['items!', ITEM], start: 'num', loop: 'bool', autoplay_s: 'num' },
  },
  dashboard: {
    props: { eyebrow: 'str', title: 'str', lede: 'str', live: ['obj', LIVE] },
    children: 'tiles',
  },
  number: { props: { label: 'str!', value: 'any', unit: 'str', delta: 'str', tone: TONES, state: ['measured', 'inferred', 'unknown'], wide: 'bool', ...TIMED } },
  series: { props: { label: 'str!', points: 'nums', unit: 'str', top: 'num', wide: 'bool', ...TIMED } },
  gauge: { props: { label: 'str!', value: 'num', min: 'num', max: 'num', warn: 'num', crit: 'num', unit: 'str', wide: 'bool', ...TIMED } },
  progress: {
    props: {
      label: 'str!', value: 'num', max: 'num', caption: 'str', eta_s: 'num', rate: 'str', wide: 'bool',
      segments: ['items', { label: 'str', value: 'num!', tone: TONES }], ...TIMED,
    },
  },
  status: {
    props: {
      title: 'str!', pill: 'str', tone: TONES, blurb: 'str', note: 'str', trend: 'nums', wide: 'bool',
      stats: ['items', { label: 'str!', value: 'any', tone: TONES }], ...TIMED,
    },
  },
  log: { props: { label: 'str', lines: ['items', { at: 'time', level: 'str', text: 'str!' }], wide: 'bool', ...TIMED } },
};

function kindOk(kind, v) {
  switch (kind) {
    case 'str': return typeof v === 'string';
    case 'num': return typeof v === 'number' && Number.isFinite(v);
    case 'bool': return typeof v === 'boolean';
    case 'time': return typeof v === 'string' && !Number.isNaN(Date.parse(v));
    case 'nums': return Array.isArray(v) && v.every((x) => x === null || (typeof x === 'number' && Number.isFinite(x)));
    case 'any': return true;
    default: return false;
  }
}

function checkProps(spec, node, path, errs) {
  for (const [name, kind] of Object.entries(spec)) {
    const v = node[name];
    const required = (typeof kind === 'string' && kind.endsWith('!')) ||
      (Array.isArray(kind) && typeof kind[0] === 'string' && kind[0].endsWith('!') && kind.length === 2);
    if (v === undefined || v === null) {
      if (required) errs.push({ path: `${path}/${name}`, message: `${name} is required` });
      continue;
    }
    if (Array.isArray(kind) && kind.length === 2 && typeof kind[1] === 'object') {
      const base = kind[0].replace('!', '');
      if (base === 'obj') {
        if (typeof v !== 'object' || Array.isArray(v)) errs.push({ path: `${path}/${name}`, message: `${name} must be an object` });
        else checkProps(kind[1], v, `${path}/${name}`, errs);
      } else {
        if (!Array.isArray(v)) { errs.push({ path: `${path}/${name}`, message: `${name} must be a list` }); continue; }
        if (required && v.length === 0) errs.push({ path: `${path}/${name}`, message: `${name} must not be empty` });
        v.forEach((it, i) => {
          if (typeof it !== 'object' || it === null) errs.push({ path: `${path}/${name}/${i}`, message: 'must be an object' });
          else checkProps(kind[1], it, `${path}/${name}/${i}`, errs);
        });
      }
      continue;
    }
    if (Array.isArray(kind)) {
      if (!kind.includes(v)) errs.push({ path: `${path}/${name}`, message: `${name} must be one of ${kind.filter(Boolean).join(', ')}` });
      continue;
    }
    if (!kindOk(kind.replace('!', ''), v)) {
      errs.push({ path: `${path}/${name}`, message: `${name} must be ${kind.replace('!', '')}` });
    }
  }
}

// A gauge with half a scale, or a value off its own scale, is refused rather than clamped.
function checkRules(node, path, errs) {
  if (node.type === 'gauge') {
    const hasMin = node.min !== undefined, hasMax = node.max !== undefined;
    if (hasMin !== hasMax) errs.push({ path, message: 'gauge needs both min and max, or neither' });
    if (hasMin && hasMax && !(node.max > node.min)) errs.push({ path, message: 'gauge max must be above min' });
    if (hasMin && hasMax && typeof node.value === 'number' && (node.value < node.min || node.value > node.max)) {
      errs.push({ path: `${path}/value`, message: 'gauge value is off its own scale' });
    }
  }
  if (node.type === 'progress' && typeof node.value === 'number' && typeof node.max === 'number' && node.value > node.max) {
    errs.push({ path: `${path}/value`, message: 'progress value is above max' });
  }
}

/** Every problem in a document, as JSON pointers. Empty means it renders as written. */
export function validate(doc) {
  const errs = [];
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return [{ path: '', message: 'a document is a JSON object' }];
  }
  if (doc.ui !== UI_VERSION) errs.push({ path: '/ui', message: `ui must be ${UI_VERSION}` });
  const seen = new Set();
  const walk = (node, path) => {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      errs.push({ path, message: 'a component is a JSON object' });
      return;
    }
    const spec = SCHEMA[node.type];
    if (!spec) {
      errs.push({ path: `${path}/type`, message: `unknown type ${JSON.stringify(node.type)}; known: ${Object.keys(SCHEMA).join(', ')}` });
      return;
    }
    if (typeof node.id !== 'string' || !ID_RE.test(node.id)) {
      errs.push({ path: `${path}/id`, message: 'id is required, [a-z0-9_-]{1,40}' });
    } else if (seen.has(node.id)) {
      errs.push({ path: `${path}/id`, message: `id ${node.id} is used twice` });
    } else {
      seen.add(node.id);
    }
    checkProps(spec.props, node, path, errs);
    checkRules(node, path, errs);
    if (spec.children) {
      const kids = node[spec.children];
      if (kids !== undefined && !Array.isArray(kids)) errs.push({ path: `${path}/${spec.children}`, message: 'must be a list' });
      else (kids || []).forEach((k, i) => walk(k, `${path}/${spec.children}/${i}`));
    }
  };
  walk(doc, '');
  return errs;
}

// ---------------------------------------------------------------------------------------------
// Time and staleness. Computed in the page against the clock, so a dead refresher still turns
// the page stale.

export function ageWords(sec) {
  if (sec < 0) sec = 0;
  if (sec < 10) return 'just now';
  if (sec < 60) return `${Math.floor(sec)} s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min ago`;
  return `${Math.floor(sec / 86400)} d ago`;
}

/** One tile's freshness: `fresh`, `stale` (with why), `final` or `none` (no time given). */
export function freshness(node, live, nowMs) {
  if (live && live.state && live.state !== 'live') return { state: live.state, age: null, why: live.reason || '' };
  if (!node.at) return { state: 'none', age: null, why: '' };
  const age = (nowMs - Date.parse(node.at)) / 1000;
  const limit = node.stale_after_s || (node.expect_s ? node.expect_s * 2 : 0);
  if (limit > 0 && age > limit) {
    return { state: 'stale', age, why: `${node.source || 'source'} silent for ${ageWords(age).replace(' ago', '')}, expected every ${node.expect_s || node.stale_after_s} s` };
  }
  return { state: 'fresh', age, why: '' };
}

/** The whole dashboard's freshness: the refresher itself is a source with an interval. */
export function liveState(live, nowMs) {
  if (!live) return { state: 'none', why: '' };
  if (live.state !== 'live') return { state: live.state, why: live.reason || '' };
  if (live.at && live.expect_s) {
    const age = (nowMs - Date.parse(live.at)) / 1000;
    if (age > live.expect_s * 3) return { state: 'stale', why: `not refreshed for ${ageWords(age).replace(' ago', '')}; the refresher is not running` };
  }
  return { state: 'live', why: '' };
}

export function fmtDuration(s) {
  if (!Number.isFinite(s) || s < 0) return '';
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

// ---------------------------------------------------------------------------------------------
// Styles. Tokens follow the instrument-dashboard palette: steel neutrals, teal accent.

const CSS = `
.lc{--lc-ground:#EEF1F4;--lc-panel:#FFFFFF;--lc-panel-2:#F7F9FA;--lc-fg:#131A20;--lc-fg-2:#4B5A66;--lc-fg-3:#6B7B87;
--lc-rule:#D5DDE3;--lc-rule-2:#E5EBEF;--lc-accent:#0E6E78;--lc-good:#2F7D4F;--lc-warn:#9A6A0B;--lc-bad:#AE3A38;--lc-dim:#7A8A96;
--lc-radius:6px;--lc-mono:ui-monospace,"IBM Plex Mono",SFMono-Regular,Menlo,monospace;
--lc-sans:system-ui,"IBM Plex Sans",-apple-system,"Segoe UI",Roboto,sans-serif;
color:var(--lc-fg);font-family:var(--lc-sans);font-size:14px;line-height:1.45;container-type:inline-size;color-scheme:light}
.lc[data-theme=dark]{--lc-ground:#0F141A;--lc-panel:#161D24;--lc-panel-2:#1B242C;--lc-fg:#E2E9EF;--lc-fg-2:#9DAEBB;--lc-fg-3:#8396A4;
--lc-rule:#27323B;--lc-rule-2:#1F2932;--lc-accent:#42B3BC;--lc-good:#4FA873;--lc-warn:#C79433;--lc-bad:#D2635F;--lc-dim:#6E8291;color-scheme:dark}
@media (prefers-color-scheme:dark){.lc[data-theme=auto]{--lc-ground:#0F141A;--lc-panel:#161D24;--lc-panel-2:#1B242C;--lc-fg:#E2E9EF;--lc-fg-2:#9DAEBB;--lc-fg-3:#8396A4;
--lc-rule:#27323B;--lc-rule-2:#1F2932;--lc-accent:#42B3BC;--lc-good:#4FA873;--lc-warn:#C79433;--lc-bad:#D2635F;--lc-dim:#6E8291;color-scheme:dark}}
.lc *,.lc *::before,.lc *::after{box-sizing:border-box}
.lc button{font:inherit;color:inherit}
.lc-stack{display:flex;flex-direction:column;gap:12px;min-width:0}.lc-stack[data-dir=row]{flex-direction:row;flex-wrap:wrap}
.lc-stack[data-gap=s]{gap:6px}.lc-stack[data-gap=l]{gap:20px}
.lc-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.lc-notice{border:1px solid var(--lc-rule);border-left:4px solid var(--lc-accent);border-radius:var(--lc-radius);padding:8px 12px;background:var(--lc-panel)}
.lc-notice[data-tone=good]{border-left-color:var(--lc-good)}.lc-notice[data-tone=warn]{border-left-color:var(--lc-warn)}.lc-notice[data-tone=bad]{border-left-color:var(--lc-bad)}
.lc-figure{margin:0;min-width:0}
.lc-figure figcaption,.lc-cap{color:var(--lc-fg-2);font-size:13px;margin-top:4px;overflow-wrap:anywhere}
.lc-tap{display:block;width:100%;padding:0;border:0;background:var(--lc-panel-2);border-radius:var(--lc-radius);overflow:hidden;cursor:zoom-in;position:relative}
.lc-tap:focus-visible{outline:2px solid var(--lc-accent);outline-offset:2px}
.lc-tap img{display:block;width:100%;height:auto}
.lc-figure>.lc-tap{display:flex;justify-content:center}.lc-figure>.lc-tap img{width:auto;max-width:100%;max-height:min(70vh,640px)}
.lc-gallery{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
@container (min-width:480px){.lc-gallery{grid-template-columns:repeat(3,minmax(0,1fr))}}
@container (min-width:900px){.lc-gallery{grid-template-columns:repeat(4,minmax(0,1fr))}}
@container (min-width:1400px){.lc-gallery{grid-template-columns:repeat(6,minmax(0,1fr))}}
.lc-gallery .lc-tap{aspect-ratio:1/1;min-height:40px}
.lc-gallery .lc-tap img{width:100%;height:100%;object-fit:cover}
.lc-gallery[data-layout=strip]{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:4px}
.lc-gallery[data-layout=strip] .lc-tap{flex:0 0 auto;width:clamp(120px,38cqi,240px);scroll-snap-align:start}
.lc-carousel{position:relative;min-width:0}
.lc-track{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;border-radius:var(--lc-radius);background:var(--lc-panel-2)}
.lc-track::-webkit-scrollbar{display:none}
.lc-slide{flex:0 0 100%;scroll-snap-align:center;margin:0;display:flex;flex-direction:column;align-items:center}
.lc-slide .lc-tap{background:transparent;display:flex;justify-content:center}
.lc-slide img{max-height:min(70vh,560px);width:auto;max-width:100%;object-fit:contain}
.lc-slide figcaption{padding:0 8px 6px}
.lc-nav{position:absolute;top:calc(50% - 22px);width:44px;height:44px;border-radius:22px;border:1px solid var(--lc-rule);background:var(--lc-panel);opacity:.92;cursor:pointer;font-size:22px;line-height:1;display:flex;align-items:center;justify-content:center}
.lc-nav[data-dir=prev]{left:6px}.lc-nav[data-dir=next]{right:6px}
.lc-dots{display:flex;justify-content:center;gap:2px;margin-top:6px;flex-wrap:wrap}
.lc-dot{width:40px;height:40px;border:0;background:transparent;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.lc-dot::before{content:"";width:8px;height:8px;border-radius:4px;background:var(--lc-rule)}
.lc-dot[aria-current=true]::before{background:var(--lc-accent);width:18px}
.lc-lightbox{position:fixed;inset:0;z-index:2147483000;background:#06090C;color:#E2E9EF;display:flex;flex-direction:column;
padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);font-family:var(--lc-sans)}
.lc-lb-bar{display:flex;align-items:center;gap:8px;padding:6px 8px;flex:0 0 auto}
.lc-lb-count{font-family:var(--lc-mono);font-size:13px;opacity:.85;flex:1 1 auto;min-width:0}
.lc-lb-btn{min-width:44px;height:44px;border-radius:22px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.08);color:#fff;cursor:pointer;font-size:20px;display:flex;align-items:center;justify-content:center;padding:0 12px}
.lc-lb-btn:focus-visible{outline:2px solid #42B3BC}
.lc-lb-view{position:relative;flex:1 1 auto;overflow:hidden;touch-action:none;overscroll-behavior:contain;display:flex;align-items:center;justify-content:center}
.lc-lb-stage{will-change:transform;transform-origin:0 0;position:absolute;left:0;top:0}
.lc-lb-stage img{display:block;max-width:none;user-select:none;-webkit-user-drag:none}
.lc-lb-side{position:absolute;top:calc(50% - 22px)}
.lc-lb-side[data-dir=prev]{left:8px}.lc-lb-side[data-dir=next]{right:8px}
.lc-lb-cap{padding:6px 12px 10px;font-size:14px;max-height:22vh;overflow:auto;flex:0 0 auto;overflow-wrap:anywhere}
.lc-lb-cap:empty{display:none}
@media (max-height:480px){.lc-lb-cap{max-height:2.6em;padding:2px 12px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.lc-lb-bar{padding:2px 8px}}
@media (hover:none){.lc-lb-side{display:none}}
@media (prefers-reduced-motion:reduce){.lc-track{scroll-behavior:auto}}
.lc-dash{background:var(--lc-ground);border-radius:var(--lc-radius);padding:12px;min-width:0}
.lc-dash-head{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px 16px;margin-bottom:12px}
.lc-dash-titles{flex:1 1 260px;min-width:0}
.lc-eyebrow{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--lc-fg-3);font-weight:600}
.lc-dash h2{margin:2px 0 2px;font-size:20px;line-height:1.25;overflow-wrap:anywhere}
.lc-lede{margin:0;color:var(--lc-fg-2);overflow-wrap:anywhere}
.lc-chip{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;border:1px solid var(--lc-rule);background:var(--lc-panel);white-space:nowrap}
.lc-chip::before{content:"";width:8px;height:8px;border-radius:4px;background:var(--lc-dim)}
.lc-chip[data-state=live]::before{background:var(--lc-good)}.lc-chip[data-state=stale]::before{background:var(--lc-bad)}
.lc-chip[data-state=final]::before{background:var(--lc-accent)}.lc-chip[data-state=orphan]::before{background:var(--lc-warn)}
.lc-banner{margin:0 0 12px;padding:8px 12px;border-radius:var(--lc-radius);border:1px solid var(--lc-bad);color:var(--lc-bad);background:var(--lc-panel);font-weight:600}
.lc-banner[data-state=final]{border-color:var(--lc-accent);color:var(--lc-accent)}
.lc-banner[data-state=orphan]{border-color:var(--lc-warn);color:var(--lc-warn)}
.lc-tiles{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
@container (min-width:480px){.lc-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.lc-tile[data-wide=true]{grid-column:1/-1}}
@container (min-width:1024px){.lc-tiles{grid-template-columns:repeat(4,minmax(0,1fr))}}
.lc-tile{background:var(--lc-panel);border:1px solid var(--lc-rule);border-radius:var(--lc-radius);padding:12px;min-width:0;display:flex;flex-direction:column;gap:4px}
.lc-tile[data-fresh=stale]{border-color:var(--lc-bad);background:repeating-linear-gradient(135deg,var(--lc-panel) 0 10px,var(--lc-panel-2) 10px 20px)}
.lc-tile[data-fresh=stale] .lc-value{color:var(--lc-fg-3)}
.lc-label{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--lc-fg-3);font-weight:600;overflow-wrap:anywhere}
.lc-value{font-family:var(--lc-mono);font-variant-numeric:tabular-nums;font-size:24px;font-weight:600;line-height:1.2;overflow-wrap:anywhere}
.lc-value small{font-size:13px;color:var(--lc-fg-2);font-weight:400;margin-left:4px}
.lc-value[data-tone=good]{color:var(--lc-good)}.lc-value[data-tone=warn]{color:var(--lc-warn)}.lc-value[data-tone=bad]{color:var(--lc-bad)}
.lc-foot{font-size:12px;color:var(--lc-fg-3);display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:auto}
.lc-foot .lc-why{color:var(--lc-bad);font-weight:600}
.lc-empty{color:var(--lc-fg-3);font-size:13px}
.lc-trend{width:100%;height:44px;display:block;color:var(--lc-accent)}
.lc-bar{position:relative;height:12px;border-radius:3px;background:var(--lc-rule-2);overflow:hidden;display:flex}
.lc-bar>span{display:block;height:100%;background:var(--lc-accent)}
.lc-bar>span[data-tone=good]{background:var(--lc-good)}.lc-bar>span[data-tone=warn]{background:var(--lc-warn)}.lc-bar>span[data-tone=bad]{background:var(--lc-bad)}.lc-bar>span[data-tone=dim]{background:var(--lc-dim)}
.lc-bar i{position:absolute;top:0;bottom:0;width:2px;background:var(--lc-fg-2)}
.lc-row{display:flex;justify-content:space-between;gap:8px;font-size:13px;color:var(--lc-fg-2);flex-wrap:wrap}
.lc-row b{font-family:var(--lc-mono);font-weight:600;color:var(--lc-fg)}
.lc-pill{font-size:11px;font-weight:600;border-radius:999px;padding:1px 8px;border:1px solid var(--lc-rule)}
.lc-pill[data-tone=good]{color:var(--lc-good);border-color:var(--lc-good)}.lc-pill[data-tone=warn]{color:var(--lc-warn);border-color:var(--lc-warn)}.lc-pill[data-tone=bad]{color:var(--lc-bad);border-color:var(--lc-bad)}
.lc-log{margin:0;font-family:var(--lc-mono);font-size:12px;max-height:220px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--lc-panel-2);border-radius:4px;padding:6px 8px}
.lc-log [data-level=error]{color:var(--lc-bad)}.lc-log [data-level=warn]{color:var(--lc-warn)}
.lc-unknown{color:var(--lc-fg-3);font-style:italic}
`;

function injectStyles(doc) {
  if (doc.getElementById('lc-styles')) return;
  const s = doc.createElement('style');
  s.id = 'lc-styles';
  s.textContent = CSS;
  doc.head.appendChild(s);
}

// ---------------------------------------------------------------------------------------------
// Small DOM helpers.

function h(doc, tag, attrs, ...kids) {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k);
  return el;
}

function fmtValue(v) {
  if (typeof v === 'number') {
    if (Math.abs(v) >= 1e6) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return String(v);
}

// ---------------------------------------------------------------------------------------------
// Pan and zoom stage, ported from artifactd's gestures.js: pinch, wheel, double-tap, drag, swipe.

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const DOUBLE_TAP_MS = 320;
const SWIPE_MIN = 56;

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

export function panZoom(view, stage, opts = {}) {
  const win = view.ownerDocument.defaultView;
  const pointers = new Map();
  let fit = 1, scale = 1, tx = 0, ty = 0, natW = 0, natH = 0;
  let start = null, lastTap = -Infinity, lastTapX = 0, lastTapY = 0;
  let seen = '';

  function apply() {
    stage.style.transform = `translate3d(${tx}px,${ty}px,0) scale(${fit * scale})`;
    view.dataset.zoom = scale.toFixed(2);
  }
  function bound() {
    const vw = view.clientWidth, vh = view.clientHeight;
    const w = natW * fit * scale, hgt = natH * fit * scale;
    tx = w <= vw ? (vw - w) / 2 : clamp(tx, vw - w, 0);
    ty = hgt <= vh ? (vh - hgt) / 2 : clamp(ty, vh - hgt, 0);
  }
  function layout(w, hgt) {
    if (w) { natW = w; natH = hgt; }
    if (!natW) return;
    fit = Math.min(view.clientWidth / natW, view.clientHeight / natH) || 1;
    seen = `${view.clientWidth}x${view.clientHeight}`;
    scale = 1;
    bound();
    apply();
  }
  function zoomAt(next, cx, cy) {
    next = clamp(next, MIN_SCALE, MAX_SCALE);
    const r = view.getBoundingClientRect();
    const px = cx - r.left, py = cy - r.top;
    const k = next / scale;
    tx = px - (px - tx) * k;
    ty = py - (py - ty) * k;
    scale = next;
    bound();
    apply();
  }
  const pts = () => Array.from(pointers.values());

  function down(ev) {
    if (ev.target.closest('button')) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    try { view.setPointerCapture(ev.pointerId); } catch { /* not capturable */ }
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const p = pts();
    if (p.length === 1) start = { x: p[0].x, y: p[0].y, tx, ty, t: performance.now(), moved: false, pinch: false };
    else if (p.length === 2) {
      const [a, b] = p;
      start = { d: Math.hypot(a.x - b.x, a.y - b.y), scale, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, tx, ty, pinch: true, moved: true };
    }
  }
  function move(ev) {
    if (!pointers.has(ev.pointerId) || !start) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const p = pts();
    if (p.length === 2 && start.pinch) {
      const [a, b] = p;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      tx = start.tx + (mx - start.mx);
      ty = start.ty + (my - start.my);
      const before = scale;
      scale = start.scale;
      zoomAt(start.scale * (d / start.d), mx, my);
      if (before === scale) apply();
      ev.preventDefault();
    } else if (p.length === 1 && !start.pinch) {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) start.moved = true;
      if (scale > 1.01) {
        tx = start.tx + dx;
        ty = start.ty + dy;
        bound();
        apply();
      }
    }
  }
  function up(ev) {
    if (!pointers.has(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    if (!start) return;
    if (pointers.size > 0) { start = null; return; }
    const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
    const now = performance.now();
    if (!start.pinch && scale <= 1.01 && start.moved) {
      if (Math.abs(dx) > SWIPE_MIN && Math.abs(dx) > Math.abs(dy) * 1.3) opts.onSwipe?.(dx < 0 ? 1 : -1);
      else if (dy > SWIPE_MIN * 1.6 && Math.abs(dy) > Math.abs(dx) * 1.5) opts.onDismiss?.();
    } else if (!start.moved && !start.pinch) {
      if (now - lastTap < DOUBLE_TAP_MS && Math.hypot(ev.clientX - lastTapX, ev.clientY - lastTapY) < 28) {
        if (scale > 1.01) layout(); else zoomAt(2.5, ev.clientX, ev.clientY);
        lastTap = -Infinity;
      } else {
        lastTap = now; lastTapX = ev.clientX; lastTapY = ev.clientY;
      }
    }
    start = null;
  }
  function wheel(ev) {
    ev.preventDefault();
    zoomAt(scale * Math.exp(-ev.deltaY * 0.0015), ev.clientX, ev.clientY);
  }
  view.addEventListener('pointerdown', down);
  view.addEventListener('pointermove', move);
  view.addEventListener('pointerup', up);
  view.addEventListener('pointercancel', up);
  view.addEventListener('wheel', wheel, { passive: false });
  // Re-fit only when the viewer's size really changes (rotation, window resize), so the
  // observer's first callback cannot undo a zoom that came before it.
  const ro = win.ResizeObserver ? new win.ResizeObserver(() => {
    const now = `${view.clientWidth}x${view.clientHeight}`;
    if (now !== seen) { const first = !seen; seen = now; if (!first || scale <= 1.01) layout(); }
  }) : null;
  ro?.observe(view);
  return {
    layout,
    zoomAt,
    reset: () => layout(),
    get scale() { return scale; },
    destroy() { ro?.disconnect(); },
  };
}

// ---------------------------------------------------------------------------------------------
// Lightbox: full screen, one per page, opened by gallery, carousel and image.

export function openLightbox(doc, items, index, opts = {}) {
  const win = doc.defaultView;
  const prevFocus = doc.activeElement;
  const prevOverflow = doc.documentElement.style.overflow;
  doc.documentElement.style.overflow = 'hidden';
  let i = clamp(index | 0, 0, items.length - 1);
  const img = h(doc, 'img', { alt: '', draggable: 'false' });
  const stage = h(doc, 'div', { class: 'lc-lb-stage' }, img);
  const count = h(doc, 'div', { class: 'lc-lb-count', 'aria-live': 'polite' });
  const cap = h(doc, 'div', { class: 'lc-lb-cap' });
  const many = items.length > 1;
  const btn = (label, text, on, extra = {}) => h(doc, 'button', { type: 'button', class: 'lc-lb-btn', 'aria-label': label, title: label, onclick: on, ...extra }, text);
  const close = btn('Close', '\u2715', () => done());
  const view = h(doc, 'div', { class: 'lc-lb-view' }, stage,
    many ? btn('Previous', '\u2039', () => go(-1), { class: 'lc-lb-btn lc-lb-side', 'data-dir': 'prev' }) : null,
    many ? btn('Next', '\u203a', () => go(1), { class: 'lc-lb-btn lc-lb-side', 'data-dir': 'next' }) : null);
  const bar = h(doc, 'div', { class: 'lc-lb-bar' }, count,
    btn('Zoom in', '+', () => pz.zoomAt(pz.scale * 1.6, ...centre())),
    btn('Zoom out', '\u2212', () => pz.zoomAt(pz.scale / 1.6, ...centre())),
    opts.onSelect ? btn('Select', 'Select', () => opts.onSelect(items[i], i)) : null,
    close);
  const box = h(doc, 'div', { class: 'lc lc-lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Picture viewer', 'data-theme': 'dark' }, bar, view, cap);
  const centre = () => { const r = view.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  const pz = panZoom(view, stage, { onSwipe: (d) => go(d), onDismiss: () => done() });

  function show() {
    const it = items[i];
    count.textContent = many ? `${i + 1} / ${items.length}` : '';
    cap.textContent = it.caption || it.alt || '';
    img.alt = it.alt || '';
    box.dataset.index = String(i);
    box.dataset.ready = 'false';
    // Fit once per picture: a late load event must not undo a zoom the person already made.
    let fitted = false;
    const loaded = () => {
      if (fitted) return;
      fitted = true;
      pz.layout(img.naturalWidth || it.w || 800, img.naturalHeight || it.h || 600);
      box.dataset.ready = 'true';
    };
    img.onload = loaded;
    img.src = it.src;
    if (img.complete && img.naturalWidth) loaded();
    opts.onIndex?.(i);
  }
  function go(d) {
    if (!many) return;
    i = (i + d + items.length) % items.length;
    show();
  }
  function key(ev) {
    // The viewer owns the keyboard while open; the page behind must not also act on a key.
    if (['Escape', 'ArrowRight', 'ArrowLeft', '+', '=', '-'].includes(ev.key)) ev.stopPropagation();
    if (ev.key === 'Escape') { ev.preventDefault(); done(); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); go(1); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); go(-1); }
    else if (ev.key === '+' || ev.key === '=') pz.zoomAt(pz.scale * 1.6, ...centre());
    else if (ev.key === '-') pz.zoomAt(pz.scale / 1.6, ...centre());
    else if (ev.key === 'Tab') {
      const f = Array.from(box.querySelectorAll('button')).filter((b) => b.offsetParent !== null);
      if (!f.length) return;
      const k = f.indexOf(doc.activeElement);
      ev.preventDefault();
      f[(k + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  }
  function done() {
    doc.removeEventListener('keydown', key, true);
    pz.destroy();
    box.remove();
    doc.documentElement.style.overflow = prevOverflow;
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    opts.onClose?.(i);
  }
  doc.addEventListener('keydown', key, true);
  doc.body.appendChild(box);
  show();
  win.requestAnimationFrame(() => close.focus());
  return { close: done, go, get index() { return i; }, element: box };
}

// ---------------------------------------------------------------------------------------------
// Components.

const R = {};

R.stack = (n, c) => h(c.doc, 'div', { class: 'lc-stack', 'data-dir': n.direction, 'data-gap': n.gap }, (n.children || []).map((k) => c.node(k)));
R.text = (n, c) => h(c.doc, 'p', { class: 'lc-text', text: n.markdown });
R.notice = (n, c) => h(c.doc, 'div', { class: 'lc-notice', role: 'note', 'data-tone': n.tone, text: n.text });

function tapImage(c, it, path, onOpen, eager) {
  return h(c.doc, 'button', { type: 'button', class: 'lc-tap', 'data-sel': path, 'aria-label': `Open ${it.alt || 'picture'} full screen`, onclick: onOpen },
    h(c.doc, 'img', { src: c.src(it.thumb || it.src), alt: it.alt || '', width: it.w, height: it.h, loading: eager ? 'eager' : 'lazy', decoding: 'async' }));
}

function itemsFor(c, items) {
  return items.map((it) => ({ ...it, src: c.src(it.src) }));
}

R.image = (n, c) => {
  const it = n;
  const open = () => c.lightbox([it], 0, n.id);
  const body = n.zoom === false
    ? h(c.doc, 'img', { src: c.src(n.src), alt: n.alt || '', width: n.w, height: n.h, style: 'max-width:100%;height:auto' })
    : tapImage(c, it, `${n.id}`, open, true);
  return h(c.doc, 'figure', { class: 'lc-figure' }, body, n.caption ? h(c.doc, 'figcaption', { text: n.caption }) : null);
};

R.gallery = (n, c) => {
  const items = n.items || [];
  const grid = h(c.doc, 'div', { class: 'lc-gallery', 'data-layout': n.layout || 'grid', role: 'list' });
  items.forEach((it, i) => {
    const open = () => (n.lightbox === false ? null : c.lightbox(items, i, n.id));
    const cell = tapImage(c, it, `${n.id}/item/${i}`, open, i < 8);
    cell.setAttribute('role', 'listitem');
    grid.append(cell);
  });
  return grid;
};

R.carousel = (n, c) => {
  const items = n.items || [];
  const loop = n.loop !== false;
  const track = h(c.doc, 'div', { class: 'lc-track', tabindex: '0', 'aria-roledescription': 'carousel', 'aria-label': n.alt || 'Pictures' });
  const dots = h(c.doc, 'div', { class: 'lc-dots' });
  let cur = clamp(n.start | 0, 0, Math.max(0, items.length - 1));
  items.forEach((it, i) => {
    track.append(h(c.doc, 'figure', { class: 'lc-slide', 'aria-roledescription': 'slide', 'aria-label': `${i + 1} of ${items.length}` },
      tapImage(c, it, `${n.id}/item/${i}`, () => c.lightbox(items, i, n.id, (k) => goTo(k, false)), i === cur),
      it.caption ? h(c.doc, 'figcaption', { text: it.caption }) : null));
    dots.append(h(c.doc, 'button', { type: 'button', class: 'lc-dot', 'aria-label': `Show ${i + 1}`, onclick: () => goTo(i) }));
  });
  const root = h(c.doc, 'div', { class: 'lc-carousel', 'data-index': cur }, track);
  function mark() {
    root.dataset.index = String(cur);
    Array.from(dots.children).forEach((d, i) => d.setAttribute('aria-current', i === cur ? 'true' : 'false'));
  }
  // A programmatic scroll owns the index until it settles, so a mid-flight scroll event
  // cannot pull it back to the slide it is leaving.
  let target = null;
  function goTo(i, smooth = true) {
    if (!items.length) return;
    cur = loop ? (i + items.length) % items.length : clamp(i, 0, items.length - 1);
    const slide = track.children[cur];
    target = slide.offsetLeft - track.offsetLeft;
    const reduce = c.doc.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: target, behavior: smooth && !reduce ? 'smooth' : 'auto' });
    mark();
  }
  if (items.length > 1) {
    root.append(
      h(c.doc, 'button', { type: 'button', class: 'lc-nav', 'data-dir': 'prev', 'aria-label': 'Previous', onclick: () => goTo(cur - 1) }, '\u2039'),
      h(c.doc, 'button', { type: 'button', class: 'lc-nav', 'data-dir': 'next', 'aria-label': 'Next', onclick: () => goTo(cur + 1) }, '\u203a'),
      dots);
  }
  let t = null;
  track.addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (target !== null) {
        if (Math.abs(track.scrollLeft - target) > 2) return;
        target = null;
        return;
      }
      const k = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      if (k !== cur && k >= 0 && k < items.length) { cur = k; mark(); }
    }, 120);
  }, { passive: true });
  track.addEventListener('pointerdown', () => { target = null; }, { passive: true });
  track.addEventListener('touchstart', () => { target = null; }, { passive: true });
  track.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') { ev.preventDefault(); goTo(cur + 1); }
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); goTo(cur - 1); }
  });
  mark();
  c.later(() => goTo(cur, false));
  if (n.autoplay_s > 0 && items.length > 1) {
    const reduce = c.doc.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!reduce) c.timer(() => { if (!root.matches(':hover,:focus-within')) goTo(cur + 1); }, n.autoplay_s * 1000);
  }
  root.lcGo = goTo;
  return root;
};

// Dashboard tiles. Each tile draws its own age and goes stale against the page clock.

function foot(c, n) {
  const f = h(c.doc, 'div', { class: 'lc-foot' });
  c.timed.push({ n, f });
  return f;
}

function tile(c, n, ...body) {
  const t = h(c.doc, 'section', { class: 'lc-tile', 'data-sel': n.id, 'data-type': n.type, 'data-wide': n.wide ? 'true' : null, 'aria-label': n.label || n.title || n.id },
    ...body);
  if (n.at || c.live) t.append(foot(c, n));
  return t;
}

function empty(c, words) { return h(c.doc, 'div', { class: 'lc-empty', text: words }); }

R.number = (n, c) => tile(c, n, h(c.doc, 'div', { class: 'lc-label', text: n.label }),
  n.value === undefined || n.value === null
    ? empty(c, 'no reading yet - not zero, just nothing')
    : h(c.doc, 'div', { class: 'lc-value', 'data-tone': n.tone, 'data-value': String(n.value) }, fmtValue(n.value), n.unit ? h(c.doc, 'small', { text: n.unit }) : null),
  n.delta ? h(c.doc, 'div', { class: 'lc-row', text: n.delta }) : null);

export function trendPoints(nums, w = 100, hgt = 30, top) {
  const v = nums.filter((x) => typeof x === 'number');
  if (v.length < 2) return null;
  const lo = top ? 0 : Math.min(...v), hi = top || Math.max(...v);
  const span = hi - lo || 1;
  return v.map((x, i) => `${((i / (v.length - 1)) * w).toFixed(2)},${(hgt - 2 - ((x - lo) / span) * (hgt - 4)).toFixed(2)}`).join(' ');
}

function trend(c, nums, top, label) {
  const pts = trendPoints(nums || [], 100, 30, top);
  if (!pts) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = c.doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 100 30');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'lc-trend');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  const line = c.doc.createElementNS(ns, 'polyline');
  line.setAttribute('points', pts);
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '2');
  line.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(line);
  return svg;
}

R.series = (n, c) => {
  const v = (n.points || []).filter((x) => typeof x === 'number');
  const last = v[v.length - 1];
  return tile(c, n, h(c.doc, 'div', { class: 'lc-label', text: n.label }),
    v.length === 0 ? empty(c, 'no points yet - not zero, just nothing')
      : h(c.doc, 'div', { class: 'lc-value', 'data-value': String(last) }, fmtValue(last), n.unit ? h(c.doc, 'small', { text: n.unit }) : null),
    trend(c, v, n.top, `${n.label}: ${v.length} points, last ${last}`));
};

R.gauge = (n, c) => {
  const has = typeof n.value === 'number';
  const scaled = has && n.min !== undefined && n.max !== undefined && n.max > n.min && n.value >= n.min && n.value <= n.max;
  let tone;
  if (has && n.warn !== undefined && n.crit !== undefined) {
    const high = n.crit >= n.warn;
    tone = (high ? n.value >= n.crit : n.value <= n.crit) ? 'bad' : (high ? n.value >= n.warn : n.value <= n.warn) ? 'warn' : 'good';
  }
  const pct = (x) => `${(((x - n.min) / (n.max - n.min)) * 100).toFixed(2)}%`;
  return tile(c, n, h(c.doc, 'div', { class: 'lc-label', text: n.label }),
    !has ? empty(c, 'no reading yet - not zero, just nothing')
      : h(c.doc, 'div', { class: 'lc-value', 'data-tone': tone, 'data-value': String(n.value) }, fmtValue(n.value), n.unit ? h(c.doc, 'small', { text: n.unit }) : null),
    has && !scaled && n.min !== undefined ? empty(c, 'the reading is off its own scale - not drawn') : null,
    scaled ? h(c.doc, 'div', { class: 'lc-bar', role: 'meter', 'aria-valuemin': n.min, 'aria-valuemax': n.max, 'aria-valuenow': n.value },
      h(c.doc, 'span', { style: `width:${pct(n.value)}`, 'data-tone': tone }),
      n.warn !== undefined ? h(c.doc, 'i', { style: `left:${pct(n.warn)}`, title: `warn ${n.warn}` }) : null,
      n.crit !== undefined ? h(c.doc, 'i', { style: `left:${pct(n.crit)}`, title: `crit ${n.crit}` }) : null) : null);
};

R.progress = (n, c) => {
  const has = typeof n.value === 'number';
  const max = typeof n.max === 'number' && n.max > 0 ? n.max : 100;
  const segs = n.segments && n.segments.length
    ? n.segments.map((s) => h(c.doc, 'span', { style: `width:${((s.value / max) * 100).toFixed(2)}%`, 'data-tone': s.tone, title: `${s.label || ''} ${s.value}` }))
    : has ? [h(c.doc, 'span', { style: `width:${Math.min(100, (n.value / max) * 100).toFixed(2)}%` })] : [];
  const pctText = has ? `${((n.value / max) * 100).toFixed(1)}%` : '';
  return tile(c, n, h(c.doc, 'div', { class: 'lc-label', text: n.label }),
    !has && !segs.length ? empty(c, 'no reading yet - not zero, just nothing')
      : h(c.doc, 'div', { class: 'lc-value', 'data-value': has ? String(n.value) : null }, pctText),
    h(c.doc, 'div', { class: 'lc-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': has ? n.value : null }, ...segs),
    h(c.doc, 'div', { class: 'lc-row' },
      n.caption ? h(c.doc, 'span', { text: n.caption }) : null,
      n.rate ? h(c.doc, 'b', { text: n.rate }) : null,
      Number.isFinite(n.eta_s) && !(has && n.value >= max) ? h(c.doc, 'span', { text: `about ${fmtDuration(n.eta_s)} left` }) : null));
};

R.status = (n, c) => tile(c, n,
  h(c.doc, 'div', { class: 'lc-row' }, h(c.doc, 'b', { text: n.title }), n.pill ? h(c.doc, 'span', { class: 'lc-pill', 'data-tone': n.tone, text: n.pill }) : null),
  n.blurb ? h(c.doc, 'div', { class: 'lc-text', text: n.blurb }) : null,
  ...(n.stats || []).map((s) => h(c.doc, 'div', { class: 'lc-row' }, h(c.doc, 'span', { text: s.label }), h(c.doc, 'b', { 'data-tone': s.tone, text: fmtValue(s.value) }))),
  n.trend ? trend(c, n.trend, undefined, `${n.title} trend`) : null,
  n.note ? h(c.doc, 'div', { class: 'lc-cap', text: n.note }) : null);

R.log = (n, c) => {
  const lines = n.lines || [];
  const pre = h(c.doc, 'pre', { class: 'lc-log' }, lines.length ? lines.map((l) => h(c.doc, 'div', { 'data-level': l.level, text: l.text })) : 'no lines yet');
  c.later(() => { pre.scrollTop = pre.scrollHeight; });
  return tile(c, { wide: true, ...n }, n.label ? h(c.doc, 'div', { class: 'lc-label', text: n.label }) : null, pre);
};

R.dashboard = (n, c) => {
  c.live = n.live || null;
  const chip = h(c.doc, 'span', { class: 'lc-chip', role: 'status' });
  const banner = h(c.doc, 'div', { class: 'lc-banner', role: 'alert', hidden: true });
  c.liveEls = { chip, banner };
  return h(c.doc, 'div', { class: 'lc-dash', 'data-sel': n.id },
    h(c.doc, 'header', { class: 'lc-dash-head' },
      h(c.doc, 'div', { class: 'lc-dash-titles' },
        n.eyebrow ? h(c.doc, 'div', { class: 'lc-eyebrow', text: n.eyebrow }) : null,
        n.title ? h(c.doc, 'h2', { text: n.title }) : null,
        n.lede ? h(c.doc, 'p', { class: 'lc-lede', text: n.lede }) : null),
      n.live ? chip : null),
    banner,
    h(c.doc, 'div', { class: 'lc-tiles' }, (n.tiles || []).map((k) => c.node(k))));
};

// ---------------------------------------------------------------------------------------------
// Render.

function tick(c) {
  const now = c.now();
  const ls = liveState(c.live, now);
  if (c.liveEls && c.live) {
    const { chip, banner } = c.liveEls;
    const word = { live: 'live', stale: 'stale', final: 'final', orphan: 'orphaned' }[ls.state] || ls.state;
    const at = c.live.at ? ` \u00b7 ${ageWords((now - Date.parse(c.live.at)) / 1000)}` : '';
    chip.dataset.state = ls.state;
    chip.textContent = word + at;
    c.root.dataset.live = ls.state;
    if (ls.state === 'live') { banner.hidden = true; }
    else {
      banner.hidden = false;
      banner.dataset.state = ls.state;
      banner.textContent = ls.state === 'final'
        ? `Final snapshot${c.live.at ? ` taken ${new Date(c.live.at).toLocaleString()}` : ''}${ls.why ? ` - ${ls.why}` : ''}. Nothing here updates any more.`
        : ls.state === 'orphan'
          ? `Orphaned: ${ls.why || 'its owner and sources are gone'}. Frozen; these numbers are old.`
          : `Stale: ${ls.why}. These numbers are old.`;
    }
  }
  let staleTiles = 0;
  for (const { n, f } of c.timed) {
    const fr = freshness(n, ls.state === 'stale' ? null : c.live, now);
    const tileEl = f.parentElement;
    const st = ls.state === 'stale' ? 'stale' : fr.state;
    if (tileEl) tileEl.dataset.fresh = st;
    if (fr.state === 'stale') staleTiles++;
    f.replaceChildren();
    if (n.at) f.append(h(c.doc, 'span', { text: `as of ${ageWords((now - Date.parse(n.at)) / 1000)}` }));
    if (fr.state === 'stale') f.append(h(c.doc, 'span', { class: 'lc-why', text: `stale - ${fr.why}` }));
    else if (ls.state === 'stale' && n.at) f.append(h(c.doc, 'span', { class: 'lc-why', text: 'stale' }));
    else if (fr.state === 'final') f.append(h(c.doc, 'span', { text: 'final' }));
    else if (fr.state === 'orphan') f.append(h(c.doc, 'span', { class: 'lc-why', text: 'orphaned' }));
  }
  // A live page with silent sources must not wear a green chip.
  if (c.liveEls && c.live && ls.state === 'live' && staleTiles) {
    c.liveEls.chip.dataset.state = 'stale';
    c.liveEls.chip.textContent += ` \u00b7 ${staleTiles} stale`;
  }
}

/**
 * Draw `doc` into `el`. Returns a handle: update(doc) redraws and keeps the lightbox open,
 * open(id, index) opens a gallery or carousel item full screen, destroy() removes everything.
 */
export function render(doc, el, opts = {}) {
  const d = el.ownerDocument;
  injectStyles(d);
  const root = d.createElement('div');
  root.className = 'lc';
  root.dataset.theme = opts.theme || 'auto';
  el.replaceChildren(root);
  let timers = [];
  let lb = null;
  let c;
  const itemsById = new Map();

  function build(next) {
    timers.forEach((t) => clearInterval(t));
    timers = [];
    itemsById.clear();
    const pending = [];
    c = {
      doc: d,
      root,
      live: null,
      liveEls: null,
      timed: [],
      now: opts.now || (() => Date.now()),
      src: (s) => (opts.resolveSrc ? opts.resolveSrc(s) : s),
      later: (fn) => pending.push(fn),
      timer: (fn, ms) => timers.push(setInterval(fn, ms)),
      lightbox(items, i, id, onIndex) {
        lb = openLightbox(d, itemsFor(c, items), i, {
          onSelect: opts.onSelect ? (it, k) => opts.onSelect({ path: `${id}/item/${k}`, item: it }) : null,
          onIndex,
          onClose: () => { lb = null; },
        });
        return lb;
      },
      node(n) {
        const fn = n && R[n.type];
        if (n && (n.type === 'gallery' || n.type === 'carousel')) itemsById.set(n.id, n.items || []);
        if (n && n.type === 'image') itemsById.set(n.id, [n]);
        const out = fn ? fn(n, c) : h(d, 'div', { class: 'lc-unknown', text: (n && n.alt) || `[${n && n.type}]` });
        if (n && n.id && !out.dataset.sel) out.dataset.sel = n.id;
        return out;
      },
    };
    const errs = validate(next);
    root.dataset.valid = errs.length ? 'false' : 'true';
    root.replaceChildren(c.node(next));
    pending.forEach((fn) => d.defaultView.requestAnimationFrame(fn));
    tick(c);
    timers.push(setInterval(() => tick(c), opts.tickMs || 5000));
    return errs;
  }
  build(doc);

  return {
    root,
    update(next) { return build(next); },
    open(id, index = 0) {
      const items = itemsById.get(id);
      if (!items) return null;
      return c.lightbox(items, index, id);
    },
    tick: () => tick(c),
    get lightbox() { return lb; },
    destroy() {
      timers.forEach((t) => clearInterval(t));
      lb?.close();
      root.remove();
    },
  };
}

if (typeof globalThis !== 'undefined') {
  globalThis.LetibotComponents = { VERSION, UI_VERSION, SCHEMA, validate, render, openLightbox, panZoom, freshness, liveState, ageWords, trendPoints, fmtDuration };
}
