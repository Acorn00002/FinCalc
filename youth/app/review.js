// 공식 자료 대조 결과(data/policy-review.json)를 정책 데이터에 덧씌운다. 순수 함수라 node --test 로 확인할 수 있다.
// 원칙: 확인하지 못한 것은 "확정"으로 두지 않는다 — 사람이 공고 전체를 대조하지 않은 정책에는 "나머지 조건 확인 필요"를
// 항상 붙여 '받을 수 있어요(✅)'로 단정하지 않고, 계산에 넣을 수 없는 지원(현물·마감·기관 대상·실비)은 계산에서 뺀다.

export const VERDICT_LABEL = {
  confirmed: '공식 페이지 대조됨',
  partial: '일부만 대조됨',
  mismatch: '공고와 달라 수정함',
  unverified: '공식 페이지 미확인',
};

const REMAINING_CONDITION = {
  field: 'other', op: 'text', min: null, max: null, values: null,
  label: '공고 원문의 나머지 조건 확인 필요',
  evidence: 'AI가 공고를 조건별로 나눈 자료이고 사람이 원문 전체를 대조하지 않았어요',
  evidenceVerified: true,
};

/** @returns 보정이 반영된 새 배열(원본 객체는 바꾸지 않는다) */
export function applyReview(benefits, reviewFile) {
  const reviews = reviewFile?.reviews ?? {};
  return benefits.map((original) => {
    const b = structuredClone(original);
    const r = reviews[b.id];
    let conditions = b.conditions ?? [];

    if (r) {
      if (r.applyUrl !== undefined) b.applyUrl = r.applyUrl;
      if (r.period) b.period = { ...b.period, ...r.period };
      if (r.summary) b.summary = r.summary;
      if (r.amountPatch) b.amount = { ...b.amount, ...r.amountPatch };
      if (r.conditionsReplace) conditions = [...conditions.filter((c) => c.field === 'region'), ...r.conditionsReplace];
      conditions = [...conditions, ...(r.extraConditions ?? []).map((label) => ({ ...REMAINING_CONDITION, label, evidence: '공식 자료 대조 중 확인된 내용' }))];
      if (r.sim?.mode === 'exclude') { b.includeInSimulation = false; b.excludeReason = r.sim.reason; }
      if (r.sim?.mode === 'optional') b.amountNote = r.sim.note ?? null;
      b.special = !!r.special; // 특정 대상자(자립준비청년·농어업인·가족돌봄 등)만 받는 지원
      b.review = {
        verdict: r.verdict, checkedAt: r.checkedAt, notes: r.notes ?? [], officialUrl: r.officialUrl ?? null,
      };
    } else {
      // 대조 기록이 없는 정책은 계산에서 빼고 "미확인"으로 표시한다.
      b.includeInSimulation = false; b.excludeReason = 'unverified';
      b.review = { verdict: 'unverified', checkedAt: null, notes: ['공식 자료 대조 기록이 없어요.'], officialUrl: null };
    }
    b.conditions = [...conditions, REMAINING_CONDITION];
    return b;
  });
}
