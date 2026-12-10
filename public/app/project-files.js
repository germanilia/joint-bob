import { renderMarkdown } from "../markdown.js";
import { api } from "./api.js";
import { elements } from "./elements.js";
import { confirmAction, toast } from "./shell.js";
import { state } from "./state.js";
import { activeChatSession } from "./terminal.js";

window.CodeMirror.modeURL = "/vendor/codemirror/mode/%N/%N.js";
const fileEditor = window.CodeMirror.fromTextArea(elements.fileEditorTextarea, { keyMap: "vim", lineNumbers: true, lineWrapping: false });
fileEditor.getInputField().dataset.testid = "file-editor-input";
// vim.js signals this with the mode object alone - there is no editor argument.
fileEditor.on("vim-mode-change", (mode) => {
  elements.fileEditorMode.textContent = ({ normal: "Normal", insert: "Insert", replace: "Replace", visual: "Visual" })[mode.mode] || "";
});

export function projectFileUrl(filePath, download = false) {
  if (!state.activeProjectId || !filePath) return null;
  const url = projectFileApiUrl("file", filePath);
  if (download) url.searchParams.set("download", "1");
  return `${url.pathname}${url.search}`;
}

function projectFileApiUrl(route, filePath) {
  const url = new URL(`/api/projects/${encodeURIComponent(state.activeProjectId)}/${route}`, location.origin);
  url.searchParams.set("path", filePath);
  if (state.activeNodeId) url.searchParams.set("nodeId", state.activeNodeId);
  return url;
}

// A conversation in a worktree names files relative to it; the worktree can hold files the project folder lacks.
function projectFileResolutionUrl(filePath) {
  const url = projectFileApiUrl("file-resolution", filePath);
  const worktreeId = activeChatSession()?.worktree?.id;
  if (worktreeId) url.searchParams.set("worktreeId", worktreeId);
  return `${url.pathname}${url.search}`;
}

function resetFileEditor() {
  state.fileEditor = { requestedPath: null, path: null, viewUrl: null, downloadUrl: null, contentUrl: null, version: null, original: "", loading: false, saving: false, markdown: false, preview: false, readOnly: false };
  elements.fileActionView.hidden = false;
  elements.fileBinaryView.hidden = true;
  elements.fileVideoPreview.pause();
  elements.fileVideoPreview.removeAttribute("src");
  elements.fileVideoPreview.load();
  elements.fileVideoPreview.hidden = true;
  elements.fileVideoStatus.textContent = "";
  elements.fileImagePreview.removeAttribute("src");
  elements.fileDocumentPreview.removeAttribute("src");
  elements.fileImagePreview.hidden = true;
  elements.fileDocumentPreview.hidden = true;
  elements.fileEditorView.hidden = true;
  fileEditor.setValue("");
  fileEditor.setOption("mode", null);
  applyFileEditorView(false, false);
  elements.fileActionStatus.textContent = "";
  elements.fileEditorStatus.textContent = "";
  elements.fileActionDownloadLink.removeAttribute("href");
  elements.fileActionDownloadLink.setAttribute("aria-disabled", "true");
  elements.fileActionBrowserLink.removeAttribute("href");
  elements.fileActionBrowserLink.hidden = true;
  elements.fileActionViewButton.disabled = true;
  elements.fileActionEditButton.disabled = true;
}

export async function openFileAction(path) {
  if (!state.activeProjectId || !path) return;
  resetFileEditor();
  state.fileEditor.requestedPath = path;
  elements.fileActionPath.textContent = path;
  elements.fileActionDialog.showModal();
  elements.fileActionStatus.textContent = "Finding file...";
  try {
    const body = await api(projectFileResolutionUrl(path), { quietStatuses: [404, 503] });
    if (!elements.fileActionDialog.open || state.fileEditor.requestedPath !== path) return;
    Object.assign(state.fileEditor, { path: body.path, viewUrl: body.viewUrl, downloadUrl: body.downloadUrl, contentUrl: body.contentUrl });
    elements.fileActionPath.textContent = body.path;
    elements.fileActionDownloadLink.href = body.downloadUrl;
    elements.fileActionDownloadLink.removeAttribute("aria-disabled");
    if (body.browserUrl && /\.html?$/i.test(body.path)) {
      elements.fileActionBrowserLink.href = body.browserUrl;
      elements.fileActionBrowserLink.hidden = false;
    }
    elements.fileActionViewButton.disabled = false;
    elements.fileActionEditButton.disabled = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|pdf|docx?|mp4|m4v|webm|ogv|mov)$/i.test(body.path);
    elements.fileActionStatus.textContent = "";
  } catch (error) {
    if (!elements.fileActionDialog.open || state.fileEditor.requestedPath !== path) return;
    // A link to a file that is gone (deleted, or in a worktree removed after its run) is an answer, shown in place,
    // and so is a 503 from a machine that is away for now.
    if (error.status === 404 || error.status === 503) { elements.fileActionStatus.textContent = error.cause.message; return; }
    toast.error(error.message);
    elements.fileActionStatus.textContent = error.message;
  }
}

// The Activity panel's AGENTS.md files open in this same editor. They come from their own endpoints,
// which can create the file, and saving one needs no persisted conversation.
document.addEventListener("open-instructions-editor", (event) => {
  const { title, contentUrl, readOnly } = event.detail;
  resetFileEditor();
  Object.assign(state.fileEditor, { path: title, contentUrl, instructions: true });
  elements.fileActionPath.textContent = title;
  elements.fileActionDialog.showModal();
  void openProjectFile(readOnly);
});

function applyFileEditorView(markdown, preview) {
  const { readOnly, instructions } = state.fileEditor;
  const previewOnly = markdown && readOnly;
  const showPreview = markdown && (readOnly || preview);
  Object.assign(state.fileEditor, { markdown, preview: showPreview });
  fileEditor.setOption("readOnly", readOnly);
  fileEditor.setOption("lineWrapping", markdown);
  fileEditor.setOption("lineNumbers", true);
  const source = fileEditor.getWrapperElement();
  source.classList.toggle("file-editor-markdown", markdown);
  source.hidden = previewOnly;
  elements.fileEditorLabel.hidden = previewOnly;
  elements.fileEditorEditButton.hidden = !previewOnly || !!instructions;
  elements.fileEditorSaveButton.hidden = readOnly;
  elements.fileEditorCancelButton.textContent = previewOnly ? "Close" : "Cancel";
  elements.fileEditorPreviewButton.hidden = !markdown || readOnly;
  elements.fileEditorPreviewButton.textContent = showPreview ? "Hide preview" : "Preview";
  elements.fileEditorPreviewButton.setAttribute("aria-pressed", String(showPreview));
  elements.fileEditorPreview.hidden = !showPreview;
  if (showPreview) renderMarkdown(elements.fileEditorPreview, fileEditor.getValue());
}

// View locks the buffer. Markdown uses only the rendered pane until the person enters Edit.
async function openProjectFile(readOnly) {
  const { contentUrl, viewUrl, path } = state.fileEditor;
  if (!contentUrl) return;
  if (readOnly && /\.(?:mp4|m4v|webm|ogv|mov)$/i.test(path)) {
    elements.fileVideoPreview.src = viewUrl;
    elements.fileVideoPreview.hidden = false;
    elements.fileActionView.hidden = true;
    elements.fileBinaryView.hidden = false;
    return;
  }
  if (readOnly && /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|pdf|docx?)$/i.test(path)) {
    const image = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path);
    elements.fileImagePreview.hidden = !image;
    elements.fileDocumentPreview.hidden = image;
    if (image) { elements.fileImagePreview.alt = path; elements.fileImagePreview.src = viewUrl; }
    else elements.fileDocumentPreview.src = viewUrl;
    elements.fileActionView.hidden = true;
    elements.fileBinaryView.hidden = false;
    return;
  }
  state.fileEditor.loading = true;
  state.fileEditor.readOnly = readOnly;
  elements.fileActionViewButton.disabled = true;
  elements.fileActionEditButton.disabled = true;
  elements.fileEditorStatus.textContent = "Loading…";
  try {
    const body = await api(contentUrl);
    Object.assign(state.fileEditor, { path: body.path, version: body.version, original: body.content });
    fileEditor.setValue(body.content);
    const filename = body.path.split(/[\\/]/).pop();
    const spec = window.CodeMirror.findModeByFileName(filename);
    // Markdown wraps long lines and highlights its own syntax; the buffer stays plain text
    // and the Preview toggle is what shows the rendered document.
    const markdown = spec?.mode === "markdown" || spec?.mode === "gfm";
    fileEditor.setOption("mode", markdown ? { name: spec.mode, highlightFormatting: true } : spec?.mime ?? spec?.mode ?? null);
    applyFileEditorView(markdown, false);
    if (spec) window.CodeMirror.autoLoadMode(fileEditor, spec.mode);
    elements.fileActionView.hidden = true;
    elements.fileEditorView.hidden = false;
    elements.fileEditorStatus.textContent = "";
    if (markdown && readOnly) elements.fileEditorPreview.focus();
    else requestAnimationFrame(() => { fileEditor.refresh(); fileEditor.focus(); });
  } catch (error) { toast.error(error.message); elements.fileEditorStatus.textContent = error.message; }
  finally { state.fileEditor.loading = false; elements.fileActionViewButton.disabled = false; elements.fileActionEditButton.disabled = false; }
}

async function attemptCloseFileEditor() {
  if (state.fileEditor.saving) return;
  if (!elements.fileEditorView.hidden && fileEditor.getValue() !== state.fileEditor.original) {
    const discard = await confirmAction({
      eyebrow: "Unsaved changes",
      title: "Discard unsaved changes?",
      message: "The edits you made to this file are lost.",
      confirmLabel: "Discard changes",
      destructive: true,
    });
    if (!discard) return;
  }
  elements.fileActionDialog.close();
  resetFileEditor();
}

async function saveProjectFile(closeAfterSave = true) {
  if (state.fileEditor.saving || state.fileEditor.readOnly) return;
  const { contentUrl, version, instructions } = state.fileEditor;
  if (!contentUrl || !version) return;
  const session = activeChatSession();
  if (!instructions && !session?.id) { toast("Open a persisted conversation before editing files"); return; }
  const content = fileEditor.getValue();
  state.fileEditor.saving = true;
  elements.fileEditorSaveButton.disabled = true;
  try {
    // A project file is saved for the conversation that owns it; the instruction files belong to no conversation.
    const payload = instructions ? { content, version } : { content, version, sessionId: session.id };
    const body = await api(contentUrl, { method: "PUT", body: JSON.stringify(payload) });
    Object.assign(state.fileEditor, { path: body.path, version: body.version, original: content });
    if (instructions) document.dispatchEvent(new Event("instructions-saved"));
    if (closeAfterSave) {
      elements.fileActionDialog.close();
      resetFileEditor();
      toast("File saved");
    } else elements.fileEditorStatus.textContent = "Saved";
  } catch (error) { toast.error(error.message); }
  finally { state.fileEditor.saving = false; elements.fileEditorSaveButton.disabled = false; }
}

elements.fileEditorEditButton.addEventListener("click", () => {
  state.fileEditor.readOnly = false;
  applyFileEditorView(true, false);
  fileEditor.refresh();
  fileEditor.focus();
});

elements.fileEditorPreviewButton.addEventListener("click", () => {
  applyFileEditorView(true, !state.fileEditor.preview);
  fileEditor.refresh();
  fileEditor.focus();
});

// Re-rendering on every keystroke rebuilds the whole document, so the preview lags a beat
// behind the buffer rather than fighting it.
let previewTimer;
fileEditor.on("changes", () => {
  if (!state.fileEditor.preview) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => renderMarkdown(elements.fileEditorPreview, fileEditor.getValue()), 120);
});

window.CodeMirror.commands.save = () => { void saveProjectFile(false); };
elements.fileActionViewButton.addEventListener("click", () => openProjectFile(true));
elements.fileActionEditButton.addEventListener("click", () => openProjectFile(false));
elements.fileActionCancelButton.addEventListener("click", attemptCloseFileEditor);
elements.fileEditorSaveButton.addEventListener("click", () => saveProjectFile());
elements.fileEditorCancelButton.addEventListener("click", attemptCloseFileEditor);
elements.fileBinaryCloseButton.addEventListener("click", attemptCloseFileEditor);
elements.fileVideoPreview.addEventListener("error", () => {
  elements.fileVideoStatus.textContent = "Cannot play this video. The file may be damaged or use a format this browser does not support. Download it to play in another app.";
});
elements.fileActionDialog.addEventListener("cancel", (event) => { event.preventDefault(); attemptCloseFileEditor(); });
for (const link of [elements.fileActionDownloadLink, elements.fileActionBrowserLink]) {
  link.addEventListener("click", () => setTimeout(() => {
    elements.fileActionDialog.close();
    resetFileEditor();
  }));
}
