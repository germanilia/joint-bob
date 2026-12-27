import type { BobAction } from "./bob-store.js";

export interface BobConversationLink {
  projectId: string;
  conversationId: string;
  title: string;
}

export interface BobStartConversationRequest {
  projectId: string;
  projectName: string;
  brief: string;
}

/** Only server-supplied, accessible conversations can become navigation actions. */
export function bobConversationLinks(answer: string, conversations: BobConversationLink[]): { text: string; actions: BobAction[] } {
  const actions: BobAction[] = [];
  const used = new Set<number>();
  const text = answer.replace(/\[\[conversation:(\d+)\]\]/g, (_, value: string) => {
    const index = Number(value);
    const conversation = conversations[index];
    if (!conversation) return "";
    if (!used.has(index) && actions.length < 12) {
      used.add(index);
      actions.push({ id: "open", label: `Open: ${conversation.title}`, data: { open: conversation } });
    }
    return conversation.title;
  });
  return { text: text.trim(), actions };
}

/** Extracts at most one [[start-conversation(:PROJECT)?]]brief[[/start-conversation]] block for an accessible project. */
export function extractBobStartRequest(
  answer: string,
  projects: Array<{ id: string; name: string }>,
  defaultProject?: { id: string; name: string },
): { text: string; startRequest: BobStartConversationRequest | null } {
  let startRequest: BobStartConversationRequest | null = null;
  const text = answer.replace(/\[\[start-conversation(?::([^\]]*))?\]\]([\s\S]*?)\[\[\/start-conversation\]\]/gi, (_, rawTarget: string | undefined, rawBrief: string) => {
    const brief = rawBrief.trim();
    if (!startRequest && brief) {
      const target = rawTarget?.trim();
      const matched = target
        ? projects.find((p) => p.id === target || p.name.toLowerCase() === target.toLowerCase())
        : defaultProject && projects.find((p) => p.id === defaultProject.id);
      if (matched) startRequest = { projectId: matched.id, projectName: matched.name, brief };
    }
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { text, startRequest };
}
