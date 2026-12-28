// Node build of the ID source. `globalThis.crypto` is not defined on Node 18, so
// this reads `node:crypto`. The `browser` field in package.json makes browser and
// Workers bundles use ./random-uuid.browser.ts instead.
export { randomUUID } from 'node:crypto';
