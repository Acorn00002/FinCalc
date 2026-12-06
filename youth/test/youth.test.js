// 청년파일럿 데이터·시뮬레이션 안전성 테스트. 실행: node --test youth/test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyReview } from '../app/review.js';
import { judgeAll, buildProfile, plan, selectedIds, skipReason, periodStatus, sourceLink } from '../app/ui/model.js';
import { simulate, ASSUMPTIONS } from '../app/simulate.js';
import { classify } from '../app/calendar/core.js';

const raw = JSON.parse(fs.readFileSync(new URL('../data/benefits.json', import.meta.url), 'utf8'));
const review = JSON.parse(fs.readFileSync(new URL('../data/policy-review.json', import.meta.url), 'utf8'));
const benefits = applyReview(raw.benefits, review);
const persona = buildProfile({ age: '21', region: '서울', status: 'student', income: 'b1', household: 'yes' });
const byTitle = (kw) => benefits.find((b) => b.title.includes(kw));

test('가상(sample) 데이터가 없고 정책 30건 모두 공식 대조 기록이 있다', () => {
  assert.equal(benefits.length, 30);
  assert.ok(!benefits.some((b) => String(b.id).startsWith('sample-')));
  assert.ok(benefits.every((b) => b.review && b.review.checkedAt === '2026-12-06'));
  assert.equal(Object.keys(review.reviews).length, 30);
});

test('대조 기록이 없는 정책은 안전하게 "미확인·계산 제외"가 된다', () => {
  const out = applyReview(raw.benefits.slice(0, 2), { reviews: {} });
  for (const b of out) { assert.equal(b.review.verdict, 'unverified'); assert.equal(b.includeInSimulation, false); }
  const none = applyReview(raw.benefits.slice(0, 1), null);
  assert.equal(none[0].includeInSimulation, false);
});

test('어떤 입력에서도 "모든 조건 충족(eligible)"으로 단정하지 않는다 — 공고 전체를 사람이 대조하기 전까지 확인 필요', () => {
  for (const profile of [persona, buildProfile({ age: '27', region: '서울', status: 'jobseeker', income: 'b2', household: 'yes' }), buildProfile({ age: '23', region: '', status: '', income: '', household: '' })]) {
    const judged = judgeAll(benefits, profile);
    assert.equal(judged.filter((j) => j.judge.overall === 'eligible').length, 0);
    assert.ok(judged.every((j) => j.judge.results.some((r) => r.label.includes('나머지 조건 확인 필요'))));
  }
});

test('기본 선택(켜진 혜택)이 없고, 확정 수령액처럼 합산되지 않는다', () => {
  const judged = judgeAll(benefits, persona);
  assert.equal(selectedIds(judged).size, 0);
  const r = plan({ goal: 10_000_000, monthlySaving: 200_000, judged, on: selectedIds(judged) });
  assert.equal(r.withBenefits.months, r.base.months);
  assert.equal(r.savedMonths, 0);
});

test('마감·현물·기관 대상·실비·미확인 지원은 계산에서 빠지고 이유가 표시된다', () => {
  const judged = judgeAll(benefits, persona);
  const reason = (kw) => skipReason(judged.find((j) => j.benefit.title.includes(kw)));
  assert.match(reason('한지붕'), /현물|공사/);          // 100만원은 어르신 환경개선공사
  assert.match(reason('문화패스'), /현물|이용권/);      // 문화이용권
  assert.match(reason('어학 및 자격증'), /마감/);        // 성북구: 예산 소진 마감
  assert.match(reason('청년인문교실'), /금액|마감/);
  assert.match(reason('자살시도자'), /실비/);
  assert.match(reason('K-Art'), /확인하지 못/);
  assert.match(reason('벤처동아리'), /지역/);
  assert.match(reason('서울형 강소기업'), /기업|기관/);
  const counted = judged.filter((j) => skipReason(j) === null).map((j) => j.benefit.title);
  for (const forbidden of ['한지붕', '문화패스', '어학 및 자격증', '벤처동아리', 'K-Art', '자살시도자', '강소기업', '인턴십']) {
    assert.ok(!counted.some((t) => t.includes(forbidden)), `${forbidden} 이(가) 계산에 들어감`);
  }
});

test('청년어업인: 1년차 110만→100만→90만 합계 3,600만원을 평균 월 100만원×36개월로 계산한다', () => {
  const b = byTitle('어업인');
  assert.equal(b.amount.monthly * b.amount.durationMonths, 36_000_000);
  assert.match(b.amountNote, /평균/);
});

test('계산에 들어가는 혜택은 금액 확인/주의 문구를 가진다(월 지급 최대·미확인 금액은 note)', () => {
  const judged = judgeAll(benefits, persona);
  const counted = judged.filter((j) => skipReason(j) === null).map((j) => j.benefit);
  assert.ok(counted.length > 0 && counted.length <= 10, `계산 대상 ${counted.length}건`);
  for (const b of counted) assert.ok(b.amountNote, `${b.title}: 금액 주의 문구 없음`);
});

test('다 켜도 (가정) 모든 혜택이 지금부터 첫 달에 시작 — 중복수혜·신청시점은 가정 목록에 명시', () => {
  assert.ok(ASSUMPTIONS.some((a) => a.includes('중복수혜')));
  assert.ok(ASSUMPTIONS.some((a) => a.includes('첫 달') && a.includes('신청')));
  assert.ok(ASSUMPTIONS.some((a) => a.includes('최대')));
  assert.ok(ASSUMPTIONS.some((a) => a.includes('선정')));
  const one = simulate({ goal: 1_000_000, monthlySaving: 100_000, benefits: [{ id: 'x', benefitType: 'cash', amount: { monthly: 100_000, lumpSum: 300_000, durationMonths: 2, matchRate: null, matchCapMonthly: null, depositCapMonthly: null } }] });
  // 1개월차: 저축 10만 + 월 10만 + 일시금 30만 = 50만, 2개월차 +20만 = 70만, 3개월차(기간 종료) +10만 = 80만 ...
  assert.deepEqual(one.timeline.slice(0, 3), [500_000, 700_000, 800_000]);
});

test('마감 표시 기간(closed)은 목록·캘린더·계산에서 모두 마감으로 처리된다', () => {
  const b = byTitle('어학 및 자격증');
  assert.equal(periodStatus(b.period).closed, true);
  assert.equal(classify(b, '2026-12-06').kind, 'closed');
});

test('공식 링크는 http(s)만 쓰고, 링크가 없거나 깨진 정책은 null이다', () => {
  for (const b of benefits) {
    const link = sourceLink(b);
    assert.ok(link === null || /^https?:\/\//.test(link), b.title);
  }
  assert.equal(sourceLink(byTitle('청년농업인')), null);          // 세종시 로그인 페이지 링크는 제거
  assert.match(sourceLink(byTitle('전월세 대출보증')), /^https:\/\/www\.hf\.go\.kr/);
  assert.ok(!benefits.some((b) => /sso\.sejong|data\/raw/.test(String(b.applyUrl ?? ''))));
});

test('정책모기지의 잘못된 연령(19~120세)·낡은 금리 문구가 제거됐다', () => {
  const b = byTitle('정책모기지');
  assert.ok(!b.conditions.some((c) => c.field === 'age'));
  assert.ok(!/5\.05|5\.10/.test(b.summary));
});

test('검증표 판정은 네 가지 중 하나이고 확인 못 한 항목은 notes에 이유가 있다', () => {
  for (const [id, r] of Object.entries(review.reviews)) {
    assert.ok(['confirmed', 'partial', 'mismatch', 'unverified'].includes(r.verdict), id);
    assert.ok(r.notes.length > 0, id);
  }
});

test('특정 대상자 한정 혜택(자립준비청년·농어업인 등)은 special 로 표시돼 따로 묶인다', () => {
  for (const kw of ['어업인', '청년농업인', '자립준비청년 자립수당', '시설 퇴소청소년', '가족돌봄']) assert.equal(byTitle(kw).special, true, kw);
  assert.equal(byTitle('청년 월세').special, false);
});
