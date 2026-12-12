// 资料复核面板：把 review-core 的领取、取段、摘要与去向逻辑接到页面上。
// 该面板只新增内容，不改动原有的试测与回执签发流程。
import { createReview, STATUS } from './review-core.js';
import { RELEASES, SEGMENT_KEYS, releaseLabel, segmentLabel } from './releases.js';

const review = createReview();

const claimForm = document.querySelector('#claim-form');
const claimStatus = document.querySelector('#claim-status');
const claimsHost = document.querySelector('#claims');
const credentialSelect = claimForm?.elements.credential;
const availabilityForm = document.querySelector('#availability');
const receiptSelect = document.querySelector('#review-receipt');
const receiptStatus = document.querySelector('#receipt-status');
const receiptResult = document.querySelector('#receipt-result');
const reviewOutput = document.querySelector('#review-output');
const guidanceForm = document.querySelector('#guidance-form');
const guidanceStatus = document.querySelector('#guidance-status');
let selectedClaimId = null;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, run, disabled = false) {
  const node = element('button', text);
  node.type = 'button';
  node.disabled = disabled;
  node.addEventListener('click', run);
  return node;
}

function badgeClass(status) {
  if (status === STATUS.DONE) return 'badge done';
  if (status === STATUS.HELD) return 'badge held';
  return 'badge active';
}

function credentialLabel(credential) {
  const scope = credential.release
    ? `${releaseLabel(credential.release)} · 已用于${credential.segments.map(segmentLabel).join('、') || '尚未取段'}`
    : '尚未绑定发布';
  return `${credential.id} · ${scope}`;
}

function refreshCredentials() {
  if (!credentialSelect) return;
  const previous = credentialSelect.value;
  const options = [new Option('新建借用凭据', '')];
  for (const credential of review.credentials()) {
    options.push(new Option(credentialLabel(credential), credential.id));
  }
  credentialSelect.replaceChildren(...options);
  if ([...credentialSelect.options].some(option => option.value === previous)) {
    credentialSelect.value = previous;
  }
}

function refreshAvailability() {
  if (!availabilityForm) return;
  for (const release of Object.keys(RELEASES)) {
    const unavailable = review.unavailableSegments(release);
    for (const segment of SEGMENT_KEYS) {
      const input = availabilityForm.elements.namedItem(`${release}-${segment}`);
      if (input) input.checked = !unavailable.includes(segment);
    }
  }
}

function refreshReceipts() {
  if (!receiptSelect) return;
  const previous = receiptSelect.value;
  const options = review.receipts().map(receipt => {
    let label;
    if (receipt.release) {
      label = `${releaseLabel(receipt.release)} · ${receipt.counts ?? '未记条数'}`;
    } else {
      // 页面原有试测签发的回执没有发布归属，按试测场景标注。
      label = `试测回执 · ${receipt.recipe ?? '未知场景'} · ${receipt.verdict ?? ''}`;
    }
    return new Option(`${label} · ${receipt.id.slice(0, 8)}`, receipt.id);
  });
  receiptSelect.replaceChildren(...options);
  if ([...receiptSelect.options].some(option => option.value === previous)) {
    receiptSelect.value = previous;
  }
}

function segmentState(claim, segment) {
  const snapshot = claim.segments[segment];
  if (!snapshot) return { text: '未取得', className: 'seg missing' };
  const reused = snapshot.viaClaimId && snapshot.viaClaimId !== claim.id ? '沿用' : '已取得';
  return {
    text: `${reused} ${snapshot.rows.length} 条 · ${releaseLabel(snapshot.release)}`,
    className: 'seg present',
  };
}

function renderDigest(view) {
  if (!reviewOutput) return;
  const verdict = view.match === null
    ? '尚未签发摘要'
    : view.match ? '与已签发摘要一致' : '与已签发摘要不一致';
  const corroboration = view.reportMatch === null || view.reportMatch === undefined
    ? null
    : view.reportMatch ? '分段报告与摘要互证一致' : '分段报告与摘要不一致';
  reviewOutput.replaceChildren(
    element('p', `${view.counts} · ${view.hash}`, 'digest-line'),
    element('p', `已取得分段：${view.segmentKeys.map(segmentLabel).join('、') || '无'}`),
    element('p', verdict, view.match === false ? 'mismatch' : ''),
    ...(corroboration ? [element('p', corroboration, view.reportMatch === false ? 'mismatch' : '')] : []),
  );
}

function buildReportView(table) {
  if (!reviewOutput) return;
  const list = element('ol', undefined, 'report-rows');
  for (const row of table.rows) list.append(element('li', row));
  reviewOutput.replaceChildren(
    element('p', `分段体积报告 · 共 ${table.rows.length} 条${table.complete ? ' · 两段齐全' : ` · 缺${table.missing.join('、')}`}`),
    list,
  );
}

async function run(action, fallback) {
  try {
    const message = await action();
    if (claimStatus) claimStatus.textContent = typeof message === 'string' && message ? message : fallback;
    return true;
  } catch (error) {
    if (claimStatus) claimStatus.textContent = error.message;
    return false;
  } finally {
    refreshCredentials();
    refreshAvailability();
    refreshReceipts();
    renderClaims();
  }
}

function claimCard(claim) {
  const card = element('article', undefined, 'claim');
  card.dataset.claimId = claim.id;
  if (claim.id === selectedClaimId) card.classList.add('selected');

  const header = element('header');
  header.append(
    element('strong', `${releaseLabel(claim.release)} · ${claim.operator}`),
    element('span', claim.status, badgeClass(claim.status)),
    element('code', claim.credentialId),
  );
  if (claim.supplementOf) header.append(element('small', `补证自 ${claim.supplementOf.slice(0, 8)}`, 'muted'));
  card.append(header);

  const segments = element('ul', undefined, 'segments');
  for (const segment of SEGMENT_KEYS) {
    const state = segmentState(claim, segment);
    segments.append(element('li', `${segmentLabel(segment)}：${state.text}`, state.className));
  }
  card.append(segments);

  const actions = element('div', undefined, 'claim-actions');
  for (const segment of SEGMENT_KEYS) {
    actions.append(button(`取${segmentLabel(segment)}`, () => {
      selectedClaimId = claim.id;
      run(async () => {
        const result = await review.fetchIntoClaim(claim.id, segment);
        const label = result.outcome === 'cached'
          ? '复用同发布已取回的材料'
          : result.outcome === 'claimed' ? '本领取已有该段' : '已取回';
        return `发布 ${claim.release} ${segmentLabel(segment)}：${label}`;
      }, '');
    }, claim.status !== STATUS.ACTIVE || Boolean(claim.segments[segment])));
  }

  actions.append(button('取全部分段', () => {
    selectedClaimId = claim.id;
    run(async () => {
      const result = await review.fetchAll(claim.id);
      if (result.failures.length) {
        return `发布 ${claim.release} 仍有${result.missing.join('、')}未取得：${result.failures.map(item => item.message).join('；')}`;
      }
      return `发布 ${claim.release} 两段登记资料已齐，共 ${review.rowsFor(result.claim).length} 条`;
    });
  }, claim.status !== STATUS.ACTIVE));

  actions.append(button('完成分段报告', () => {
    selectedClaimId = claim.id;
    run(async () => {
      const table = review.buildTable(claim.id);
      if (!table.complete) {
        return `发布 ${claim.release} 的报告已有 ${table.rows.length} 条，仍缺${table.missing.join('、')}`;
      }
      buildReportView(table);
      return `发布 ${claim.release} 的分段体积报告完成，共 ${table.rows.length} 条`;
    });
  }, claim.status !== STATUS.ACTIVE));

  actions.append(button('转待补', () => {
    selectedClaimId = claim.id;
    run(async () => {
      const held = review.convertToHeld(claim.id);
      return `发布 ${held.release} 的领取已转为待补，缺${review.missingLabels(held).join('、')}`;
    });
  }, claim.status !== STATUS.ACTIVE || review.missingSegments(claim).length === 0));

  const handoverInput = document.createElement('input');
  handoverInput.placeholder = '接手经办人';
  handoverInput.setAttribute('aria-label', '接手经办人');
  handoverInput.className = 'handover-operator';
  actions.append(handoverInput);
  actions.append(button('接手补证', () => {
    selectedClaimId = claim.id;
    run(async () => {
      const { claim: supplement, original } = review.takeOver(claim.id, handoverInput.value);
      selectedClaimId = supplement.id;
      const carried = Object.keys(supplement.segments).map(segmentLabel).join('、') || '无';
      return `已由${supplement.operator}接手发布 ${original.release} 的补证，沿用${carried}，待补${review.missingLabels(supplement).join('、')}`;
    });
  }, claim.status !== STATUS.HELD));

  actions.append(button('核对摘要', async () => {
    selectedClaimId = claim.id;
    try {
      const view = await review.verifyClaim(claim.id);
      renderDigest(view);
      if (claimStatus) claimStatus.textContent = `发布 ${claim.release} 当前取得 ${view.rowsCount} 条登记`;
    } catch (error) {
      if (claimStatus) claimStatus.textContent = error.message;
    }
    renderClaims();
  }));

  actions.append(button('签发摘要', () => {
    selectedClaimId = claim.id;
    run(async () => {
      const { receipt } = await review.signDigest(claim.id);
      renderDigest({
        counts: receipt.counts,
        hash: receipt.hash,
        segmentKeys: receipt.segmentKeys,
        match: true,
        reportMatch: claim.table ? true : null,
      });
      return `发布 ${claim.release} 摘要已签发：${receipt.counts}`;
    });
  }, claim.status !== STATUS.ACTIVE || review.missingSegments(claim).length > 0));

  card.append(actions);
  card.append(element('p', review.guidance(claim.id).text, 'guidance'));
  return card;
}

function renderClaims() {
  if (!claimsHost) return;
  const claims = review.claims();
  if (!claims.length) {
    claimsHost.replaceChildren(element('p', '还没有领取记录。', 'muted'));
    return;
  }
  claimsHost.replaceChildren(...[...claims].reverse().map(claimCard));
}

claimForm?.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(claimForm);
  run(async () => {
    const claim = review.startClaim({
      release: fields.get('release'),
      operator: fields.get('operator'),
      credentialId: fields.get('credential') || null,
    });
    selectedClaimId = claim.id;
    return `已开始领取：${releaseLabel(claim.release)} · ${claim.operator} · ${claim.credentialId}`;
  });
});

availabilityForm?.addEventListener('change', event => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.name) return;
  const [release, segment] = input.name.split('-');
  try {
    review.setAvailability(release, segment, !input.checked);
    if (claimStatus) {
      claimStatus.textContent = input.checked
        ? `${releaseLabel(release)}的${segmentLabel(segment)}已恢复返回`
        : `${releaseLabel(release)}的${segmentLabel(segment)}已设为未返回`;
    }
  } catch (error) {
    if (claimStatus) claimStatus.textContent = error.message;
  }
  renderClaims();
});

document.querySelector('#claim-receipt')?.addEventListener('click', () => {
  const receiptId = receiptSelect?.value;
  if (!receiptId) {
    if (receiptStatus) receiptStatus.textContent = '还没有可领取的回执';
    return;
  }
  try {
    const result = review.claimReceipt(receiptId);
    if (receiptStatus) {
      receiptStatus.textContent = `已领取回执 ${result.receipt.id.slice(0, 8)}，只读取登记归属，未请求任何登记资料`;
    }
    if (receiptResult) {
      const release = result.receipt.release ? releaseLabel(result.receipt.release) : '旧试测回执';
      receiptResult.replaceChildren(
        element('p', `${release} · ${result.receipt.counts ?? '未记条数'}`),
        element('p', result.guidance ? result.guidance.text : '该回执没有可续办的领取记录。'),
        element('p', `本次领取触发登记脚本：${result.fetched ? '是' : '否'}`, 'muted'),
      );
    }
  } catch (error) {
    if (receiptStatus) receiptStatus.textContent = error.message;
  }
});

document.querySelector('#verify-receipt')?.addEventListener('click', async () => {
  const receiptId = receiptSelect?.value;
  if (!receiptId) {
    if (receiptStatus) receiptStatus.textContent = '还没有可核对的回执';
    return;
  }
  try {
    const view = await review.verifyReceipt(receiptId);
    if (receiptStatus) {
      receiptStatus.textContent = view.match === null
        ? '该回执未记录摘要，无法互证'
        : view.match ? '回执中的资料与摘要一致' : '回执中的资料与摘要不一致';
    }
    if (receiptResult) {
      receiptResult.replaceChildren(
        element('p', `${view.counts} · ${view.hash}`, 'digest-line'),
        element('p', `含 ${view.rowsCount} 条登记`),
        element('p', view.legacy ? '旧回执以条目文本记录，可分别核对各版本' : '摘要按回执自身取得的资料重算', 'muted'),
      );
    }
  } catch (error) {
    if (receiptStatus) receiptStatus.textContent = error.message;
  }
});

guidanceForm?.addEventListener('submit', event => {
  event.preventDefault();
  const identifier = new FormData(guidanceForm).get('identifier')?.trim();
  if (!identifier) {
    if (guidanceStatus) guidanceStatus.textContent = '请填写领取或回执编号';
    return;
  }
  const result = review.guidance(identifier);
  if (guidanceStatus) guidanceStatus.textContent = `${result.action} · ${result.text}`;
});

refreshCredentials();
refreshAvailability();
refreshReceipts();
renderClaims();
