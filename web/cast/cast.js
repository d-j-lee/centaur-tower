// 캐스트 키트 — 세션을 일의 갈래로 나눠 캐릭터를 정하고, 메인 키워드를 명찰로 단다.
// 의존성 없음 · 빌드 없음 · ES 모듈. 브라우저와 Node 20+ 에서 같게 돈다.
// 자료(갈래 · 말 · 캐릭터 · 그림 경로)는 모두 cast.json 에 있고, 여기에는 규칙만 있다.
//
//   import { assign, stateOf, parts, mount, blinker, meter } from './cast/cast.js';
//   const cast = await (await fetch('./cast/cast.json')).json();
//   const who = assign(sessions, cast, { prev: who });        // id → { role, character, label, basis, reason }
//   mount(el, who.get(s.id), cast, { state: stateOf(s), base: './cast/' });

/** 근거의 세기: 덮어쓰기 > 표지 > 말 > 모양 > 기본. */
export const BASIS = { default: 0, shape: 1, keyword: 2, tag: 3, override: 4 };
export const STATES = ['needs_you', 'working', 'your_turn', 'idle', 'alarm'];
/** 관제탑 상태 → 곁(gyeot)의 기분. */
const MOOD = { needs_you: 'waiting', working: 'working', your_turn: 'done', idle: 'sleep', alarm: 'alert' };
/** 한 칸에서 읽는 글자 수의 상한. 사람이 쓴 긴 글이 정규식을 오래 붙잡지 않게 한다. */
const MAX_TEXT = 500;
const STRONG = 99;

const text = (v) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : typeof v === 'number' ? String(v) : '');
const lower = (v) => text(v).toLowerCase();
const ASCII = /^[\x20-\x7e]+$/;
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const URL_RE = /\b(?:https?:\/\/|www\.|localhost:\d+)\S*/gi;
const noUrl = (t) => t.replace(URL_RE, ' ');

export function roleOf(cast, id) {
  return cast.roles.find((r) => r.id === id) ?? null;
}
const defaultRole = (cast) => roleOf(cast, cast.default) ?? cast.roles.at(-1);

/**
 * 말 하나가 글에 있는가. 한글은 조사가 붙으니 포함으로 본다.
 * 영어는 낱말 하나로만 맞는다. 끝에 '*'를 단 말(refactor*)만 뒤에 무엇이 붙어도 맞는다.
 */
function has(t, word) {
  let w = lower(word);
  if (!w) return false;
  const stem = w.endsWith('*');
  if (stem) w = w.slice(0, -1);
  if (!ASCII.test(w)) return t.includes(w);
  return new RegExp(`(?<![a-z0-9])${escapeRe(w)}${stem ? '' : '(?![a-z0-9])'}`).test(t);
}

/** 갈래 표지 글자 → 갈래: id, 이름 전체(띄어쓰기 · 가운뎃점 없이), 이름의 첫 낱말, 그 갈래가 따로 적은 표지 말(`tags`). */
function roleTag(cast, t) {
  const w = lower(t);
  if (!w) return null;
  return cast.roles.find((x) => {
    const label = lower(x.label);
    return x.id === w || label.replace(/[\s·]/g, '') === w || label.split(/\s/)[0] === w || (Array.isArray(x.tags) && x.tags.some((g) => lower(g) === w));
  }) ?? null;
}

/** 해시: 글 맨 앞이나 빈칸 뒤의 #낱말만(주소의 #조각은 아니다). */
const HASH_RE = /(?:^|\s)#([^\s#[\]]+)/g;
const hashValue = (m) => m[1].replace(/[:,.;!?)]+$/, '');
/** 대괄호 표지: [낱말 …] 의 첫 낱말. 대괄호 안에 다른 대괄호가 없을 때만(긴 입력에서 되돌아가며 헤매지 않게). */
const BRACKET_RE = /\[([^\]\s[]+)[^\][]*\]/g;

/** 세션이 스스로 단 갈래 표지: [비서] · #scout · [대규모] … 반환: { role, tag } — tag 는 세션에 쓰인 표지(소문자, `[리뷰]` · `#scout`). */
function tagged(session, cast) {
  const t = noUrl([session.name, session.title, session.northStar].map(lower).join(' '));
  for (const m of t.matchAll(BRACKET_RE)) {
    const r = roleTag(cast, m[1]);
    if (r) return { role: r, tag: `[${m[1]}]` };
  }
  for (const m of t.matchAll(HASH_RE)) {
    const v = hashValue(m);
    const r = roleTag(cast, v);
    if (r) return { role: r, tag: `#${v}` };
  }
  return null;
}

/** 브랜치 이름에서 원격 · refs · 세션 머리말을 벗긴다. */
const bareBranch = (branch) => lower(branch).replace(/^(refs\/heads\/|refs\/remotes\/)?(origin\/)?(claude\/)?/, '');

function branchHead(branch) {
  const m = /^([a-z]+)[/_-]/.exec(bareBranch(branch));
  return m ? m[1] : null;
}

/**
 * 갈래 하나를 정한다. 반환: { role, basis, score, reason }.
 * opts.overrides: [{ project | name | branch, role }] — 값이 같거나 '접두*' 로 맞으면 그 갈래.
 */
export function classify(session, cast, opts = {}) {
  session = session ?? {};
  for (const o of opts.overrides ?? []) {
    for (const f of ['project', 'name', 'branch']) {
      if (o?.[f] == null || session[f] == null) continue;
      const want = lower(o[f]);
      const got = lower(session[f]);
      if (want.endsWith('*') ? got.startsWith(want.slice(0, -1)) : got === want) {
        if (roleOf(cast, o.role)) return { role: o.role, basis: 'override', score: STRONG, reason: `${f}=${text(session[f])}` };
      }
    }
  }
  const t = tagged(session, cast);
  if (t) return { role: t.role.id, basis: 'tag', score: STRONG, reason: t.tag };   // 근거는 낱말이 아니라 쓰인 표지(어느 말의 화면에서도 같다)

  const weights = cast.fields ?? { name: 3, northStar: 2, title: 2, branch: 2, project: 1 };
  const head = branchHead(session.branch);
  let best = null;
  for (const r of cast.roles) {
    let score = 0;
    const hits = [];
    for (const [f, w] of Object.entries(weights)) {
      const fieldText = noUrl(lower(session[f]));
      if (!fieldText) continue;
      for (const word of r.words ?? []) if (has(fieldText, word)) { score += w; hits.push(word); }
    }
    if (head && (r.branch ?? []).includes(head)) { score += weights.branch ?? 2; hits.push(`${head}/`); }
    if (score > 0 && (!best || score > best.score)) best = { role: r.id, basis: 'keyword', score, reason: [...new Set(hits)].slice(0, 4).join(', ') };
  }
  if (best) return best;

  const c = session.counts ?? {};
  const big = { files: c.files ?? 0, agents: session.agents?.total ?? 0, tasks: session.taskProgress?.total ?? 0 };
  for (const r of cast.roles) {
    const sh = r.shape;
    if (!sh) continue;
    const why = Object.keys(sh).find((k) => big[k] >= sh[k]);
    if (why) return { role: r.id, basis: 'shape', score: 0, reason: `${why} ${big[why]}` };
  }
  return { role: defaultRole(cast).id, basis: 'default', score: 0, reason: '' };
}

// ───────────────────────── 명찰 ─────────────────────────

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|\p{Extended_Pictographic}/u;
const graphemes = (t) => (typeof Intl !== 'undefined' && Intl.Segmenter
  ? [...new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(t)].map((g) => g.segment)
  : Array.from(t));

/** 화면 폭(한글 · 한자 · 전각 · 그림 글자는 2, 나머지 1). */
export function widthOf(t) {
  return graphemes(t).reduce((n, g) => n + (WIDE.test(g) ? 2 : 1), 0);
}

/** 폭 max 안으로 자르고 말줄임표를 단다. */
export function clip(t, max) {
  if (widthOf(t) <= max) return t;
  let out = '';
  for (const g of graphemes(t)) {
    if (widthOf(out + g) > max - 1) break;
    out += g;
  }
  return `${out}…`;
}

/** 낱말 끝에서 뗄 것: 말끝(해줘 …)과, 이름씨 끝으로는 잘 쓰이지 않는 조사만(과 · 로 · 의 · 도는 결과 · 매크로 · 회의 · 아보카도처럼 낱말의 일부일 때가 많다). */
const ENDING = /(해줘|해주세요|하기|하자|해요|하고|해서)$/;
const PARTICLE = /(에서|에게|으로|을|를|은|는|에)$/;
const ID_LIKE = (t) => /^[0-9a-f]{6,}$/i.test(t) || /^\d+$/.test(t) || /^(?=[0-9a-z]*\d)[0-9a-z]{16,}$/i.test(t);   // 커밋 · 숫자 · 세션 id(숫자가 섞인 긴 영숫자)

function tokens(t) {
  return noUrl(text(t))
    .replace(/\[[^\][]*\]/g, ' ')
    .split(/[\s,;:!?'"`()[\]{}<>|\\/~@$%^&*+=]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))    // 점은 낱말 안(CLAUDE.md)에서는 남기고 끝에서만 뗀다
    .filter(Boolean);
}

/** 쓸 만한 낱말 하나: 해시 · 조사 · 불용어(일의 종류를 말하는 말 포함) · 숫자 · 세션 id · 주소 같은 것을 거른다. */
function pick(t, cast) {
  const stop = new Set((cast.stopwords ?? []).map(lower));
  for (let tok of tokens(t)) {
    if (tok.startsWith('#') || ID_LIKE(tok)) continue;
    if (!ASCII.test(tok)) {
      tok = tok.replace(ENDING, '');
      const cut = tok.replace(PARTICLE, '');
      if (cut !== tok && graphemes(cut).length >= 2) tok = cut;
    }
    if (stop.has(lower(tok))) continue;
    if (graphemes(tok).length < 2) continue;      // 한 글자(주 · 왜 …)는 명찰로 약하다
    return tok;
  }
  return null;
}

function fromBranch(branch, cast) {
  const b = bareBranch(branch);
  if (!b || /^(main|master|develop|dev|head|trunk)$/.test(b)) return null;
  const stop = new Set((cast.stopwords ?? []).map(lower));
  const last = b.split('/').filter(Boolean).at(-1) ?? '';
  const trimmed = last
    .replace(/^(feat|feature|fix|hotfix|bugfix|chore|docs|spike|exp|try)[-_]/, '')
    .replace(/[-_](?=[0-9a-z]*\d)[0-9a-z]{16,}$/, '')   // 세션 id 꼬리
    .replace(/[-_][0-9a-f]{6,}$/, '')         // 커밋 꼬리
    .replace(/[-_]\d{6,8}$/, '');             // 날짜 꼬리
  if (!trimmed || ID_LIKE(trimmed) || stop.has(trimmed) || (cast.roles ?? []).some((r) => (r.branch ?? []).includes(trimmed))) return null;
  return trimmed;
}

/** 세션의 메인 키워드. 반환: { text, from } — from: hash | name | branch | title | northStar | project | none */
export function keywordOf(session, cast) {
  session = session ?? {};
  const max = cast.maxWidth ?? 12;
  const out = (t, from) => ({ text: clip(t, max), from });
  for (const f of ['name', 'title', 'northStar']) {
    for (const m of noUrl(text(session[f])).matchAll(HASH_RE)) {
      const tag = hashValue(m);
      if (!roleTag(cast, tag) && !ID_LIKE(tag) && graphemes(tag).length >= 2) return out(tag, 'hash');
    }
  }
  const name = pick(session.name, cast);
  if (name) return out(name, 'name');
  const br = fromBranch(session.branch, cast);
  if (br) return out(br, 'branch');
  for (const f of ['title', 'northStar']) {
    const w = pick(session[f], cast);
    if (w) return out(w, f);
  }
  if (text(session.project)) return out(text(session.project), 'project');
  return { text: '', from: 'none' };
}

// ───────────────────────── 배정 ─────────────────────────

const startOf = (a) => {
  const v = typeof a.startedAt === 'string' ? Date.parse(a.startedAt) : a.startedAt;
  return Number.isFinite(v) ? v : Infinity;
};
const byStart = (x, y) => startOf(x) - startOf(y) || String(x.id).localeCompare(String(y.id));

/**
 * 세션들에 캐릭터와 명찰을 정한다. 반환: Map(id → { id, role, roleLabel, basis, reason, character, keyword, from, label }).
 * 갈래는 세션의 잘 바뀌지 않는 칸(이름 · 목표 · 제목 · 브랜치 · 프로젝트)과 커지기만 하는 모양으로 정하므로,
 * 같은 세션은 다시 열어도 같은 얼굴이다. 덮어쓰기와 표지는 바꾸는 즉시 따른다.
 * opts.prev: 지난번 반환값(Map 또는 같은 모양의 객체). 자료가 잠깐 비어 '기본'으로 떨어질 때만 지난 갈래를 지킨다.
 * opts.available: 쓸 수 있는 캐릭터 id 목록(기본: cast.characters 전부. 매니페스트에 없는 id 는 거른다).
 * opts.overrides: classify 와 같다.
 * opts.spread: 같은 갈래의 세션이 여럿이면 둘째부터 그 갈래의 다음 캐릭터를 세운다(기본은 끔: 캐릭터 = 갈래).
 *   spread 는 그때그때 시작 순서로 나누므로 먼저 시작한 세션이 사라지면 나머지의 대역이 바뀔 수 있다.
 */
export function assign(sessions, cast, opts = {}) {
  const available = new Set((opts.available ?? Object.keys(cast.characters)).filter((id) => id in cast.characters));
  const prev = opts.prev instanceof Map ? opts.prev : new Map(Object.entries(opts.prev ?? {}));
  const out = new Map();
  for (const s of sessions ?? []) {
    if (!s || s.id == null) continue;
    let c = classify(s, cast, opts);
    const p = prev.get(s.id) ?? prev.get(String(s.id));
    if (c.basis === 'default' && p && roleOf(cast, p.role) && BASIS[p.basis] > BASIS.default && BASIS[p.basis] < BASIS.tag) {
      c = { role: p.role, basis: p.basis, score: p.score ?? 0, reason: p.reason ?? '' };
    }
    const role = roleOf(cast, c.role) ?? defaultRole(cast);
    const character = role.cast.find((id) => available.has(id)) ?? (available.has(cast.host) ? cast.host : [...available][0]) ?? null;
    const kw = keywordOf(s, cast);
    out.set(s.id, { id: s.id, role: role.id, roleLabel: role.label, basis: c.basis, score: c.score, reason: c.reason, character, keyword: kw.text, from: kw.from, label: kw.text, startedAt: s.startedAt ?? null });
  }
  // spread: 같은 갈래가 여럿이면 시작 순서로 대역을 돌려 쓴다(곁은 다른 대역이 없을 때만)
  if (opts.spread) {
    const byRole = new Map();
    for (const a of out.values()) (byRole.get(a.role) ?? byRole.set(a.role, []).get(a.role)).push(a);
    for (const [rid, g] of byRole) {
      const chain = roleOf(cast, rid).cast.filter((id) => available.has(id));
      const pool = chain.length > 1 ? chain.filter((id) => id !== cast.host) : chain;
      if (!pool.length) continue;
      g.sort(byStart).forEach((a, i) => { a.character = pool[i % pool.length]; });
    }
  }
  // 같은 캐릭터에 같은 명찰이면 시작 순서로 ·2 ·3 … (먼저 시작한 쪽이 맨 이름을 갖는다)
  const groups = new Map();
  for (const a of out.values()) {
    const k = `${a.character}\u0000${a.keyword}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  const max = cast.maxWidth ?? 12;
  for (const g of groups.values()) {
    if (g.length < 2 || !g[0].keyword) continue;
    g.sort(byStart);
    g.forEach((a, i) => {
      if (!i) return;
      const n = `·${i + 1}`;
      a.label = `${clip(a.keyword, max - widthOf(n))}${n}`;
    });
  }
  return out;
}

/** 관제탑 세션(또는 { state }) → 캐스트 상태. 경보가 웃는 얼굴에 가리지 않게 먼저 본다. */
export function stateOf(session) {
  if (session?.alarm === true || session?.status?.alarm === true) return 'alarm';
  const st = session?.status?.state ?? session?.state;
  return STATES.includes(st) ? st : 'idle';
}

export const moodOf = (state) => MOOD[state] ?? 'idle';

/** 미터 단계 → 주의 사다리 단계(어휘 context_high 와 같은 짝). */
const METER_LEVEL = { fresh: 0, sweat: 1, melt: 2, packed: 0 };

/**
 * 사용량 · 컨텍스트 미터 얼굴(cast.json 의 meter — 녹녹이). percent 는 쓴 비율 0~100(어휘 level() 과 같은 단위).
 * warn 이상이면 땀(sweat), alarm 이상이면 반쯤 녹음(melt). 막 압축했고(opts.compacted === true) 문턱 아래면 다시 뭉친 얼굴(packed).
 * 압축해도 아직 문턱 위면 쓴 비율을 따른다. 값이 수가 아니면(압축했어도) null — 모르는 것을 '보통'으로 그리지 않는다.
 * 미터 캐릭터가 없는 묶음(cast.meter 없음)도 null.
 * 반환: { stage, level, frame, name }. level 은 주의 사다리 단계(0 · 1 · 2).
 */
export function meter(cast, percent, opts) {
  opts = opts ?? {};
  const m = cast?.meter;
  const ch = m ? cast.characters?.[m.character] : null;
  if (!ch?.meter || typeof percent !== 'number' || !Number.isFinite(percent)) return null;
  let stage = percent >= m.alarm ? 'melt' : percent >= m.warn ? 'sweat' : 'fresh';
  if (stage === 'fresh' && opts.compacted === true) stage = 'packed';     // 압축이 문턱 아래로 내렸을 때만 다시 뭉친 얼굴
  const src = ch.meter[opts.size === 'full' ? 'full' : 'bust']?.[stage];
  if (!src) return null;
  return { stage, level: METER_LEVEL[stage], frame: (opts.base ?? '') + src, name: ch.name };
}

// ───────────────────────── 그림 ─────────────────────────

/** 그릴 것들의 경로와 글자. 경로는 cast.json 에 적힌 것만 쓴다(추측해서 만들지 않는다). */
export function parts(a, cast, opts = {}) {
  const state = STATES.includes(opts.state) ? opts.state : 'idle';
  const size = opts.size === 'full' ? 'full' : 'bust';
  const base = opts.base ?? '';
  const ch = cast.characters[a.character];
  if (!ch) return null;
  const blink = ch[`${size}Blink`]?.[state];
  const label = String(a.label ?? a.keyword ?? '');
  const n = /·\d+$/.exec(label);
  return {
    frame: base + ch[size][state],
    blink: blink ? base + blink : null,
    mark: cast.marks?.[state] ? base + cast.marks[state] : null,
    markAt: ch.markAt ?? 'tr',
    tag: n ? label.slice(0, n.index) : label,
    tagN: n ? n[0] : '',
    tagAt: ch.tag?.[size] ?? [0.5, 0.86],
    name: ch.name,
  };
}

/**
 * 맨 DOM 에 아바타를 그리거나 고친다(Preact · React 쪽은 parts() 로 직접 그린다).
 * 글자는 textContent 로만 넣는다(세션 제목은 사람이 쓴 글이다).
 * opts.motion: 없으면 조용한 기본, 'on' 이면 상태마다 끝없이, false 면 멈춤.
 * title 은 캐릭터 이름 · 갈래 · 명찰, 그림의 alt 는 캐릭터 이름 · 갈래다. opts.named === false 면 캐릭터 이름을 부르지 않는다:
 * title 은 갈래 · 명찰만, alt 는 비운다(세션을 이름 하나로 부르는 호스트에서 옆 글이 이미 세션을 부르는 자리).
 */
export function mount(el, a, cast, opts = {}) {
  const p = parts(a, cast, opts);
  const named = opts.named !== false;
  if (!p) { el.replaceChildren(); return el; }
  const doc = el.ownerDocument;
  el.classList.add('cast');
  el.setAttribute('translate', 'no');        // 캐릭터 이름은 고유명사, 명찰은 세션의 글이다
  el.dataset.cast = a.character;
  el.dataset.role = a.role ?? '';
  el.dataset.state = STATES.includes(opts.state) ? opts.state : 'idle';
  el.dataset.size = opts.size === 'full' ? 'full' : 'bust';
  el.dataset.tagpos = ['side', 'below'].includes(opts.tagPos) ? opts.tagPos : 'chest';
  // 움직임: 기본은 조용히(cast.css 의 기본), 'on' 은 상태마다 끝없이, false 는 멈춤
  if (opts.motion === false) el.dataset.motion = 'off'; else if (opts.motion === 'on') el.dataset.motion = 'on'; else delete el.dataset.motion;
  let body = el.querySelector(':scope > .cast-body');
  if (!body) { body = doc.createElement('span'); body.className = 'cast-body'; el.prepend(body); }
  const img = (parent, cls, src) => {
    let n = parent.querySelector(`:scope > .${cls}`);
    if (!src) { n?.remove(); return null; }
    if (!n) { n = doc.createElement('img'); n.className = cls; n.alt = ''; n.decoding = 'async'; n.draggable = false; parent.append(n); }
    if (n.getAttribute('src') !== src) n.setAttribute('src', src);
    return n;
  };
  const frame = img(body, 'cast-frame', p.frame);
  frame.alt = named ? [p.name, a.roleLabel].filter(Boolean).join(' · ') : '';
  img(body, 'cast-blink', p.blink);
  let tag = body.querySelector(':scope > .cast-tag');
  if (p.tag && opts.tag !== false) {
    if (!tag) { tag = doc.createElement('span'); tag.className = 'cast-tag'; body.append(tag); }
    const t = doc.createElement('span');
    t.className = 'cast-tag-t';
    t.textContent = p.tag;
    tag.replaceChildren(t);
    if (p.tagN) { const k = doc.createElement('span'); k.className = 'cast-tag-n'; k.textContent = p.tagN; tag.append(k); }
    tag.style.setProperty('--tag-x', `${p.tagAt[0] * 100}%`);
    tag.style.setProperty('--tag-y', `${p.tagAt[1] * 100}%`);
  } else tag?.remove();
  const mk = img(el, 'cast-mark', opts.mark === false ? null : p.mark);
  if (mk) mk.dataset.at = p.markAt;
  el.title = [named && p.name, a.roleLabel, a.keyword].filter(Boolean).join(' · ');
  return el;
}

/**
 * 눈 깜빡임: 깜빡임 그림이 있는 아바타를 2.6~6.4초마다 하나씩 0.14초 감긴다.
 * 움직임 줄이기 설정이나 data-motion="off" 에서는 깜빡이지 않는다. 반환: 멈추는 함수.
 */
export function blinker(root, opts = {}) {
  const win = root.ownerDocument?.defaultView ?? globalThis;
  const reduce = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const min = opts.min ?? 2600;
  const max = opts.max ?? 6400;
  let timer = null;
  const tick = () => {
    if (!reduce?.matches) {
      const all = [...root.querySelectorAll('.cast:not([data-motion="off"]) .cast-blink')];
      const pick = all[Math.floor(Math.random() * all.length)];
      if (pick) {
        const host = pick.closest('.cast');
        host.dataset.blink = '';
        win.setTimeout(() => { delete host.dataset.blink; }, 140);
      }
    }
    timer = win.setTimeout(tick, min + Math.random() * (max - min) / Math.max(1, Math.sqrt(root.querySelectorAll('.cast').length)));
  };
  timer = win.setTimeout(tick, min);
  return () => win.clearTimeout(timer);
}
