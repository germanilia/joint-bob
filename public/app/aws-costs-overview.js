// The overview of a project's AWS costs: the panels the project chose, in its order, and the mode in which they are chosen.
import { headTools, named } from "./aws-costs-bob.js";
import { el } from "./aws-costs-format.js";
import { PANELS } from "./aws-costs-panels.js";
import { makeButton } from "./relay-ui.js";

export function createOverview(ctx) {
  const grid = el("div", { className: "aws-grid" }), others = el("div", { className: "aws-chips", testid: "aws-panels-hidden" }), panels = new Map();
  /** The panels while the person arranges them; null otherwise. */
  let draft = null, laidOut = "";
  const widgets = () => draft ?? ctx.costs().settings.widgets;

  const arrange = makeButton("Arrange panels", "aws-arrange", () => change(widgets()));
  const save = makeButton("Save", "aws-arrange-save", () => finish(), "primary compact"), cancel = makeButton("Cancel", "aws-arrange-cancel", () => change(null));
  const bar = el("div", { className: "aws-arrange", hidden: true, testid: "aws-arrange-bar" },
    el("p", {}, "Choose the panels of this page, their order and their width. Everyone who opens this project's costs sees the same."), others, el("div", { className: "aws-actions" }, save, cancel));

  function change(next) {
    draft = next;
    layOut();
  }
  function move(id, step) {
    const next = [...draft], from = next.findIndex((widget) => widget.id === id);
    next.splice(Math.max(0, from + step), 0, ...next.splice(from, 1));
    change(next);
  }
  const turn = (id) => change(draft.map((widget) => widget.id === id ? { id, width: widget.width === "full" ? "half" : "full" } : widget));

  async function finish() {
    save.disabled = true;
    const saved = await ctx.save(() => ({ widgets: draft }));
    save.disabled = false;
    if (saved) change(null);
  }

  /** What a panel's heading has while the panels are arranged. */
  function handles(id, title) {
    const button = (sign, name, label, onClick) => Object.assign(makeButton(sign, `aws-${name}-${id}`, onClick), { title: label, ariaLabel: `${title}: ${label}` });
    return el("div", { className: "aws-panel-tools" }, button("←", "earlier", "Move earlier", () => move(id, -1)), button("→", "later", "Move later", () => move(id, 1)),
      button("↔", "width", "Change the width", () => turn(id)), button("✕", "hide", "Remove from the page", () => change(draft.filter((widget) => widget.id !== id))));
  }

  function panelOf(id) {
    if (!panels.has(id)) {
      const { title, make, about, tune } = PANELS[id], { body, actions, update: fill } = make(ctx), tools = el("div", { className: "aws-panel-tools" }, actions, headTools(ctx, { title: named("panel", title), accounts: [], about: () => about(ctx.costs()), tune })), places = handles(id, title);
      panels.set(id, { fill, tools, places, element: el("section", { className: "aws-panel", testid: `aws-panel-${id}`, attrs: { "aria-label": title } }, el("header", {}, el("h3", {}, title), tools, places), body) });
    }
    return panels.get(id);
  }

  function layOut() {
    const arranging = draft !== null, shown = widgets(), focused = document.activeElement;
    grid.replaceChildren(...shown.map(({ id, width }) => {
      const { element, tools, places } = panelOf(id);
      element.classList.toggle("full", width === "full");
      tools.hidden = arranging;
      places.hidden = !arranging;
      return element;
    }));
    // A panel that moves takes the focus from the button that moved it.
    if (grid.contains(focused)) focused.focus();
    grid.classList.toggle("arranging", arranging);
    bar.hidden = !arranging;
    others.replaceChildren(...Object.keys(PANELS).filter((id) => !shown.some((widget) => widget.id === id)).map((id) => makeButton(`+ ${PANELS[id].title}`, `aws-add-${id}`, () => change([...draft, { id, width: "half" }]))));
    laidOut = JSON.stringify(shown);
    fill();
  }

  function fill() {
    arrange.hidden = draft !== null || !ctx.canChange();
    for (const { id } of widgets()) panels.get(id).fill(ctx.costs());
  }

  return {
    element: el("div", { className: "aws-view" }, bar, grid), tools: [arrange], usesPeriod: true, show() {},
    update: () => JSON.stringify(widgets()) === laidOut ? fill() : layOut(),
  };
}
