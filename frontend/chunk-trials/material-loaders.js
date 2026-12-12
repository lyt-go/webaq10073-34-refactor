// 发布登记资料的加载入口。发布 A 沿用原有两个 JSON，发布 B 使用同段名的另一组资料。
// 这里只声明加载器，真正 import 发生在复核层决定取段时，页面加载不会提前请求。
export const MATERIAL_LOADERS = {
  A: {
    first: () => import('./register-first.json'),
    second: () => import('./register-second.json'),
  },
  B: {
    first: () => import('./release-b/register-first.json'),
    second: () => import('./release-b/register-second.json'),
  },
};

export const MATERIAL_PATHS = {
  A: {
    first: new URL('./register-first.json', import.meta.url).pathname,
    second: new URL('./register-second.json', import.meta.url).pathname,
  },
  B: {
    first: new URL('./release-b/register-first.json', import.meta.url).pathname,
    second: new URL('./release-b/register-second.json', import.meta.url).pathname,
  },
};

export function materialPath(release, segment) {
  return MATERIAL_PATHS[release]?.[segment] ?? null;
}

export async function loadMaterial(release, segment) {
  const load = MATERIAL_LOADERS[release]?.[segment];
  if (!load) throw new Error(`没有发布 ${release} 的${segment}登记资料`);
  const loaded = await load();
  return loaded?.default ?? loaded;
}
