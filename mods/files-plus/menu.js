// files-plus: the right-click menu and its dialogs, as copies of this mod opened with props.role:
//   "menu"    a popup for a file, a folder, or the shown folder (props.target)
//   "dialog"  New file / New folder / Rename (a name) or Delete (a confirmation)
// The layout follows Herdr's own menu, prompt and confirm mods. Those run an app command with the
// answer, and a mod command carries no arguments, so the name prompt lives here (it also shows errors
// such as a name that is already taken, without closing).
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, openOverlay, theme } from "herdr";
import {
  basename, relative, thisMac, sameMachine, destination,
  sendToAgent, createEntry, renameEntry, trashEntry, reveal,
} from "./actions.js";

// target: {path (absolute), kind: "file" | "dir" | "root", root (the shown folder), on, term}
export function menuItems(target) {
  const root = target.kind === "root", mac = thisMac(target.on);
  return [
    { id: "send", label: "Send to agent", enabled: sameMachine(target) },
    { id: "copy-path", label: "Copy path", group: true },
    ...(root ? [] : [{ id: "copy-relative", label: "Copy relative path" }]),
    ...(mac ? [{ id: "reveal", label: "Reveal in Finder" }] : []),
    { id: "new-file", label: "New file…", group: true },
    { id: "new-folder", label: "New folder…" },
    ...(root ? [] : [{ id: "rename", label: "Rename…" }]),
    ...(root || !mac ? [] : [{ id: "trash", label: "Delete…", group: true, danger: true }]),
  ].map((it) => ({ enabled: true, ...it }));
}

const ROW = 30, RULE = 9, PAD = 10, ERR = 26;
const menuHeight = (items, error) => items.length * ROW + items.filter((i, n) => i.group && n > 0).length * RULE + PAD + (error ? ERR : 0);
export function openMenu(target, error) {
  const items = menuItems(target);
  return openOverlay({ mod: "files-plus", kind: "popup", width: 220, height: menuHeight(items, error), props: { role: "menu", target, error: error ?? null } });
}

const TITLES = { "new-file": "New file", "new-folder": "New folder", rename: "Rename", trash: "Delete" };
function openDialog(action, target) {
  openOverlay({ mod: "files-plus", kind: "dialog", modal: true, width: 440, height: action === "trash" ? 190 : 200, props: { role: "dialog", action, target } });
}

export function initOverlay(view, p, cx) {
  view.role = p.role; view.target = p.target; view.busy = false; view.at = 0; view.error = null;
  view.handle = cx.focus_handle();
  if (p.role === "dialog" && p.action !== "trash") {
    view.action = p.action;
    const value = p.action === "rename" ? basename(p.target.path) : "";
    view.input = InputState.new({ value, placeholder: p.action === "new-folder" ? "Folder name" : "File name" });
    if (value) {
      // Like Finder: the name without its extension is selected.
      const dot = p.target.kind === "file" ? value.lastIndexOf(".") : -1;
      view.input.set_selected_range({ start: 0, end: dot > 0 ? dot : value.length });
    }
    view.input.on("change", (_e, cx) => { view.error = null; cx.notify(); });
    view.input.on("submit", (_e, cx) => submit(view, cx));
    view.input.focus();
    cx.timer.after(400, () => view.input?.focus());
  } else {
    view.action = p.action ?? null;
    view.handle.focus();
  }
}

export function closeOverlayView(view) { view.input?.release(); view.closed = true; }

function choose(view, i, cx) {
  const list = menuItems(view.target), it = list[i], target = view.target;
  if (!it?.enabled || view.busy) return;
  if (TITLES[it.id]) { closeOverlay(props().overlay); openDialog(it.id, target); return; }
  if (it.id === "copy-path") { cx.write_to_clipboard(target.path); closeOverlay(props().overlay); return; }
  if (it.id === "copy-relative") { cx.write_to_clipboard(relative(target.root, target.path) ?? target.path); closeOverlay(props().overlay); return; }
  view.busy = true; cx.notify();
  const overlay = props().overlay;
  // Close first so the terminal gets the keyboard back; a failure reopens the menu with the error.
  closeOverlay(overlay);
  cx.spawn(async (cx) => {
    try {
      if (it.id === "send") await sendToAgent(target, cx);
      else if (it.id === "reveal") await reveal(target);
    } catch (e) {
      openMenu(target, e.message || String(e));
    }
  });
}

function submit(view, cx) {
  const value = view.input?.value() ?? "";
  if (view.busy || (view.input && !value.trim())) return;
  view.busy = true; view.error = null; cx.notify();
  const { target, action } = view, overlay = props().overlay;
  cx.spawn(async (cx) => {
    try {
      if (action === "new-file" || action === "new-folder") await createEntry(target, action === "new-file" ? "file" : "dir", value);
      else if (action === "rename") await renameEntry(target, value);
      else if (action === "trash") await trashEntry(target);
      closeOverlay(overlay);
    } catch (e) {
      if (view.closed) return;
      view.error = e.message || String(e); view.busy = false; cx.notify();
    }
  });
}

function renderMenu(view) {
  const t = theme(), list = menuItems(view.target), error = props()?.error;
  if (!list[view.at]?.enabled) view.at = Math.max(0, list.findIndex((i) => i.enabled));
  return v_flex().id("files-menu").track_focus(view.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
    .on_key_down((e, cx) => {
      if (e.key === "down" || e.key === "up") {
        const step = e.key === "down" ? 1 : -1;
        do { view.at = (view.at + list.length + step) % list.length; } while (!list[view.at].enabled);
      } else if (e.key === "enter") choose(view, view.at, cx);
      else if (e.key === "escape") closeOverlay(props().overlay);
      else return;
      cx.stop_propagation(); cx.notify();
    })
    .children(list.map((it, i) => v_flex().flex_none()
      .when(Boolean(it.group) && i > 0, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
      .child(h_flex().id(`fm-${it.id}`).h(ROW).px(8).gap(9).rounded(7).items_center().flex_none()
        .text_color(!it.enabled || view.busy ? t.dim : it.danger ? t.ansi1 : t.foreground)
        .when(i === view.at && it.enabled, (el) => el.bg(t.selected))
        .when(it.enabled && !view.busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => choose(view, i, cx))
        .child(div().flex_1().child(it.label)))))
    .when(Boolean(error), (el) => el.child(h_flex().h(ERR).flex_none().px(8).items_center().text_size(11.5).text_color(t.ansi1)
      .child(div().id("fm-error").min_w(0).truncate().tooltip(error).child(error))));
}

function renderDialog(view) {
  const t = theme(), { action, target } = view;
  const danger = action === "trash";
  const enabled = !view.busy && (!view.input || Boolean(view.input.value().trim()));
  const fill = danger ? t.ansi1 : t.solid, ink = danger ? t.background : t.solid_foreground;
  const button = (id, text, primary, active, fn) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
    .border_color(primary && active ? fill : t.input).bg(primary && active ? fill : t.raised)
    .text_color(!active ? t.dim : primary ? ink : t.foreground).text_size(12.5).font_medium()
    .when(active, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
    .on_click((_e, cx) => { cx.stop_propagation(); if (active) fn(cx); }).child(text);
  const where = action === "rename" || danger ? target.path : `In ${destination(target)}`;
  const go = danger ? "Move to Trash" : action === "rename" ? "Rename" : "Create";
  const close = () => { if (!view.busy) closeOverlay(props().overlay); };
  return v_flex().id("files-dialog").track_focus(view.handle).size_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => {
      if (e.key === "escape") { close(); cx.stop_propagation(); }
      else if (e.key === "enter" && !view.input) { submit(view, cx); cx.stop_propagation(); }
    })
    .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child(TITLES[action] ?? "Files"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().id("fd-where").text_size(11.5).text_color(t.dim).truncate().tooltip(where).child(where))
    .when(danger, (el) => el.child(div().text_color(t.muted)
      .child(`Move “${basename(target.path)}” to the Trash?${target.kind === "dir" ? " Everything in this folder goes with it." : ""}`)))
    .when(Boolean(view.input), (el) => el.child(Input.new(view.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground)))
    .when(Boolean(view.error), (el) => el.child(div().text_size(12).text_color(t.ansi1).child(view.error)))
    .child(div().flex_1())
    .child(h_flex().justify_end().gap(8)
      .child(button("fd-cancel", "Cancel", false, !view.busy, close))
      .child(button("fd-ok", view.busy ? "Working…" : go, true, enabled, (cx) => submit(view, cx))));
}

export const renderOverlay = (view) => (view.role === "menu" ? renderMenu(view) : renderDialog(view));
