// Resolves Herdr's built-in modules to the test doubles beside this file.
import { registerHooks } from "node:module";
const here = new URL(".", import.meta.url);
const MAP = { herdr: "herdr.mjs", "gpui-kit": "gpui.mjs", "gpui-base": "gpui.mjs" };
registerHooks({
  resolve(spec, ctx, next) {
    if (MAP[spec]) return { url: new URL(MAP[spec], here).href, shortCircuit: true };
    return next(spec, ctx);
  },
});
