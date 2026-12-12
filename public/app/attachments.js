import { elements } from "./elements.js";
import { toast } from "./shell.js";
import { state } from "./state.js";

// A picked file over a size or count limit is the person's choice to fix, not a fault to report.
class AttachmentLimitError extends Error {}

/** Shows why picked files were not attached: limits as a warning, read failures as a reported error. */
export function showAttachmentError(error) {
  if (error instanceof AttachmentLimitError) toast(error.message, 8000, "warning");
  else toast.error(error.message);
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(`${reader.result || ""}`);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function resetAttachmentInput() {
  elements.attachmentInput.value = "";
}

/** Chips with preview thumbnails and remove buttons, for any picker that holds attachments. */
export function renderAttachmentChips(container, attachments, removeAttachment) {
  container.replaceChildren();
  for (const attachment of attachments) {
    const chip = document.createElement("div");
    chip.className = "attachment-chip";
    // A picked image already carries its bytes, so the preview costs no request.
    if (attachment.kind === "image" && attachment.data) {
      const preview = document.createElement("img");
      preview.className = "attachment-chip-thumbnail";
      preview.src = `data:${attachment.mimeType};base64,${attachment.data}`;
      preview.alt = "";
      preview.dataset.testid = "attachment-thumbnail";
      chip.append(preview);
    }
    const label = document.createElement("span");
    label.textContent = attachment.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.testid = "attachment-remove-button";
    remove.setAttribute("aria-label", `Remove ${attachment.name}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => removeAttachment(attachment.id));
    chip.append(label, remove);
    container.append(chip);
  }
}

function renderAttachments() {
  renderAttachmentChips(elements.attachmentList, state.attachments, (id) => {
    state.attachments = state.attachments.filter((item) => item.id !== id);
    renderAttachments();
  });
}

/**
 * Reads picked files as attachment records, enforcing the shared size and count limits. `current` is a function that gives
 * what is attached now, read once the files are: a list captured before the read lost whichever of two adds at once (a
 * picked file and a pasted screenshot) finished first, as each replaced the list with its own (2026-12-12).
 */
export async function attachmentsFromFiles(fileList, current) {
  const files = [...fileList];
  const nextAttachments = [];
  for (const file of files) {
    if (file.size > 4 * 1024 * 1024) throw new AttachmentLimitError(`${file.name} is too large. Keep files under 4MB.`);
    const dataUrl = await fileToDataUrl(file);
    const [, data = ""] = dataUrl.split(",", 2);
    const image = file.type.startsWith("image/");
    nextAttachments.push({ id: crypto.randomUUID(), kind: image ? "image" : "file", name: file.name, mimeType: file.type || (image ? "image/png" : "application/octet-stream"), data });
  }
  const attachments = [...current(), ...nextAttachments];
  if (attachments.filter((attachment) => attachment.kind === "image").length > 4) throw new AttachmentLimitError("Attach no more than 4 images.");
  if (attachments.filter((attachment) => attachment.kind === "file").length > 6) throw new AttachmentLimitError("Attach no more than 6 files.");
  return attachments;
}

export async function addAttachments(fileList) {
  if (!fileList.length) return;
  state.attachments = await attachmentsFromFiles(fileList, () => state.attachments);
  renderAttachments();
  resetAttachmentInput();
}

export function clearAttachments() {
  state.attachments = [];
  renderAttachments();
  resetAttachmentInput();
}

elements.attachButton.addEventListener("click", () => elements.attachmentInput.click());
elements.attachmentInput.addEventListener("change", async (event) => {
  try {
    await addAttachments(event.target.files || []);
  } catch (error) {
    showAttachmentError(error);
    resetAttachmentInput();
  }
});
