// Test double for Herdr's `herdr` module: every call goes to globalThis.__herdr (set per test).
const h = (name) => (...a) => {
  const f = globalThis.__herdr?.[name];
  if (typeof f !== "function") throw new Error(`herdr stub: ${name} not provided`);
  return f(...a);
};
export const agents = h("agents"), terminals = h("terminals"), panes = h("panes"), focused = h("focused"), spaces = h("spaces");
export const run = h("run"), theme = h("theme"), shared = h("shared"), setShared = h("setShared"), setAgentOrder = h("setAgentOrder");
export const openOverlay = h("openOverlay"), closeOverlay = h("closeOverlay"), props = h("props"), window = h("window"), layout = h("layout");
export const exec = h("exec"), hc = h("hc"), home = h("home"), appHome = h("appHome"), readTextFile = h("readTextFile"), watchFolder = h("watchFolder");
export const checking = h("checking"), knownAgents = h("knownAgents"), machines = h("machines"), settings = h("settings");
