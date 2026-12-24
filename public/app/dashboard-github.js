import { api } from "./api.js";
import { projectGitUrl } from "./project-git-url.js";
import { state } from "./state.js";
import { renderMarkdown } from "../markdown.js";

// An approved project frame can request a reader, never a write or a response.
// Project, account, GitHub content and composer all stay in the signed-in app.
const projects = new WeakMap();
export function bindDashboardGitHub(frame, dashboard) {
  if (dashboard.approved && dashboard.entity.kind === "project") projects.set(frame, dashboard.entity.id);
  else projects.delete(frame);
}

window.addEventListener("message", (event) => {
  if (event.origin !== "null" || event.data?.type !== "dashboard-open-github") return;
  const frame = document.activeElement;
  const projectId = projects.get(frame);
  if (!projectId || frame.contentWindow !== event.source || !frame.closest("dialog[open]") || !navigator.userActivation.isActive) return;
  const url = event.data.url;
  if (typeof url !== "string" || url.length > 512) return;
  const match = /^https:\/\/github\.com\/([\w-]+\/(?!\.{1,2}\/)[\w.-]+)\/(pull|issues)\/([1-9]\d*)$/.exec(url);
  if (!match || !Number.isSafeInteger(Number(match[3]))) return;
  openThread(projectId, { url, repo: match[1], op: match[2] === "pull" ? "pull" : "issue", id: Number(match[3]) });
});

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(label, onClick, style = "ghost compact") {
  const node = el("button", style, label);
  node.type = "button";
  node.onclick = onClick;
  return node;
}

function markdown(text) {
  const body = el("div", "thread-markdown");
  body.dir = "auto";
  renderMarkdown(body, text.replace(/<!--\s*jb:[^>]*-->/gi, "").trim());
  return body;
}

function questionFor(item, comments) {
  const heading = /^(?:#{1,6} )?\*{0,2}(?:decision needed|question|options)\b/im;
  const index = comments.findLastIndex(({ body }) => body && !body.trimStart().startsWith("Decision from ") &&
    (body.includes("<!-- jb:question -->") || heading.test(body) || body.includes("**A)")));
  const answered = comments.slice(index + 1).some(({ body, user }) => body &&
    (body.trimStart().startsWith("Decision from ") || (user?.type !== "Bot" && !body.includes("<!-- jb:"))));
  const text = index >= 0 ? comments[index].body : item.body;
  return { text, index, answered };
}

function questionBox(text, draft) {
  const box = el("section", "thread-question");
  box.append(el("h3", "", "Decision needed"), markdown(text));
  const choices = el("div", "thread-actions");
  const letters = new Set(Array.from(text.matchAll(/(?:^|\s)\*{0,2}([A-Z])[:)]/gm), match => match[1]));
  for (const letter of letters) {
    const option = button(letter, () => {
      draft.value = letter;
      draft.dispatchEvent(new Event("input"));
      draft.focus();
    });
    draft.addEventListener("input", () => {
      option.setAttribute("aria-pressed", String(draft.value === letter));
      option.disabled = Boolean(draft.value.trim()) && !letters.has(draft.value);
    });
    choices.append(option);
  }
  if (choices.childElementCount) box.append(choices);
  return box;
}

function entry(comment, label) {
  const box = el("article", "thread-entry");
  const time = comment.submitted_at || comment.created_at;
  const author = comment.user?.login ?? "Deleted user";
  box.append(el("strong", "", [label, author, time && new Date(time).toLocaleString()].filter(Boolean).join(" · ")));
  if (comment.body) box.append(markdown(comment.body));
  return box;
}

function changes(detail) {
  const box = el("details", "thread-files");
  box.append(el("summary", "", "Files changed · " + detail.pull.changed_files));
  for (const file of detail.files) {
    const row = el("details");
    row.append(el("summary", "", file.filename + "  +" + file.additions + "  −" + file.deletions));
    row.addEventListener("toggle", () => {
      if (row.open && !row.querySelector("pre")) row.append(el("pre", "", file.patch || "No diff available on GitHub."));
    });
    box.append(row);
  }
  return box;
}

function showDiscussion(content, item, detail, skip) {
  const type = detail.pull ? "Pull request" : "Issue";
  const info = [type, item.merged ? "Merged" : item.state, item.user?.login, ...item.labels.map(l => l.name)];
  if (detail.pull) info.push(item.head.ref, "+" + item.additions + " −" + item.deletions);
  const meta = el("div", "thread-meta thread-actions");
  meta.append(el("span", "", info.filter(Boolean).join(" · ")));
  if (detail.pull && item.state === "open" && !item.merged) {
    const closePR = el("a", "thread-close-pr", "Close PR on GitHub ↗");
    closePR.href = item.html_url + "#issue-comment-box";
    closePR.target = "_blank";
    closePR.rel = "noopener noreferrer";
    closePR.title = "Opens a new tab. Choose Close pull request on GitHub to finish.";
    meta.append(closePR);
  }
  content.prepend(meta);
  if (skip !== -1) content.append(el("h3", "", "Description"), markdown(item.body || "No description."));
  if (detail.pull) {
    const reviews = detail.reviews.filter(r => r.state !== "PENDING").reverse();
    if (reviews.length) {
      content.append(el("h3", "", "Latest review"), entry(reviews[0], reviews[0].state.replaceAll("_", " ")));
      if (reviews.length > 1) {
        const previous = el("details");
        previous.append(el("summary", "", "Earlier reviews · " + (reviews.length - 1)));
        for (const review of reviews.slice(1)) previous.append(entry(review, review.state.replaceAll("_", " ")));
        content.append(previous);
      }
    }
    content.append(changes(detail));
    for (const note of detail.inline) content.append(entry(note, note.path));
  }
  const discussion = detail.comments.filter((_, index) => index !== skip);
  if (discussion.length) content.append(el("h3", "", "Discussion · " + discussion.length));
  for (const comment of discussion) content.append(entry(comment));
  if (detail.pull ? Object.values(detail.truncated).some(Boolean) : detail.truncated) {
    content.append(el("p", "dashboard-note", "Some items were omitted. Open GitHub for the full thread."));
  }
}

function composer(view, item, detail, decision, draft) {
  const { sender, footer, close, content, path } = view;
  const label = decision ? "Your answer" : "Your comment";
  draft.placeholder = label;
  draft.setAttribute("aria-label", label);
  const note = el("div", "thread-meta", decision ? "Your GitHub reply will start with “Decision from " + state.username + "”." : "Posts a comment on GitHub.");
  note.setAttribute("role", "status");
  const actions = el("div", "thread-actions");
  const send = button(decision ? "Send answer" : "Send comment", submit, "primary compact");
  const enable = () => { send.disabled = !draft.value.trim() || !sender.value; };
  draft.addEventListener("input", enable);
  actions.append(note, send);
  footer.replaceChildren(draft, actions);
  enable();

  async function submit() {
    if (send.disabled) return;
    send.disabled = sender.disabled = close.disabled = true;
    draft.readOnly = true;
    note.textContent = "Sending…";
    const body = { action: "reply", number: item.number, body: draft.value.trim(), url: item.html_url,
      updated: item.updated_at, comments: item.comments, head: detail.pull ? item.head.sha : null, decision };
    try {
      const posted = await api(path(), { method: "POST", body: JSON.stringify(body), quietStatuses: [409] });
      note.textContent = "Posted on GitHub by " + posted.user.login;
      footer.replaceChildren(note);
      content.append(entry(posted, "Your reply"));
      content.scrollTop = content.scrollHeight;
    } catch (error) {
      note.className = "dashboard-error";
      note.textContent = error.message;
      draft.readOnly = false;
      draft.removeEventListener("input", enable);
      sender.disabled = false;
      send.replaceWith(button("Reload discussion", view.load));
    } finally {
      close.disabled = false;
    }
  }
}

function renderThread(view, detail, target, draft) {
  const item = detail[target.op];
  if (item.number !== target.id || item.html_url.toLowerCase() !== target.url.toLowerCase()) {
    throw Error("This project's GitHub repository does not match the dashboard link.");
  }
  view.title.textContent = item.title;
  const { content, footer } = view;
  content.replaceChildren();
  const decision = item.labels.some(label => label.name === "needs-decision");
  const question = decision ? questionFor(item, detail.comments) : null;
  const open = item.state === "open" && !item.locked;
  const complete = detail.pull ? !detail.truncated.comments : !detail.truncated;
  const showQuestion = question && question.text && !question.answered && open && complete;
  if (showQuestion) content.append(questionBox(question.text, draft));
  showDiscussion(content, item, detail, showQuestion ? question.index : null);
  if (!open) footer.textContent = "This discussion is " + (item.locked ? "locked." : "closed.");
  else if (!complete) footer.textContent = "Open GitHub to read the remaining comments before replying.";
  else if (question && question.answered) footer.textContent = "Already answered. The latest response is in the discussion.";
  else if (view.sender.options.length === 1) footer.textContent = "Connect a GitHub account for this project in Secrets to reply.";
  else composer(view, item, detail, decision, draft);
}

function openThread(projectId, target) {
  const dialog = el("dialog", "dashboard-thread");
  dialog.dataset.testid = "dashboard-github";
  dialog.setAttribute("aria-label", "GitHub discussion");
  const card = el("div", "dialog-card dialog-scroll-layout");
  const header = el("header", "thread-actions");
  const link = el("a", "", target.repo + " #" + target.id + " ↗");
  link.href = target.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const sender = el("select");
  sender.setAttribute("aria-label", "GitHub account");
  const close = button("Close", () => dialog.close());
  header.append(link, sender, close);
  const title = el("h2", "", "Loading from GitHub…");
  const content = el("div", "dialog-body");
  const footer = el("footer");
  let draftText = "";
  card.append(header, title, content, footer);
  dialog.append(card);
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("cancel", event => { if (close.disabled) event.preventDefault(); });
  dialog.showModal();

  const path = (params = {}) => projectGitUrl({ projectId }, "github", { ...params, accountId: sender.value });
  const view = { content, footer, sender, title, close, path, load };
  sender.onchange = load;
  async function load() {
    sender.disabled = true;
    footer.replaceChildren();
    content.replaceChildren(el("div", "thread-meta", "Loading…"));
    try {
      if (!sender.options.length) {
        const { accounts } = await api(path({ op: "accounts" }));
        sender.add(new Option(accounts.length ? "Choose GitHub account" : "No GitHub account", ""));
        for (const account of accounts) sender.add(new Option(account.label, account.id));
        if (accounts.length === 1) sender.selectedIndex = 1;
      }
      const detail = await api(path({ op: target.op, id: target.id }));
      const draft = el("textarea");
      draft.dir = "auto";
      draft.rows = 3;
      draft.maxLength = 65000;
      draft.value = draftText;
      draft.addEventListener("input", () => { draftText = draft.value; });
      renderThread(view, detail, target, draft);
      draft.dispatchEvent(new Event("input"));
    } catch (error) {
      title.textContent = "Cannot load discussion";
      content.replaceChildren(el("div", "dashboard-error", error.message), button("Try again", load));
    } finally {
      sender.disabled = false;
    }
  }
  void load();
}
