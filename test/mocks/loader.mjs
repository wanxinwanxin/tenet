const MAP = {
  '@forge/api': new URL('./forge-api.js', import.meta.url).href,
  '@forge/kvs': new URL('./forge-kvs.js', import.meta.url).href,
};
export async function resolve(specifier, context, next) {
  if (MAP[specifier]) return { url: MAP[specifier], shortCircuit: true, format: 'module' };
  return next(specifier, context);
}
