// 两段登记资料的会话缓存。同一页面内、同一发布、同一分段只取一次，之后直接复用，
// 浏览器不再重传；不同发布分开存放，同名分段不会互相顶替。
// 缓存只存在当前页面内存里：重新进入页面时按首次取用重新下载，试测的传输字节仍反映真实请求。
import { loadMaterial, materialPath } from './material-loaders.js';
import { SEGMENT_KEYS, segmentLabel } from './releases.js';

export function isValidRows(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.every(row => (
    row && typeof row === 'object'
    && typeof row.name === 'string' && row.name !== ''
    && Number.isFinite(row.bytes)
  ));
}

function cacheKey(release, segment) {
  return `${release}:${segment}`;
}

export function createMaterialStore(cache = new Map()) {
  function lookup(release, segment) {
    const material = cache.get(cacheKey(release, segment));
    return material && isValidRows(material.rows) ? material : null;
  }

  function read(release) {
    return Object.fromEntries(SEGMENT_KEYS.map(segment => [segment, lookup(release, segment)]));
  }

  function save(release, segment, rows, url) {
    const snapshot = {
      release,
      segment,
      rows: JSON.parse(JSON.stringify(rows)),
      url,
      fetchCount: 1,
      fetchedAt: new Date().toISOString(),
    };
    cache.set(cacheKey(release, segment), snapshot);
    return snapshot;
  }

  /** 丢弃某一段的会话材料。用于模拟该段未返回，或撤回此前取得的副本。 */
  function invalidate(release, segment) {
    cache.delete(cacheKey(release, segment));
  }

  /**
   * 取某一发布的某一段。命中缓存时 reused 为 true，不再调用加载器，
   * 因此浏览器不会产生新的请求。
   */
  async function ensure(release, segment) {
    if (!SEGMENT_KEYS.includes(segment)) throw new Error('没有这一段登记资料');
    const cached = lookup(release, segment);
    if (cached) return { ...cached, reused: true };
    const url = materialPath(release, segment);
    if (!url) throw new Error(`没有发布 ${release} 的${segmentLabel(segment)}登记资料`);
    const rows = await loadMaterial(release, segment);
    if (!isValidRows(rows)) throw new Error(`${segmentLabel(segment)}登记资料格式不完整`);
    const snapshot = save(release, segment, rows, url);
    return { ...snapshot, reused: false };
  }

  return { lookup, read, save, invalidate, ensure };
}

// 页面内共享：试测的两个场景与资料复核都从这里取，避免重复下载同一发布的分包。
export const materialStore = createMaterialStore();
