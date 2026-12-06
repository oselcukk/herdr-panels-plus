// Test double for gpui-kit / gpui-base: enough for main.js to load; nothing renders in these tests.
export class View {}
const el = () => new Proxy(() => {}, { get: () => el(), apply: () => el() });
export const div = el, image = el, svg = el, v_flex = el, h_flex = el;
