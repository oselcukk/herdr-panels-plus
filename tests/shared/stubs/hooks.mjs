// Resolves Herdr's built-in modules to the test doubles beside this file (files-plus / changes-plus tests).
// The herdr double exports every name of herdr.d.ts, so a module importing any of them links.
import { registerHooks } from "node:module";
const here = new URL(".", import.meta.url);
const MAP = { herdr: "herdr.mjs", "gpui-kit": "gpui.mjs", "gpui-base": "gpui.mjs" };
registerHooks({
  resolve(spec, ctx, next) {
    if (MAP[spec]) return { url: new URL(MAP[spec], here).href, shortCircuit: true };
    return next(spec, ctx);
  },
});
