// Test double for gpui-kit / gpui-base: enough for the mods' modules to load; nothing renders in these tests.
export class View {}
const el = () => new Proxy(() => {}, { get: () => el(), apply: () => el() });
export const div = el, image = el, svg = el, v_flex = el, h_flex = el, Editor = el, EditorState = el;
export const InputState = el, Input = el, Scrollbar = el, v_virtual_list = el;
