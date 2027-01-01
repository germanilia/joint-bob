import { elements } from "./elements.js";
import { menuIcon } from "./icons.js";
import { state } from "./state.js";

/**
 * One shared menu serves every row: building a popup per row would clip it inside the
 * list's own scroll box. `popover` puts it in the top layer and handles Escape and
 * click-outside for us, so this only has to place it.
 */
export function openRowMenu(anchor, items, anchorSelector = null, heading = null) {
  const menu = elements.rowMenu;
  state.rowMenuAnchor = anchor;
  state.rowMenuAnchorSelector = anchorSelector;
  const entryFor = (item) => {
    const entry = document.createElement("button");
    entry.type = "button";
    entry.className = item.danger ? "danger" : "";
    const label = document.createElement("span");
    label.textContent = item.label;
    entry.append(menuIcon(item.icon), label);
    entry.disabled = Boolean(item.disabled);
    if (item.pressed !== undefined) entry.setAttribute("aria-pressed", String(item.pressed));
    if (item.title) entry.title = item.title;
    entry.dataset.testid = item.testid;
    entry.addEventListener("click", () => {
      menu.hidePopover();
      item.onSelect();
    });
    return entry;
  };
  // An item with `pairNext` shares its row with the item after it (Mark reviewed beside Mark done): the row is split in two.
  // A hairline stands wherever the items' `group` changes.
  const rows = [];
  for (let index = 0; index < items.length; index += 1) {
    const startsGroup = index > 0 && items[index].group !== items[index - 1].group;
    let row;
    if (!items[index].pairNext || index + 1 >= items.length) row = entryFor(items[index]);
    else {
      row = document.createElement("div");
      row.className = "row-menu-pair";
      row.append(entryFor(items[index]), entryFor(items[index + 1]));
      index += 1;
    }
    if (startsGroup) row.classList.add("group-start");
    rows.push(row);
  }
  // On a phone the menu is a sheet away from the row that opened it, so it says what it acts on.
  if (heading) {
    const title = document.createElement("p");
    title.className = "row-menu-heading";
    title.dataset.testid = "row-menu-heading";
    title.textContent = heading;
    rows.unshift(title);
  }
  menu.replaceChildren(...rows);
  // togglePopover, not showPopover: a menu can now survive a background refresh,
  // so the same button may be clicked again while it is still open.
  menu.togglePopover(true);
  placeRowMenu(anchor);
  menu.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
}

/**
 * Background refreshes replace whole rows while a menu is open. Closing the menu
 * on every refresh made it unusable on a running conversation, whose transcript writes
 * trigger a sessions refresh about once a second. The menu is re-pointed at the
 * fresh row instead, and only closes when that row is really gone.
 */
export function refreshRowMenuAnchor() {
  if (!elements.rowMenu.matches(":popover-open")) return;
  if (state.rowMenuAnchor.isConnected) {
    placeRowMenu(state.rowMenuAnchor);
    return;
  }
  const replacement = state.rowMenuAnchorSelector ? document.querySelector(state.rowMenuAnchorSelector) : null;
  if (!replacement) {
    elements.rowMenu.togglePopover(false);
    return;
  }
  state.rowMenuAnchor = replacement;
  placeRowMenu(replacement);
}

/** Anchor positioning is not in every browser yet, so the coordinates are measured here. */
function placeRowMenu(anchor) {
  const menu = elements.rowMenu;
  const button = anchor.getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  let left = Math.min(Math.max(8, button.right - width), innerWidth - width - 8);
  const below = button.bottom + 6;
  const above = button.top - height - 6;
  let top = below + height > innerHeight - 8 ? above : below;
  // Too tall for both sides of the button (a long menu in a short window): it goes beside the button's column, so it
  // never lies over the row's own pin or its neighbours' controls.
  if (top < 8) {
    left = button.right + 8 + width <= innerWidth - 8 ? button.right + 8 : Math.max(8, button.left - width - 8);
    top = Math.min(Math.max(8, button.top), Math.max(8, innerHeight - height - 8));
  }
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

export function pinButton({ pinned, label, testid, onToggle }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `ghost icon-button row-action-button pin-button${pinned ? " pinned" : ""}`;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(pinned));
  button.title = label;
  button.textContent = "\u{1F4CC}";
  button.dataset.testid = testid;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onToggle();
  });
  return button;
}
