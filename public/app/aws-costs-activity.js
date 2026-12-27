// Everything that happened in a project's AWS account: what started, stopped and changed size, and the changes CloudTrail
// recorded, the newest first.
import { headTools, itemTools, named } from "./aws-costs-bob.js";
import { accountName, el, nothing, refill } from "./aws-costs-format.js";
import { changeItem, eventItem } from "./aws-costs-panels.js";
import { segmented } from "./automation-trigger.js";
import { makeButton } from "./relay-ui.js";

const clock = (at) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayOf = (at) => new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

/** Items that follow each other on one day, under that day. */
function byDay(items) {
  const days = [];
  for (const item of items) {
    const day = dayOf(item.at);
    if (days.at(-1)?.day !== day) days.push({ day, items: [] });
    days.at(-1).items.push(item);
  }
  return days;
}

function recorded(ctx, event) {
  const { account, name, source, region, actor, from, resources, at } = event, title = `${actor}: ${name}`;
  return eventItem("info", title, [clock(at), source, region, from && `from ${from}`, accountName(account)], resources.join(", "), itemTools(ctx, { title: named("event", title), accounts: [account], about: () => event }));
}

export function createActivity(ctx) {
  let page = 0, asked = 0, shown = [];
  const list = el("div", { testid: "aws-activity" }), none = nothing("Nothing happened yet, as far as was read."), place = el("span");
  const only = segmented("aws-activity-only", [["all", "Everything"], ["change", "Cost changes"], ["event", "CloudTrail"]], () => turn(0));
  const back = makeButton("Newer", "aws-activity-newer", () => turn(page - 1)), next = makeButton("Older", "aws-activity-older", () => turn(page + 1)), pager = el("div", { className: "aws-pager" }, back, place, next);
  const element = el("div", { className: "aws-view" }, el("section", { className: "aws-panel full" }, list, none, pager)), bob = headTools(ctx, { title: "the list of what happened", accounts: [], about: () => shown.map(({ change, event }) => change ?? event) });

  function turn(to) {
    page = to;
    void load();
  }

  function draw({ items, more }) {
    shown = items;
    refill(list, byDay(items).flatMap(({ day, items: happened }) => [el("h3", { className: "aws-day" }, day), el("ul", { className: "aws-events" }, happened.map((item) => item.type === "change" ? changeItem(ctx, item.change, clock) : recorded(ctx, item.event)))]));
    none.hidden = items.length > 0;
    back.disabled = page === 0;
    next.disabled = !more;
    pager.hidden = page === 0 && !more;
    place.textContent = `Page ${page + 1}`;
  }

  async function load() {
    const mine = ++asked;
    element.classList.add("aws-reading");
    const answer = await ctx.ask("activity", { accounts: ctx.picked(), only: only.value() === "all" ? null : only.value(), page });
    if (mine !== asked) return;
    element.classList.remove("aws-reading");
    if (answer) draw(answer);
  }

  return { element, tools: [only.element, bob], show() { page = 0; }, update: () => void load() };
}
