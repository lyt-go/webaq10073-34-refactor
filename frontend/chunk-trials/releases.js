// 版本与分段元数据。两段登记资料按发布分别存放，段名相同、内容各自独立。
export const RELEASES = {
  A: { id: 'A', label: '发布 A', version: 'v2.4.0' },
  B: { id: 'B', label: '发布 B', version: 'v2.5.0' },
};

export const SEGMENTS = [
  { key: 'first', label: '第一段', file: 'register-first.json' },
  { key: 'second', label: '第二段', file: 'register-second.json' },
];

export const SEGMENT_KEYS = SEGMENTS.map(segment => segment.key);

const MATERIAL_URLS = {
  A: {
    first: new URL('./register-first.json', import.meta.url).href,
    second: new URL('./register-second.json', import.meta.url).href,
  },
  B: {
    first: new URL('./release-b/register-first.json', import.meta.url).href,
    second: new URL('./release-b/register-second.json', import.meta.url).href,
  },
};

export function releaseLabel(release) {
  return RELEASES[release]?.label ?? `发布 ${release}`;
}

export function segmentLabel(segment) {
  return SEGMENTS.find(item => item.key === segment)?.label ?? segment;
}

export function segmentFile(segment) {
  return SEGMENTS.find(item => item.key === segment)?.file ?? null;
}

export function segmentUrl(release, segment) {
  return MATERIAL_URLS[release]?.[segment] ?? null;
}
