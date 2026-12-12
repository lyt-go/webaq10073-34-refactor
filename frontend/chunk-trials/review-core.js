// 试测页的复核核心：分段体积报告与校验制品摘要都以领取为单位办理。
// 关键约束：
//   1. 同一发布的两段登记资料只取一次，之后复用，浏览器不再重传。
//   2. 领取、材料、摘要都按发布隔离，同名分段不会跨发布顶替。
//   3. 借用凭据落在某发布的首段后，不能再去拼另一个发布的摘要。
//   4. 领取旧回执只读归属，不触发任何登记资料的加载。
import { checksumRows } from './checksum.js';
import { isValidRows, materialStore } from './materials.js';
import { RELEASES, SEGMENT_KEYS, releaseLabel, segmentLabel } from './releases.js';

export const KEYS = {
  claims: 'bundle-audit-desk:chunk-trial-claims',
  credentials: 'bundle-audit-desk:chunk-trial-credentials',
  registrations: 'bundle-audit-desk:chunk-trial-registrations',
  receiptClaims: 'bundle-audit-desk:chunk-trial-receipt-claims',
  availability: 'bundle-audit-desk:chunk-trial-availability',
  // 页面原有的「签发试测回执」与复核签发的摘要共用这份回执清单，可分别核对。
  receipts: 'bundle-audit-desk:chunk-trial-receipts',
};

export const STATUS = {
  ACTIVE: '领取中',
  HELD: '待补',
  DONE: '已完成',
};

export const TABLE_RECIPE = 'table';
export const DIGEST_RECIPE = 'digest';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createReview({
  storage = globalThis.localStorage,
  materials = materialStore,
  now = () => new Date().toISOString(),
  newId = () => crypto.randomUUID(),
} = {}) {
  function read(key, fallback) {
    try {
      const value = storage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  function write(key, value) {
    storage.setItem(key, JSON.stringify(value));
    return value;
  }

  function readList(key) {
    const value = read(key, []);
    return Array.isArray(value) ? value : [];
  }

  function readMap(key) {
    const value = read(key, {});
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  const claims = () => readList(KEYS.claims);
  const credentials = () => readList(KEYS.credentials);
  const registrations = () => readList(KEYS.registrations);
  const receiptClaims = () => readList(KEYS.receiptClaims);
  const receipts = () => readList(KEYS.receipts);
  const availability = () => readMap(KEYS.availability);

  function findClaim(id) {
    return claims().find(claim => claim.id === id) ?? null;
  }

  function findCredential(id) {
    return credentials().find(credential => credential.id === id) ?? null;
  }

  function saveClaim(claim) {
    const next = claims();
    const index = next.findIndex(item => item.id === claim.id);
    if (index < 0) throw new Error(`没有编号为 ${claim.id} 的领取`);
    next[index] = { ...claim, updatedAt: now() };
    write(KEYS.claims, next);
    return next[index];
  }

  function saveCredential(credential) {
    const next = credentials();
    const index = next.findIndex(item => item.id === credential.id);
    if (index < 0) next.push(credential);
    else next[index] = credential;
    write(KEYS.credentials, next);
    return credential;
  }

  function isUnavailable(release, segment) {
    return availability()[release]?.[segment] === 'missing';
  }

  function setAvailability(release, segment, unavailable = true) {
    if (!RELEASES[release]) throw new Error(`没有发布 ${release}`);
    if (!SEGMENT_KEYS.includes(segment)) throw new Error(`没有${segmentLabel(segment)}登记资料`);
    const state = availability();
    state[release] ??= {};
    if (unavailable) {
      state[release][segment] = 'missing';
      // 模拟未返回时同时丢弃会话里的该段，避免旧副本掩盖缺口。
      materials.invalidate(release, segment);
    } else {
      delete state[release][segment];
    }
    write(KEYS.availability, state);
    return state;
  }

  function unavailableSegments(release) {
    return SEGMENT_KEYS.filter(key => isUnavailable(release, key));
  }

  // ---- 分段与摘要 ----

  function rowsFor(claim) {
    return SEGMENT_KEYS.flatMap(key => (claim.segments[key] ? clone(claim.segments[key].rows) : []));
  }

  function segmentReport(claim) {
    return SEGMENT_KEYS.flatMap(key => {
      const rows = claim.segments[key]?.rows;
      return rows ? rows.map(({ name, bytes }) => `${name} · ${bytes} B`) : [];
    });
  }

  function missingSegments(claim) {
    return SEGMENT_KEYS.filter(key => !claim.segments[key]);
  }

  function missingLabels(claim) {
    return missingSegments(claim).map(segmentLabel);
  }

  function assertSameRelease(claim) {
    for (const key of SEGMENT_KEYS) {
      const snapshot = claim.segments[key];
      if (snapshot && snapshot.release !== claim.release) {
        throw new Error(`${segmentLabel(key)}来自${releaseLabel(snapshot.release)}，不能与发布 ${claim.release} 拼成一张摘要`);
      }
    }
    const credential = findCredential(claim.credentialId);
    if (!credential) throw new Error('该领取的借用凭据已不存在');
    if (credential.release && credential.release !== claim.release) {
      throw new Error(`借用凭据属于${releaseLabel(credential.release)}，不能签发发布 ${claim.release} 的摘要`);
    }
  }

  // ---- 领取 ----

  function startClaim({ release, operator, credentialId = null, supplementOf = null }) {
    const name = String(operator ?? '').trim();
    if (!name) throw new Error('请填写经办人');
    if (!RELEASES[release]) throw new Error('请选择发布版本');
    let credential = credentialId ? findCredential(credentialId) : null;
    if (credentialId && !credential) throw new Error('所选取的借用凭据不存在');
    if (credential?.release && credential.release !== release) {
      throw new Error(`借用凭据已用于${releaseLabel(credential.release)}的首段，不能拿来办理发布 ${release}`);
    }
    if (!credential) {
      credential = {
        id: `凭据-${String(newId()).slice(0, 8)}`,
        release: null,
        segments: [],
        claimIds: [],
        createdAt: now(),
      };
      saveCredential(credential);
    }
    const claim = {
      id: newId(),
      release,
      operator: name,
      credentialId: credential.id,
      status: STATUS.ACTIVE,
      segments: {},
      requests: [],
      supplementOf,
      handover: null,
      digest: null,
      table: null,
      receiptId: null,
      createdAt: now(),
      updatedAt: now(),
    };
    write(KEYS.claims, [...claims(), claim]);
    return claim;
  }

  function bindCredential(claim, segment) {
    const credential = findCredential(claim.credentialId);
    if (!credential) throw new Error('该领取的借用凭据已不存在');
    // 凭据已经用在别的发布的首段时，不能再为当前发布取段。
    if (credential.release && credential.release !== claim.release) {
      throw new Error(`借用凭据已用于${releaseLabel(credential.release)}的首段，不能取用发布 ${claim.release} 的${segmentLabel(segment)}`);
    }
    credential.release = claim.release;
    if (!credential.segments.includes(segment)) credential.segments.push(segment);
    if (!Array.isArray(credential.claimIds)) credential.claimIds = [];
    if (!credential.claimIds.includes(claim.id)) credential.claimIds.push(claim.id);
    saveCredential(credential);
  }

  function adopt(claim, segment, snapshot, viaClaimId) {
    if (!isValidRows(snapshot.rows)) throw new Error(`${segmentLabel(segment)}登记资料格式不完整`);
    claim.segments[segment] = {
      release: claim.release,
      rows: clone(snapshot.rows),
      url: snapshot.url,
      fetchCount: snapshot.fetchCount ?? 1,
      obtainedAt: now(),
      viaClaimId: viaClaimId ?? claim.id,
    };
    bindCredential(claim, segment);
  }

  function logRequest(claim, segment, outcome, detail = null) {
    claim.requests.push({ at: now(), release: claim.release, segment, outcome, detail });
    if (claim.requests.length > 60) claim.requests.splice(0, claim.requests.length - 60);
  }

  function noteFetch(claim, segment, url) {
    write(KEYS.registrations, [...registrations(), {
      id: newId(),
      at: now(),
      release: claim.release,
      segment,
      claimId: claim.id,
      kind: 'fetch',
      url,
    }]);
  }

  /**
   * 取某一段：本领取已有 → 同发布此前已取回的材料直接复用（不重传）→ 真正加载。
   * 加载只按领取所属发布进行，另一个发布的同名段不会被借用，也不会被触发。
   */
  async function fetchIntoClaim(claimId, segment) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    if (!SEGMENT_KEYS.includes(segment)) throw new Error('没有这一段登记资料');
    if (claim.status !== STATUS.ACTIVE) throw new Error(`该领取当前是${claim.status}，不能继续取段`);
    if (claim.segments[segment]) return { claim, segment, outcome: 'claimed' };
    if (isUnavailable(claim.release, segment)) {
      logRequest(claim, segment, '未返回');
      saveClaim(claim);
      throw new Error(`${releaseLabel(claim.release)}的${segmentLabel(segment)}登记资料未返回`);
    }
    const cached = materials.lookup(claim.release, segment);
    if (cached) {
      adopt(claim, segment, cached, cached.viaClaimId ?? claim.id);
      logRequest(claim, segment, '复用', cached.url);
      saveClaim(claim);
      return { claim, segment, outcome: 'cached' };
    }
    const snapshot = await materials.ensure(claim.release, segment);
    noteFetch(claim, segment, snapshot.url);
    adopt(claim, segment, snapshot, claim.id);
    logRequest(claim, segment, '已取回', snapshot.url);
    saveClaim(claim);
    return { claim, segment, outcome: 'fetched' };
  }

  async function fetchAll(claimId) {
    const before = findClaim(claimId);
    if (!before) throw new Error('没有找到该领取');
    const outcomes = [];
    const failures = [];
    for (const segment of missingSegments(before)) {
      try {
        const result = await fetchIntoClaim(claimId, segment);
        outcomes.push({ segment, outcome: result.outcome });
      } catch (error) {
        failures.push({ segment, message: error.message });
      }
    }
    return { claim: findClaim(claimId), outcomes, failures, missing: missingLabels(findClaim(claimId)) };
  }

  function convertToHeld(claimId) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    if (claim.status !== STATUS.ACTIVE) throw new Error(`该领取当前是${claim.status}，不能转待补`);
    const missing = missingSegments(claim);
    if (!missing.length) throw new Error('两段登记资料已齐，不需要转待补');
    claim.status = STATUS.HELD;
    claim.handover = {
      fromClaimId: claim.id,
      toClaimId: null,
      by: claim.operator,
      at: now(),
      missing,
    };
    saveClaim(claim);
    return claim;
  }

  /**
   * 接手补证：另起一笔同发布领取，沿用原领取属于同一发布的分段，只补缺失段。
   * 原领取保持待补，接手信息写回原领取，签发接手人据此判断该走哪条路。
   */
  function takeOver(claimId, operator) {
    const original = findClaim(claimId);
    if (!original) throw new Error('没有找到原领取');
    if (original.status !== STATUS.HELD) throw new Error('只有待补的领取才需要接手补证');
    const name = String(operator ?? '').trim();
    if (!name) throw new Error('请填写接手经办人');
    const credential = findCredential(original.credentialId);
    if (!credential) throw new Error('原领取的借用凭据已不存在');
    if (credential.release && credential.release !== original.release) {
      throw new Error('原领取的借用凭据已不适用于该发布');
    }
    for (const [key, snapshot] of Object.entries(original.segments)) {
      if (snapshot.release !== original.release) {
        throw new Error(`${segmentLabel(key)}来自${releaseLabel(snapshot.release)}，不能并入发布 ${original.release} 的补证`);
      }
    }
    const claim = {
      id: newId(),
      release: original.release,
      operator: name,
      credentialId: credential.id,
      status: STATUS.ACTIVE,
      segments: clone(original.segments),
      requests: [],
      supplementOf: original.id,
      handover: null,
      digest: null,
      table: null,
      receiptId: null,
      createdAt: now(),
      updatedAt: now(),
    };
    write(KEYS.claims, [...claims(), claim]);
    original.handover.toClaimId = claim.id;
    original.handover.acceptedBy = name;
    saveClaim(original);
    return { claim, original: findClaim(original.id) };
  }

  // ---- 报告与摘要 ----

  /**
   * 分段体积报告：两段合起来八条即完成；只取到一段时列出已有条目并标明缺口。
   */
  function buildTable(claimId) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    const rows = segmentReport(claim);
    const table = {
      builtAt: now(),
      rows,
      segmentKeys: SEGMENT_KEYS.filter(key => claim.segments[key]),
      missing: missingLabels(claim),
      complete: missingLabels(claim).length === 0,
    };
    claim.table = table;
    saveClaim(claim);
    return table;
  }

  async function claimDigest(claimId) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    assertSameRelease(claim);
    const rows = rowsFor(claim);
    const [counts, hash] = await checksumRows(rows);
    return { claim, rows, counts, hash, missing: missingLabels(claim) };
  }

  async function signDigest(claimId, { budgetBytes = 0 } = {}) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    if (claim.status === STATUS.DONE) throw new Error('该领取的摘要已经签发');
    const missing = missingLabels(claim);
    if (missing.length) throw new Error(`还缺${missing.join('、')}登记资料，不能签发摘要`);
    assertSameRelease(claim);
    const { rows, counts, hash } = await claimDigest(claimId);
    const receipt = {
      id: newId(),
      source: 'material-review',
      recipe: DIGEST_RECIPE,
      variant: 'detail',
      release: claim.release,
      releaseLabel: releaseLabel(claim.release),
      claimId: claim.id,
      operator: claim.operator,
      credentialId: claim.credentialId,
      segmentKeys: SEGMENT_KEYS.filter(key => claim.segments[key]),
      counts,
      hash,
      rows: clone(rows),
      result: segmentReport(claim),
      transferBytes: 0,
      budgetBytes: Number(budgetBytes) || 0,
      verdict: '通过',
      signedAt: now(),
    };
    receipt.verify = { counts, hash, match: true };
    write(KEYS.receipts, [...receipts(), receipt]);
    claim.status = STATUS.DONE;
    claim.digest = { counts, hash, rows: rows.length, signedAt: receipt.signedAt, receiptId: receipt.id };
    claim.receiptId = receipt.id;
    claim.table = claim.table ?? { builtAt: now(), rows: segmentReport(claim), segmentKeys: receipt.segmentKeys, missing: [], complete: true };
    saveClaim(claim);
    return { claim: findClaim(claimId), receipt };
  }

  async function verifyClaim(claimId) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    const digest = await claimDigest(claimId);
    const signed = claim.digest ?? null;
    const reportRows = claim.table?.rows ?? null;
    // 报告与摘要互证：报告的条目数与内容要和摘要重算时用到的登记资料一致。
    const reportMatch = Array.isArray(reportRows)
      ? reportRows.length === digest.rows.length
        && reportRows.join('\n') === segmentReport(claim).join('\n')
      : null;
    return {
      claim,
      counts: digest.counts,
      hash: digest.hash,
      rowsCount: digest.rows.length,
      segmentKeys: SEGMENT_KEYS.filter(key => claim.segments[key]),
      missing: digest.missing,
      tableRows: reportRows?.length ?? null,
      reportMatch,
      match: signed ? signed.hash === digest.hash && signed.counts === digest.counts : null,
    };
  }

  /** 用已签发回执自身保存的登记资料重算，并核对该回执里的分段归属。 */
  async function corroborate(claimId) {
    const claim = findClaim(claimId);
    if (!claim) throw new Error('没有找到该领取');
    if (!claim.receiptId) return { signed: false, claim };
    const receipt = receipts().find(item => item.id === claim.receiptId);
    if (!receipt) throw new Error('该领取的已签发回执已不可用');
    const [counts, hash] = Array.isArray(receipt.rows)
      ? await checksumRows(receipt.rows)
      : await checksumRows(Array.isArray(receipt.result) ? receipt.result : []);
    const digestOk = Boolean(receipt.hash) && receipt.hash === hash && receipt.counts === counts;
    const reportOk = Array.isArray(receipt.result) && Array.isArray(receipt.rows)
      ? receipt.result.length === receipt.rows.length
      : null;
    const releaseOk = receipt.release === claim.release;
    return { signed: true, claim, receipt, counts, hash, digestOk, reportOk, releaseOk };
  }

  // ---- 回执 ----

  /**
   * 领取旧回执：只读回执与归属，不取任何登记资料，
   * 因此不会触发其他发布的登记脚本。
   */
  function claimReceipt(receiptId) {
    const receipt = receipts().find(item => item.id === receiptId);
    if (!receipt) throw new Error('没有找到该回执');
    const claim = receipt.claimId ? findClaim(receipt.claimId) : null;
    const entry = {
      id: newId(),
      at: now(),
      receiptId: receipt.id,
      claimId: receipt.claimId ?? null,
      release: receipt.release ?? null,
      fetched: false,
    };
    write(KEYS.receiptClaims, [...receiptClaims(), entry]);
    return { receipt, claim, guidance: claim ? guidance(claim.id) : null, fetched: false };
  }

  /** 按回执自身保存的资料重算，A、B 各用各的，互不影响。 */
  async function verifyReceipt(receiptId) {
    const receipt = receipts().find(item => item.id === receiptId);
    if (!receipt) throw new Error('没有找到该回执');
    if (Array.isArray(receipt.rows)) {
      const [counts, hash] = await checksumRows(receipt.rows);
      return {
        receipt,
        counts,
        hash,
        match: receipt.hash ? receipt.hash === hash && receipt.counts === counts : null,
        rowsCount: receipt.rows.length,
        legacy: false,
      };
    }
    const items = Array.isArray(receipt.result) ? receipt.result : [];
    const [counts, hash] = await checksumRows(items);
    return { receipt, counts, hash, match: null, rowsCount: items.length, legacy: true };
  }

  // ---- 去向 ----

  /**
   * 入参可以是领取编号、补证编号或回执编号；也接受至少 6 位的编号前缀。
   */
  function resolveIdentifier(input) {
    const value = String(input ?? '').trim();
    if (!value) return { claim: null, receipt: null };
    const match = (items) => items.filter(item => item.id === value
      || (value.length >= 6 && item.id.startsWith(value)));
    const claimHits = match(claims());
    if (claimHits.length === 1) return { claim: claimHits[0], receipt: null };
    const receiptHits = match(receipts());
    if (receiptHits.length === 1) {
      const receipt = receiptHits[0];
      return { claim: receipt.claimId ? findClaim(receipt.claimId) : null, receipt };
    }
    return { claim: null, receipt: null };
  }

  function guidance(input) {
    const { claim } = resolveIdentifier(input);
    if (!claim) return { action: '无记录', text: '没有找到对应的领取记录。', claim: null, missing: [] };
    const missing = missingLabels(claim);
    if (claim.status === STATUS.DONE) {
      return {
        action: '已完成',
        text: `发布 ${claim.release} 的摘要已签发（${claim.digest?.counts ?? '未记条数'}），无需继续。`,
        claim,
        missing,
      };
    }
    if (claim.status === STATUS.HELD) {
      return {
        action: '接补证',
        text: `接补证：原领取已转待补，由接手人另起一笔补证取得发布 ${claim.release} 的${missing.join('、') || '缺失分段'}后再办。`,
        claim,
        missing,
      };
    }
    if (missing.length) {
      return {
        action: '沿原领取继续',
        text: `沿原领取继续：等原次发布 ${claim.release} 的${missing.join('、')}响应后继续办理；也可以把原领取转为待补。`,
        claim,
        missing,
      };
    }
    return {
      action: '可签发',
      text: `发布 ${claim.release} 两段登记资料已齐，可核对摘要后签发。`,
      claim,
      missing,
    };
  }

  function summary(claim) {
    return {
      claim,
      segments: SEGMENT_KEYS.map(key => ({
        key,
        label: segmentLabel(key),
        present: Boolean(claim.segments[key]),
        rows: claim.segments[key]?.rows?.length ?? 0,
        release: claim.segments[key]?.release ?? null,
        viaClaimId: claim.segments[key]?.viaClaimId ?? null,
      })),
      missing: missingLabels(claim),
      rowsCount: rowsFor(claim).length,
      credential: findCredential(claim.credentialId),
    };
  }

  return {
    claims,
    credentials,
    receipts,
    registrations,
    receiptClaims,
    availability,
    unavailableSegments,
    findClaim,
    findCredential,
    missingSegments,
    missingLabels,
    rowsFor,
    segmentReport,
    summary,
    guidance,
    setAvailability,
    startClaim,
    fetchIntoClaim,
    fetchAll,
    convertToHeld,
    takeOver,
    buildTable,
    claimDigest,
    signDigest,
    verifyClaim,
    corroborate,
    claimReceipt,
    verifyReceipt,
  };
}
