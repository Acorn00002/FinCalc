// 청년파일럿 앱: 주소(#) 기반 화면 전환 + 정책 탐색 + 목표 시뮬레이터 + 캘린더.
// - 온통청년 정리본(data/benefits.json)은 /youth/ 안에서만 쓰고, 정부지원금 메뉴의 데이터·저장값은 건드리지 않는다.
// - 정부24 청년 지원금은 기존 /api/support-programs(ids 모드) + js/subsidy-match.js 판정 엔진을 읽기 전용으로 재사용한다.
// - 모든 서버·데이터 글자는 textContent로만 넣는다(innerHTML 사용 안 함).

import { el } from './ui/dom.js';
import { createSimulator } from './ui/simulator.js';
import { mountCalendar } from './calendar/view.js';
import { STATUS_ICON, UNKNOWN, UNMET, MET } from './eligibility.js';
import { applyReview, VERDICT_LABEL } from './review.js';
import { amountLabel, buildProfile, judgeAll, periodStatus, skipReason, sourceLink } from './ui/model.js';

const $ = (id) => document.getElementById(id);
const VIEWS = ['home', 'policies', 'sim', 'calendar', 'tools'];
const CATEGORY_LABEL = { job: '일자리', housing: '주거', transport: '교통', other: '기타·생활' };
const OVERALL = {
  eligible: { label: '확인된 조건은 모두 충족', cls: 'ok' },
  check: { label: '추가 확인 필요', cls: 'ask' },
  ineligible: { label: '지금 입력 조건과 맞지 않음', cls: 'no' },
};
const REGION_LONG = {
  서울: '서울특별시', 부산: '부산광역시', 대구: '대구광역시', 인천: '인천광역시', 광주: '광주광역시', 대전: '대전광역시',
  울산: '울산광역시', 세종: '세종특별자치시', 경기: '경기도', 강원: '강원특별자치도', 충북: '충청북도', 충남: '충청남도',
  전북: '전북특별자치도', 전남: '전라남도', 경북: '경상북도', 경남: '경상남도', 제주: '제주특별자치도',
};
const EMPLOYMENT_LABEL = { student: '대학생', jobseeker: '취준생', employed: '재직자' };

let benefits = [];
let dataMeta = {};
let simulator = null;
let calendarMounted = false;
const ui = { category: 'all' };

// ---------- 데이터 ----------
async function loadBenefits() {
  const res = await fetch('/youth/data/benefits.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('청년 정책 데이터를 불러오지 못했어요.');
  const json = await res.json();
  if (!Array.isArray(json.benefits)) throw new Error('청년 정책 데이터 형식이 올바르지 않아요.');
  dataMeta = json;
  // 공식 자료 대조 결과를 덧씌운다. 파일을 못 읽으면 모든 정책을 "미확인·계산 제외"로 처리한다(안전한 쪽).
  let review = null;
  try {
    const r = await fetch('/youth/data/policy-review.json', { cache: 'no-cache' });
    if (r.ok) review = await r.json();
  } catch { /* 아래에서 미확인 처리 */ }
  dataMeta.reviewedAt = review?.checkedAt ?? null;
  return applyReview(json.benefits.filter((b) => !String(b.id).startsWith('sample-')), review); // 가상 데이터는 운영 화면에 섞지 않는다
}

// ---------- 내 조건(정책 탐색·시뮬레이터가 공유) ----------
// 시뮬레이터 2단계 폼의 값을 그대로 쓴다. 저장하지 않고 이 화면에서만 쓴다.
const simForm = () => $('sim-form');
const fieldValue = (name) => simForm().elements[name]?.value ?? '';
const currentProfile = () => buildProfile({
  age: fieldValue('age'), region: fieldValue('region'), status: fieldValue('status'),
  income: fieldValue('income'), household: fieldValue('household'),
});
function setField(name, value) {
  const f = simForm().elements[name];
  if (f && f.value !== value) f.value = value;
}

function renderProfileBar() {
  const box = $('ypProfile');
  const mk = (name, label, node) => el('label', { class: 'yp-pf-field' }, el('span', {}, label), node);
  const age = el('input', { type: 'number', inputmode: 'numeric', min: '0', max: '100', placeholder: '예: 27', value: fieldValue('age') });
  age.addEventListener('input', () => { setField('age', age.value); refreshPolicies(); });
  const region = el('select', {}, el('option', { value: '' }, '선택 안 함'),
    ...Object.keys(REGION_LONG).map((r) => el('option', { value: r, selected: fieldValue('region') === r }, r)));
  region.addEventListener('change', () => { setField('region', region.value); refreshPolicies(); });
  const status = el('select', {}, el('option', { value: '' }, '선택 안 함'),
    el('option', { value: 'student', selected: fieldValue('status') === 'student' }, '대학생'),
    el('option', { value: 'jobseeker', selected: fieldValue('status') === 'jobseeker' }, '취업 준비생'),
    el('option', { value: 'employed', selected: fieldValue('status') === 'employed' }, '재직자'));
  status.addEventListener('change', () => { setField('status', status.value); refreshPolicies(); });
  box.replaceChildren(mk('age', '만 나이', age), mk('region', '거주 지역', region), mk('status', '신분', status));
}

// ---------- 정책 카드 ----------
const STATUS_TEXT = { [MET]: '충족', [UNMET]: '미충족', [UNKNOWN]: '확인 필요' };

function periodLine(period) {
  if (period?.closed) return { text: '모집 마감', closed: true };
  const p = periodStatus(period);
  if (period?.always) return { text: '상시 모집', closed: false };
  if (period?.end) return { text: `${period.start ?? ''} ~ ${period.end}`.trim() + (p.closed ? ' · 마감' : ''), closed: p.closed };
  return { text: '모집 기간 확인 필요', closed: false };
}

function conditionGroup(title, cls, items) {
  if (!items.length) return null;
  return el('div', { class: `yp-cond ${cls}` },
    el('p', { class: 'yp-cond-title' }, `${title} ${items.length}`),
    el('ul', {}, items.map((c) => el('li', {},
      el('span', { class: 'yp-cond-icon', role: 'img', 'aria-label': STATUS_TEXT[c.status] }, STATUS_ICON[c.status]),
      el('span', {}, c.label, c.reason ? el('small', {}, ` · ${c.reason}`) : null)))));
}

function policyCard({ benefit, judge }, { expanded = false } = {}) {
  const overall = OVERALL[judge.overall];
  const period = periodLine(benefit.period);
  const link = sourceLink(benefit);
  const skip = judge.overall === 'ineligible' ? null : skipReason({ benefit, judge });
  const met = judge.results.filter((r) => r.status === MET);
  const unknown = judge.results.filter((r) => r.status === UNKNOWN);
  const unmet = judge.results.filter((r) => r.status === UNMET);

  const card = el('article', { class: `yp-card ${overall.cls}`, 'data-id': benefit.id },
    el('div', { class: 'yp-badges' },
      el('span', { class: `yp-badge ${overall.cls}` }, overall.label),
      el('span', { class: 'yp-badge plain' }, CATEGORY_LABEL[benefit.category] ?? '기타'),
      el('span', { class: `yp-badge ${period.closed ? 'closed' : 'plain'}` }, period.text),
      benefit.review ? el('span', { class: `yp-badge verify ${benefit.review.verdict}` }, VERDICT_LABEL[benefit.review.verdict]) : null),
    el('h3', { class: 'yp-card-title' }, benefit.title),
    el('p', { class: 'yp-card-meta' }, `${benefit.agency} · ${amountLabel(benefit)}`),
    benefit.summary ? el('p', { class: 'yp-card-summary' }, expanded ? benefit.summary : truncate(benefit.summary, 110)) : null,
    judge.nearMiss ? el('p', { class: 'yp-near' }, `"${judge.nearMiss.label}" 조건만 맞으면 입력한 조건 기준으로는 해당돼요`) : null,
    conditionGroup('확인된 조건(입력과 일치)', 'met', met),
    conditionGroup('추가 확인 항목', 'unknown', unknown),
    conditionGroup('입력과 맞지 않는 조건', 'unmet', unmet),
    skip ? el('p', { class: 'yp-skip' }, `목표 시뮬레이션 계산에서는 제외 · ${skip}`) : null,
    benefit.amountNote ? el('p', { class: 'yp-skip' }, benefit.amountNote) : null,
    verifyBox(benefit, expanded),
    expanded && benefit.documents?.length ? el('div', { class: 'yp-docs' }, el('p', { class: 'yp-cond-title' }, '제출 서류'),
      el('ul', {}, benefit.documents.map((d) => el('li', {}, d)))) : null,
    expanded ? evidenceList(judge.results) : null,
    el('div', { class: 'yp-actions' },
      link
        ? el('a', { class: 'yp-link primary', href: link, target: '_blank', rel: 'noopener noreferrer' }, '공식 공고 확인·신청 ↗')
        : el('a', { class: 'yp-link', href: 'https://www.youthcenter.go.kr', target: '_blank', rel: 'noopener noreferrer' }, '온통청년에서 정책명으로 검색 ↗'),
      benefit.review?.officialUrl && benefit.review.officialUrl !== link
        ? el('a', { class: 'yp-link', href: benefit.review.officialUrl, target: '_blank', rel: 'noopener noreferrer' }, '공식 안내 페이지 ↗') : null,
      expanded ? null : el('a', { class: 'yp-link', href: `#policy/${encodeURIComponent(benefit.id)}` }, '조건 근거 자세히')));
  return card;
}

// 공식 자료와 대조한 결과(확인된 것·달라서 고친 것·확인하지 못한 것)
function verifyBox(benefit, expanded) {
  const rv = benefit.review; if (!rv || !rv.notes?.length) return null;
  const notes = expanded ? rv.notes : rv.notes.slice(0, 1);
  return el('div', { class: `yp-verify ${rv.verdict}` },
    el('p', { class: 'yp-cond-title' }, `공식 자료 대조 결과${rv.checkedAt ? ` (${rv.checkedAt})` : ''}`),
    el('ul', {}, notes.map((n) => el('li', {}, n))));
}

function evidenceList(results) {
  const rows = results.filter((r) => r.evidence);
  if (!rows.length) return null;
  return el('details', { class: 'yp-evidence', open: true },
    el('summary', {}, '공고 원문 근거 문장'),
    rows.map((r) => el('blockquote', {}, el('strong', {}, r.label), el('br'), r.evidenceVerified === false ? `원문에서 확인되지 않은 문장: ${r.evidence}` : r.evidence)));
}

const truncate = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

function renderOfficialPolicies() {
  const profile = currentProfile();
  const judged = judgeAll(benefits, profile)
    .filter((j) => ui.category === 'all' || j.benefit.category === ui.category);
  const open = judged.filter((j) => j.judge.overall !== 'ineligible');
  const closed = judged.filter((j) => j.judge.overall === 'ineligible');
  const answered = ['age', 'region', 'status'].filter((n) => fieldValue(n)).length;

  $('ypCats').replaceChildren(...['all', 'job', 'housing', 'other', 'transport'].map((key) => {
    const count = key === 'all' ? benefits.length : benefits.filter((b) => b.category === key).length;
    if (!count) return null;
    const b = el('button', { type: 'button', class: 'yp-chip', 'aria-pressed': String(ui.category === key) }, `${key === 'all' ? '전체' : CATEGORY_LABEL[key]} ${count}`);
    b.addEventListener('click', () => { ui.category = key; renderOfficialPolicies(); });
    return b;
  }).filter(Boolean));

  $('ypPolicySummary').textContent = answered === 0
    ? `조건을 입력하면 해당 여부를 표시해요. 입력 전에는 모든 조건이 "추가 확인"으로 보여요. (${judged.length}건)`
    : `${judged.length}건 중 ${open.length}건은 입력한 조건과 충돌하지 않아요. 최종 대상 여부는 공고 원문을 확인해야 해요.`;

  $('ypPolicyList').replaceChildren(
    ...open.map((j) => policyCard(j)),
    open.length === 0 ? el('p', { class: 'yp-empty' }, '이 분류에서 입력한 조건과 충돌하지 않는 정책이 없어요.') : null,
    closed.length ? el('details', { class: 'yp-more' }, el('summary', {}, `지금 입력 조건과 맞지 않는 정책 ${closed.length}건`), ...closed.map((j) => policyCard(j))) : null);
}

// ---------- 정부24 청년 지원금: 기존 API + 판정 엔진을 읽기 전용으로 재사용 ----------
const gov = { state: 'idle', items: [], error: false };

function normalizeProgram(it) {
  if (!it.targetAge) it.targetAge = { min: 0, max: 99 };
  if (!it.targetRegions) it.targetRegions = [];
  if (!it.targetEmployment) it.targetEmployment = [];
  if (!it.checklist) it.checklist = [];
  return it;
}

async function loadGovYouth() {
  if (gov.state === 'loading' || gov.state === 'ready') return;
  const SM = window.SubsidyMatch;
  gov.state = 'loading'; gov.error = false; renderGov();
  try {
    if (!SM) throw new Error('engine');
    const res = await fetch('/data/subsidy-eligibility-reviewed.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('reviewed');
    const reviewed = await res.json();
    const v = SM.setReviewed(reviewed);
    if (!v.map) throw new Error('reviewed-invalid');
    // 공식 공고를 사람이 대조한 핵심 사업 중 제목에 "청년"이 들어간 것만 — 정해진 문서 ID만 보내고 사용자 입력은 보내지 않는다.
    const ids = (reviewed.programs || []).filter((p) => /청년/.test(p.title || '')).map((p) => p.programId).slice(0, 50);
    if (!ids.length) { gov.items = []; gov.state = 'ready'; renderGov(); return; }
    const api = await fetch(`/api/support-programs?ids=${encodeURIComponent(ids.join(','))}`);
    if (!api.ok) throw new Error('api');
    const json = await api.json();
    gov.items = (json.items || []).filter((x) => x && x.id).map(normalizeProgram);
    gov.state = 'ready';
  } catch {
    gov.state = 'failed'; gov.error = true;
  }
  renderGov();
}

function govUser() {
  const p = currentProfile();
  return {
    age: p.age, region: p.region ? REGION_LONG[p.region] ?? '' : '', employment: EMPLOYMENT_LABEL[fieldValue('status')] ?? '',
    income: '', household: '', housing: '', student: '', applyStatus: '', special: null, childAges: [],
  };
}

function ymd(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function govCard(r) {
  const SM = window.SubsidyMatch;
  const p = r.program;
  const chips = SM.pickReasons(r, 4);
  const state = r.applyState && r.applyState !== 'unknown' ? SM.APPLY_STATE_LABEL[r.applyState] : null;
  const gradeCls = r.grade === 'high' ? 'ok' : r.grade === 'check' ? 'ask' : 'no';
  const official = r.reviewed?.sourceUrl && /^https?:\/\//i.test(r.reviewed.sourceUrl) ? r.reviewed.sourceUrl : null;
  const apply = /^https?:\/\//i.test(p.applyUrl ?? '') ? p.applyUrl : null;
  return el('article', { class: `yp-card ${gradeCls}` },
    el('div', { class: 'yp-badges' },
      el('span', { class: `yp-badge ${gradeCls}` }, SM.GRADE_LABEL[r.grade]),
      state ? el('span', { class: 'yp-badge plain' }, state) : null,
      p.deadlineText ? el('span', { class: 'yp-badge plain' }, `신청기한 ${truncate(String(p.deadlineText), 24)}`) : null),
    el('h3', { class: 'yp-card-title' }, p.title),
    p.summary ? el('p', { class: 'yp-card-summary' }, truncate(String(p.summary), 120)) : null,
    r.reviewed ? el('p', { class: 'yp-trust' }, `공식 공고 기반 정리 · 기준일 ${String(r.reviewed.sourceModifiedAt || '').replace(/-/g, '.')}`) : null,
    chips.length ? el('ul', { class: 'yp-reasons' }, chips.map((c) => el('li', { class: `is-${c.kind}` }, c.text))) : null,
    el('div', { class: 'yp-actions' },
      official || apply
        ? el('a', { class: 'yp-link primary', href: official || apply, target: '_blank', rel: 'noopener noreferrer' }, '공식 공고 확인·신청 ↗')
        : null,
      el('a', { class: 'yp-link', href: '/#subsidy' }, '정부지원금 메뉴에서 보기')));
}

function renderGov() {
  const box = $('ypGovList'); if (!box) return;
  const note = $('ypGovNote');
  if (gov.state === 'idle' || gov.state === 'loading') {
    box.replaceChildren(el('p', { class: 'yp-empty' }, '정부24 청년 지원금을 불러오는 중이에요…'));
    return;
  }
  if (gov.state === 'failed') {
    const retry = el('button', { type: 'button', class: 'yp-link primary' }, '다시 시도');
    retry.addEventListener('click', () => { gov.state = 'idle'; loadGovYouth(); });
    box.replaceChildren(el('p', { class: 'yp-empty' }, '정부24 청년 지원금을 불러오지 못했어요. 정부지원금 메뉴에서 직접 확인할 수도 있어요.'), el('div', { class: 'yp-actions' }, retry, el('a', { class: 'yp-link', href: '/#subsidy' }, '정부지원금 메뉴로')));
    return;
  }
  const SM = window.SubsidyMatch; const today = ymd(); const user = govUser();
  const results = gov.items.map((p) => SM.classify(p, user, today))
    .sort((a, b) => SM.GRADE_RANK[a.grade] - SM.GRADE_RANK[b.grade]);
  const shown = results.filter((r) => r.grade !== SM.GRADE.MISMATCH);
  const hidden = results.filter((r) => r.grade === SM.GRADE.MISMATCH);
  note.textContent = `공식 공고를 사람이 대조한 정부24 사업 중 "청년" 사업 ${results.length}건이에요. 소득·가구 조건은 입력받지 않아 대부분 "추가 확인 필요"로 표시돼요.`;
  box.replaceChildren(
    ...shown.map(govCard),
    shown.length === 0 ? el('p', { class: 'yp-empty' }, '입력한 조건과 충돌하지 않는 정부24 청년 사업이 없어요.') : null,
    hidden.length ? el('details', { class: 'yp-more' }, el('summary', {}, `조건이 맞지 않는 사업 ${hidden.length}건`), ...hidden.map(govCard)) : null);
}

function refreshPolicies() {
  if (!benefits.length) return;
  renderOfficialPolicies();
  if (gov.state === 'ready') renderGov();
}

// ---------- 정책 상세 ----------
function renderDetail(id) {
  const box = $('ypDetail');
  const benefit = benefits.find((b) => b.id === id);
  if (!benefit) {
    box.replaceChildren(el('p', { class: 'yp-empty' }, '해당 정책을 찾을 수 없어요. 목록에서 다시 선택해 주세요.'),
      el('a', { class: 'yp-link primary', href: '#policies' }, '정책 목록으로'));
    return;
  }
  const judged = judgeAll([benefit], currentProfile())[0];
  box.replaceChildren(
    el('a', { class: 'yp-back', href: '#policies' }, '← 정책 목록'),
    policyCard(judged, { expanded: true }),
    el('p', { class: 'yp-note' }, '이 정리는 공고 원문을 AI로 조건별로 나눈 것이며, 각 조건은 공고 원문 문장과 대조해 근거가 확인된 것만 판정에 써요. 개인별 선정 가능성은 알 수 없고, 신청 전 반드시 공식 공고를 확인하세요.'));
  document.title = `${benefit.title} | 청년파일럿 | 자산 파일럿`;
}

// ---------- 라우터 ----------
function parseRoute() {
  const h = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (!h || h === 'home') return { view: 'home' };
  if (h === 'policies') return { view: 'policies' };
  if (h.startsWith('policy/')) return { view: 'policies', detail: h.slice(7) };
  if (/^step-[1-4]$/.test(h)) return { view: 'sim', step: Number(h.slice(5)) };
  if (h === 'sim') return { view: 'sim', step: 1 };
  if (h === 'calendar') return { view: 'calendar' };
  if (h === 'tools') return { view: 'tools' };
  return { view: 'home' };
}
const TITLES = { home: '청년파일럿 — 첫 월급부터 내 집 마련까지', policies: '청년 정책 탐색', sim: '목표 자산 시뮬레이션', calendar: '청년 혜택 캘린더', tools: '자산관리 도구' };

function render() {
  const route = parseRoute();
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== route.view;
  for (const t of document.querySelectorAll('[data-tab]')) {
    if (t.dataset.tab === route.view) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  }
  document.title = `${TITLES[route.view]} | 자산 파일럿`;
  document.body.dataset.view = route.view;
  if (route.view === 'policies') {
    $('ypDetail').hidden = !route.detail; $('ypPolicyMain').hidden = !!route.detail;
    if (route.detail) renderDetail(route.detail);
    else { renderProfileBar(); renderOfficialPolicies(); loadGovYouth(); }
  }
  if (route.view === 'sim' && simulator) {
    const shown = simulator.show(route.step);
    if (shown !== route.step) history.replaceState(null, '', `#step-${shown}`);
  }
  if (route.view === 'calendar' && !calendarMounted) { mountCalendar($('ypCalendar'), { benefits }); calendarMounted = true; }
  window.scrollTo(0, 0);
}

async function start() {
  try {
    benefits = await loadBenefits();
    const checked = benefits.filter((b) => b.review && b.review.verdict !== 'unverified').length;
    $('ypDataNote').textContent = `수집 범위: ${dataMeta.scope}. 온통청년 공고 ${String(dataMeta.updatedAt || '').slice(0, 10)} 정리본 ${benefits.length}건 중 ${checked}건은 공식 페이지와 일부 이상 대조했고(${dataMeta.reviewedAt ?? '-'}), 나머지는 공식 페이지를 확인하지 못했어요. 금액·기간은 반드시 공식 공고에서 확인하세요.`;
    simulator = createSimulator({ benefits, goTo: (n) => { location.hash = `step-${n}`; } });
    window.addEventListener('hashchange', render);
    render();
  } catch (error) {
    const msg = el('p', { class: 'yp-empty' }, `${error.message} 잠시 후 다시 시도해 주세요.`);
    for (const v of ['policies', 'sim', 'calendar']) $(`view-${v}`).replaceChildren(msg.cloneNode(true));
    window.addEventListener('hashchange', () => { for (const v of VIEWS) $(`view-${v}`).hidden = v !== parseRoute().view; });
  }
}

start();
