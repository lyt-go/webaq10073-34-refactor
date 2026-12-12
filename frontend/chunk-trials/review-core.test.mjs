// 复核规则自检：用内存存储跑 review-core 的关键场景，确认发布隔离、复用与去向判定。
// 运行：node chunk-trials/review-core.test.mjs
import assert from 'node:assert/strict';
import { createReview, STATUS } from './review-core.js';
import { createMaterialStore } from './materials.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    clear: () => map.clear(),
  };
}

const ROWS = {
  A: {
    first: [
      { name: '入口界面', bytes: 21334 },
      { name: '概览查询', bytes: 4135 },
      { name: '记录筛选', bytes: 6599 },
      { name: '试测回执', bytes: 3154 },
    ],
    second: [
      { name: '依赖路径', bytes: 8174 },
      { name: '产物差异', bytes: 4413 },
      { name: '交班注解', bytes: 1651 },
      { name: '摘要比对', bytes: 3342 },
    ],
  },
  B: {
    first: [
      { name: '入口界面', bytes: 21334 },
      { name: '概览查询', bytes: 4135 },
      { name: '记录筛选', bytes: 6599 },
      { name: '试测回执', bytes: 3154 },
    ],
    second: [
      { name: '依赖路径', bytes: 8174 },
      { name: '产物差异', bytes: 4413 },
      { name: '交班注解', bytes: 1651 },
      { name: '摘要比对', bytes: 3398 },
    ],
  },
};

function harness() {
  const storage = memoryStorage();
  const calls = [];
  let sequence = 0;
  const store = createMaterialStore();
  const materials = {
    ...store,
    ensure: async (release, segment) => {
      calls.push(`${release}:${segment}`);
      return store.ensure(release, segment);
    },
  };
  const review = createReview({
    storage,
    materials,
    now: () => `t${String(sequence++).padStart(3, '0')}`,
    newId: () => `id-${String(sequence++).padStart(3, '0')}`,
  });
  // 预置为「本页面已取回过」，命中缓存时不会再调用加载器。
  for (const release of ['A', 'B']) {
    store.save(release, 'first', ROWS[release].first, `/${release}/register-first.json`);
    store.save(release, 'second', ROWS[release].second, `/${release}/register-second.json`);
  }
  return { storage, calls, store, review };
}

// 1. A 的完整报告为八条。
{
  const { review, calls } = harness();
  const claim = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchAll(claim.id);
  const table = review.buildTable(claim.id);
  assert.equal(table.rows.length, 8);
  assert.equal(table.complete, true);
  assert.deepEqual(calls, []);
}

// 2. 同一页面从完整报告转到完整摘要，不再重传 A 的分段。
{
  const { review, calls } = harness();
  const first = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchAll(first.id);
  review.buildTable(first.id);
  const second = review.startClaim({ release: 'A', operator: '甲' });
  const result = await review.fetchAll(second.id);
  assert.deepEqual(result.outcomes.map(item => item.outcome), ['cached', 'cached']);
  assert.deepEqual(calls, []);
}

// 3. 两版段名相同，一条字节不同：摘要必须不同且各用各的资料。
{
  const { review } = harness();
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchAll(a.id);
  const b = review.startClaim({ release: 'B', operator: '乙' });
  await review.fetchAll(b.id);
  const digestA = await review.claimDigest(a.id);
  const digestB = await review.claimDigest(b.id);
  assert.notEqual(digestA.hash, digestB.hash);
  assert.equal(digestA.rows.at(-1).bytes, 3342);
  assert.equal(digestB.rows.at(-1).bytes, 3398);
}

// 4. A 第二段未返回、B 正常：B 拿到第二段也只能推进 B。
{
  const { review } = harness();
  review.setAvailability('A', 'second', true);
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchIntoClaim(a.id, 'first');
  const gap = await review.fetchAll(a.id);
  assert.deepEqual(gap.missing, ['第二段']);
  const b = review.startClaim({ release: 'B', operator: '乙' });
  await review.fetchAll(b.id);
  assert.equal((await review.claimDigest(b.id)).rows.length, 8);
  assert.equal(Object.keys(review.findClaim(a.id).segments).length, 1);
  assert.equal(review.guidance(a.id).action, '沿原领取继续');
}

// 5. A 转待补，接手补证在另一次补证里拿到 A 版材料后再办。
{
  const { review, store } = harness();
  review.setAvailability('A', 'second', true);
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchIntoClaim(a.id, 'first');
  review.convertToHeld(a.id);
  assert.equal(review.guidance(a.id).action, '接补证');
  const { claim: supplement } = review.takeOver(a.id, '丙');
  assert.equal(supplement.segments.first.release, 'A');
  review.setAvailability('A', 'second', false);
  store.save('A', 'second', ROWS.A.second, '/A/register-second.json');
  await review.fetchAll(supplement.id);
  const { receipt } = await review.signDigest(supplement.id);
  assert.equal(receipt.rows.length, 8);
  assert.equal(receipt.rows.at(-1).bytes, 3342);
  assert.equal(review.guidance(supplement.id).action, '已完成');
}

// 6. 凭据已用于 A 首段时，不能拿来办理 B。
{
  const { review } = harness();
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchIntoClaim(a.id, 'first');
  assert.throws(
    () => review.startClaim({ release: 'B', operator: '乙', credentialId: a.credentialId }),
    /不能拿来办理发布 B/,
  );
}

// 7. 异常数据里凭据被挪到 B 时，取段和签发都要拦住。
{
  const { review, storage } = harness();
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchIntoClaim(a.id, 'first');
  const forged = review.startClaim({ release: 'B', operator: '乙' });
  const claims = JSON.parse(storage.getItem('bundle-audit-desk:chunk-trial-claims'));
  for (const claim of claims) if (claim.id === forged.id) claim.credentialId = a.credentialId;
  storage.setItem('bundle-audit-desk:chunk-trial-claims', JSON.stringify(claims));
  await assert.rejects(() => review.fetchIntoClaim(forged.id, 'first'), /借用凭据已用于发布 A/);
  await assert.rejects(() => review.signDigest(forged.id), /还缺/);
}

// 8. 领取 A 的旧回执不触发任何取段或登记脚本。
{
  const { review, calls } = harness();
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchAll(a.id);
  const { receipt } = await review.signDigest(a.id);
  calls.length = 0;
  const before = review.registrations().length;
  const claimed = review.claimReceipt(receipt.id);
  assert.equal(claimed.fetched, false);
  assert.equal(claimed.claim.id, a.id);
  assert.deepEqual(calls, []);
  assert.equal(review.registrations().length, before);
}

// 9. A、B 的回执分别核对，互不影响。
{
  const { review } = harness();
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchAll(a.id);
  const { receipt: receiptA } = await review.signDigest(a.id);
  const b = review.startClaim({ release: 'B', operator: '乙' });
  await review.fetchAll(b.id);
  const { receipt: receiptB } = await review.signDigest(b.id);
  const verifyA = await review.verifyReceipt(receiptA.id);
  const verifyB = await review.verifyReceipt(receiptB.id);
  assert.equal(verifyA.match, true);
  assert.equal(verifyB.match, true);
  assert.notEqual(verifyA.hash, verifyB.hash);
}

// 10. 报告八条与摘要互证，回执内自洽。
{
  const { review } = harness();
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchAll(a.id);
  review.buildTable(a.id);
  await review.signDigest(a.id);
  const view = await review.verifyClaim(a.id);
  assert.equal(view.rowsCount, 8);
  assert.equal(view.reportMatch, true);
  assert.equal(view.match, true);
  const audit = await review.corroborate(a.id);
  assert.equal(audit.digestOk, true);
  assert.equal(audit.reportOk, true);
  assert.equal(audit.releaseOk, true);
}

// 11. 资料未齐不能签发，也不能拼成摘要。
{
  const { review } = harness();
  review.setAvailability('A', 'second', true);
  const a = review.startClaim({ release: 'A', operator: '甲' });
  await review.fetchIntoClaim(a.id, 'first');
  await assert.rejects(() => review.signDigest(a.id), /还缺第二段/);
  assert.equal((await review.claimDigest(a.id)).rows.length, 4);
  assert.equal(review.findClaim(a.id).status, STATUS.ACTIVE);
}

console.log('复核规则自检通过');
