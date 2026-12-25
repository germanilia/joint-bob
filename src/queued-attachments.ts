import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileText, type ImageDescriber } from "./attachment-digest.js";
import type { ExecutorLink } from "./agentcore/executor-link.js";
import type { QueuedPrompt } from "./prompt-queue.js";

/**
 * The stored attachment in the first folder that has it. A conversation's first message can be
 * queued in the project folder before the conversation moves into its new worktree, and a worktree
 * copy can leave out the attachments folder, so the file may still sit in the project folder.
 * fix: "ENOENT … realpath …/worktrees/…/.joint-bob-attachments/…-image.png" (homeserver, 2026-12-08).
 * Undefined when no folder has it any more.
 */
async function storedAttachment(folders: string[], name: string): Promise<string | undefined> {
  for (const folder of folders) {
    try {
      const root = await realpath(path.join(folder, ".joint-bob-attachments"));
      if (root !== path.join(await realpath(folder), ".joint-bob-attachments")) throw new Error("Queued attachment directory is a link");
      const local = await realpath(path.join(root, name));
      if (path.dirname(local) !== root) throw new Error("Queued attachment escapes attachment directory");
      return local;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return undefined;
}

/**
 * Resolves a queued prompt's attachments for the harness. Without a describer the
 * images travel as bytes. With one, each image becomes a description and each
 * text file its contents, so the harness never holds the raw image in its history;
 * the paths stay in the prompt for an agent that needs the original. `folders` are
 * searched in order: the conversation's folder first, then the project folder.
 * An attachment no folder has any more (removed while the prompt waited) is left out and named
 * in the prompt, so the prompt still runs instead of failing at the head of the queue each time.
 * fix: "Prompt queue failed in kiro:… ENOENT … realpath '…/.joint-bob-attachments/…-webhook-payload.txt'" (joint-bob-contigos, 2026-12-25).
 */
export async function queuedAttachments(folders: string[], prompt: QueuedPrompt, describe?: ImageDescriber, link?: Pick<ExecutorLink, "put">) {
  let text = prompt.promptText;
  const localPaths = new Map<string, string>();
  for (const original of prompt.attachmentPaths) {
    if (path.basename(path.dirname(original)) !== ".joint-bob-attachments") throw new Error("Queued attachment path is invalid");
    const local = await storedAttachment(folders, path.basename(original));
    if (!local) {
      text += `\n\n(The attached file ${path.basename(original)} is no longer on this machine; it was removed while this message waited.)`;
      continue;
    }
    localPaths.set(original, local);
    text = text.replaceAll(original, local);
  }
  // The initial AgentCore worktree upload happens before chat saves prompt files.
  if (link && localPaths.size) {
    const paths = [...new Set(localPaths.values())];
    for (const file of paths) {
      if (!(await stat(file)).isFile()) throw new Error("Expected an attachment file");
    }
    await link.put(paths.map(file => ({ local: file, remote: file })));
  }
  const retained = prompt.images.filter((image) => {
    if (!prompt.attachmentPaths.includes(image.path)) throw new Error("Queued image is not a retained attachment");
    return localPaths.has(image.path);
  });
  const images = await Promise.all(retained.map(async (image) => {
    const local = localPaths.get(image.path)!;
    return { type: "image" as const, data: (await readFile(local)).toString("base64"), mimeType: image.mimeType, path: local };
  }));
  if (!describe) return { text, images: images.map(({ type, data, mimeType }) => ({ type, data, mimeType })) };
  const digests: string[] = [];
  for (const image of images) digests.push(`Description of ${image.path} (Joint Bob described it; open the path only if you need more detail):\n${await describe({ data: image.data, mimeType: image.mimeType })}`);
  const imagePaths = new Set(images.map((image) => image.path));
  for (const local of localPaths.values()) {
    if (imagePaths.has(local)) continue;
    const contents = await fileText(local);
    if (contents !== undefined) digests.push(`Contents of ${local}:\n${contents}`);
  }
  return { text: [text, ...digests].join("\n\n"), images: [] };
}
