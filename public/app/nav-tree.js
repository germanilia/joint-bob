// The "tree" layout (nav-layout.js): the chosen project's conversations sit under its row in the project list. The
// conversations panel itself moves there, so its rows, search and filters stay what they are in every layout.
// No imports: project-list.js calls this while it draws.

const home = document.createComment("chatsPanel lives here outside the project tree");
const treeDrawn = () => document.body.classList.contains("nav-tree");

/** Puts the conversations under the open project's row, or back in the frame when no row of it is listed. */
export function seatConversations() {
  const panel = document.getElementById("chatsPanel");
  if (!home.isConnected) {
    if (!treeDrawn()) return;
    panel.before(home);
  }
  const row = treeDrawn() ? document.querySelector("#projectList .project-card.active")?.closest(".list-row") : null;
  if (row) {
    if (row.nextElementSibling !== panel) row.after(panel);
  } else if (home.nextSibling !== panel) home.after(panel);
}

/**
 * The project list is about to be drawn anew, which takes the conversations out of the page with it. Returns what puts
 * them back, with the conversations' scroll position and the field the person was typing in.
 */
export function holdTreeConversations() {
  if (!treeDrawn()) return () => {};
  const panel = document.getElementById("chatsPanel");
  const sessions = document.getElementById("sessionList");
  const focused = panel.contains(document.activeElement) ? document.activeElement : null;
  const scroll = sessions.scrollTop;
  home.after(panel);
  return () => {
    seatConversations();
    sessions.scrollTop = scroll;
    focused?.focus({ preventScroll: true });
  };
}
