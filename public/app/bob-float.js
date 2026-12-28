// Contextual Ask Bob actions open a floating chat: drag its head to move it, its corner to resize it.
// Bob's floating button (FAB) can also be dragged anywhere on screen or dropped onto the bottom trash zone to hide it.
// Positions and visibility are kept in this browser. Styles: public/native.css.
import { isMacPlatform } from "../keymap.js";
import { toast } from "./shell.js";

const BOX_KEY = "jointBobFloatBox";
const FAB_POS_KEY = "jointBobFabPos";
const FAB_HIDDEN_KEY = "jointBobFabHidden";
const MARGIN = 8;
const DRAG_THRESHOLD = 6;
const DEFAULT_BOX = { w: 440, h: 640 };
const MIN_BOX = { w: 340, h: 380 };

const parse = (text) => {
  try { return JSON.parse(text); } catch { return null; }
};
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

export function isBobFabHidden() {
  return localStorage.getItem(FAB_HIDDEN_KEY) === "1";
}

/** Restores Bob's floating button (and resets it to its default corner) after being dragged to trash. */
export function restoreBobFab() {
  const wasHidden = isBobFabHidden();
  localStorage.removeItem(FAB_HIDDEN_KEY);
  localStorage.removeItem(FAB_POS_KEY);
  document.body.classList.remove("bob-fab-hidden");
  window.dispatchEvent(new CustomEvent("bob-fab-restored"));
  toast(wasHidden ? "Bob button restored" : "Bob button position reset");
}

/** Makes Bob's floating button movable anywhere on screen, with a bottom trash zone to hide it. */
export function initFloatingFab({ fab, layer = () => document.body }) {
  const body = document.body;
  let suppressClick = false;

  const trash = document.createElement("div");
  trash.className = "bob-fab-trash";
  trash.dataset.testid = "bob-fab-trash";
  trash.setAttribute("aria-hidden", "true");
  trash.hidden = true;
  trash.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 11v6M14 11v6"/></svg><span>Drop to hide</span>`;

  function applyPos(pos) {
    if (!pos || typeof pos.x !== "number" || typeof pos.y !== "number") {
      for (const prop of ["left", "top", "right", "bottom"]) fab.style.removeProperty(prop);
      return;
    }
    const w = fab.offsetWidth || 56;
    const h = fab.offsetHeight || 56;
    fab.style.left = `${clamp(pos.x, MARGIN, innerWidth - w - MARGIN)}px`;
    fab.style.top = `${clamp(pos.y, MARGIN, innerHeight - h - MARGIN)}px`;
    fab.style.right = "auto";
    fab.style.bottom = "auto";
  }

  function syncFab() {
    body.classList.toggle("bob-fab-hidden", isBobFabHidden());
    applyPos(parse(localStorage.getItem(FAB_POS_KEY)));
  }

  function overTrash(clientX, clientY) {
    if (trash.hidden) return false;
    const rect = trash.getBoundingClientRect();
    const pad = 18;
    return clientX >= rect.left - pad && clientX <= rect.right + pad && clientY >= rect.top - pad && clientY <= rect.bottom + pad;
  }

  fab.addEventListener("click", (event) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.stopImmediatePropagation();
    event.preventDefault();
  }, { capture: true });

  fab.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const pointerId = event.pointerId;
    const rect = fab.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    let dragging = false;

    const move = (moved) => {
      if (moved.pointerId !== pointerId) return;
      const dx = moved.clientX - start.x;
      const dy = moved.clientY - start.y;
      if (!dragging) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        dragging = true;
        if (fab.setPointerCapture) fab.setPointerCapture(pointerId);
        fab.classList.add("dragging");
        const host = layer();
        if (trash.parentElement !== host) host.append(trash);
        trash.hidden = false;
      }
      applyPos({ x: start.left + dx, y: start.top + dy });
      const hit = overTrash(moved.clientX, moved.clientY);
      trash.classList.toggle("over", hit);
      fab.classList.toggle("over-trash", hit);
    };

    const done = (ended) => {
      if (ended.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      if (dragging && fab.hasPointerCapture?.(pointerId)) fab.releasePointerCapture(pointerId);
      if (!dragging) return;
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      const droppedInTrash = ended.type === "pointerup" && overTrash(ended.clientX, ended.clientY);
      fab.classList.remove("dragging", "over-trash");
      trash.classList.remove("over");
      trash.hidden = true;
      if (droppedInTrash) {
        localStorage.setItem(FAB_HIDDEN_KEY, "1");
        body.classList.add("bob-fab-hidden");
        const shortcut = isMacPlatform() ? "Cmd+K" : "Ctrl+K";
        toast(`Bob button hidden. Press ${shortcut} and type "Master Bob" to bring it back.`);
      } else {
        const finalRect = fab.getBoundingClientRect();
        localStorage.setItem(FAB_POS_KEY, JSON.stringify({ x: Math.round(finalRect.left), y: Math.round(finalRect.top) }));
      }
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  });

  window.addEventListener("resize", () => {
    const saved = parse(localStorage.getItem(FAB_POS_KEY));
    if (saved) applyPos(saved);
  });
  window.addEventListener("bob-fab-restored", syncFab);
  syncFab();
  return { sync: syncFab };
}

/** `chat` is Bob's chat. */
export function initFloatingChat({ chat }) {
  const body = document.body;
  const floating = () => body.classList.contains("bob-floating");
  let placed = false;

  /* ---------- the window ---------- */

  function setBox({ x, y, w, h }) {
    const width = clamp(w, MIN_BOX.w, innerWidth - 2 * MARGIN);
    const height = clamp(h, MIN_BOX.h, innerHeight - 2 * MARGIN);
    chat.style.width = `${width}px`;
    chat.style.height = `${height}px`;
    chat.style.left = `${clamp(x, MARGIN, innerWidth - width - MARGIN)}px`;
    chat.style.top = `${clamp(y, MARGIN, innerHeight - height - MARGIN)}px`;
  }
  const currentBox = () => {
    const rect = chat.getBoundingClientRect();
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  };
  /** The room the window takes while it keeps to the right side of the screen. A page can leave it free, as the Control panel does. */
  function tellRoom() {
    const room = floating() && chat.offsetLeft > innerWidth * 0.6 ? `${innerWidth - chat.offsetLeft}px` : "0px";
    if (body.style.getPropertyValue("--bob-room") === room) return;
    window.dispatchEvent(new CustomEvent("bob-room-changes"));
    body.style.setProperty("--bob-room", room);
  }
  function saveBox() {
    localStorage.setItem(BOX_KEY, JSON.stringify(currentBox()));
    tellRoom();
  }

  /** Opening: where it was left, else at the bottom right, over his button; closing clears the window's own sizes. */
  function sync() {
    if (!floating()) {
      placed = false;
      for (const property of ["width", "height", "left", "top"]) chat.style.removeProperty(property);
      tellRoom();
      return;
    }
    if (placed) return;
    placed = true;
    const saved = parse(localStorage.getItem(BOX_KEY));
    const h = saved?.h ?? DEFAULT_BOX.h;
    setBox({ x: saved?.x ?? innerWidth - DEFAULT_BOX.w - 24, y: saved?.y ?? innerHeight - h - 24, w: saved?.w ?? DEFAULT_BOX.w, h });
    tellRoom();
  }

  chat.querySelector(".control-chat-head").addEventListener("pointerdown", (event) => {
    if (!floating() || event.button !== 0 || event.target.closest("button, a, input, select, textarea")) return;
    const head = event.currentTarget;
    const start = { x: event.clientX, y: event.clientY, box: currentBox() };
    head.setPointerCapture(event.pointerId);
    head.classList.add("dragging");
    const move = (moved) => setBox({ ...start.box, x: start.box.x + moved.clientX - start.x, y: start.box.y + moved.clientY - start.y });
    const done = () => {
      head.classList.remove("dragging");
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", done);
      saveBox();
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", done);
  });
  // The corner's own resize (CSS `resize`) writes width and height; the size is kept when it stops changing.
  let resizing = null;
  new ResizeObserver(() => {
    if (!floating() || !placed) return;
    clearTimeout(resizing);
    resizing = setTimeout(() => { if (floating()) saveBox(); }, 300);
  }).observe(chat);

  window.addEventListener("resize", () => {
    if (!floating() || !placed) return;
    setBox(currentBox());
    tellRoom();
  });
  return { sync };
}
