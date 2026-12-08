// Files attached to a message typed in a team's chat in the app. The team's host saves them in the team's project, where
// its members can open them, and hands them to the team as it does a Telegram attachment: name, path and, for a text
// file, its text.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { getProject } from '../store.js';
import type { TeamAttachment } from './conversations.js';
import { getTeam, TeamError } from './store.js';

export const TEAM_APP_FILES = 5;
export const TEAM_APP_FILE_BYTES = 10 * 1024 * 1024;
/** What the team reads of one text file; the whole file stays at its path. */
const TEXT_CHARACTERS = 100_000;
const TEXT_NAMES = /\.(md|markdown|txt|text|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|html?|log|sql|sh|py|ts|js|mjs|css)$/i;
const TEXT_TYPES = ['application/json', 'application/xml', 'application/yaml', 'application/x-yaml', 'application/toml', 'application/sql'];

export const teamAppFileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().max(200),
  // Base64 of at most TEAM_APP_FILE_BYTES.
  data: z.string().min(1).max(Math.ceil(TEAM_APP_FILE_BYTES / 3) * 4),
}).strict();
export type TeamAppFile = z.infer<typeof teamAppFileSchema>;

/** A file the team reads as text: by its type, or by its name when the sender labels it only as bytes (a .md file often is). */
export function isTeamTextFile(name: string, mimeType: string): boolean {
  return mimeType.startsWith('text/') || TEXT_TYPES.includes(mimeType) || TEXT_NAMES.test(name);
}

/** How one attachment reads in the material a member gets. */
export function attachmentText(file: TeamAttachment): string {
  return [file.name, file.path, file.extractedText, file.problem].filter(Boolean).join(': ');
}

/** The line a person and the group see for an attachment, without its contents. */
export const attachmentLabel = (file: Pick<TeamAttachment, 'name'>): string => `📎 ${file.name}`;

export async function saveTeamAppFiles(teamId: string, requestId: string, files: TeamAppFile[]): Promise<TeamAttachment[]> {
  if (files.length > TEAM_APP_FILES) throw new TeamError(`Attach at most ${TEAM_APP_FILES} files to one message`, 413);
  const project = await getProject((await getTeam(teamId)).projectId);
  if (!project) throw new TeamError('Team project unavailable', 409);
  const directory = path.join(project.path, '.joint-bob-attachments', 'team-app', requestId);
  await mkdir(directory, { recursive: true });
  const saved: TeamAttachment[] = [];
  for (const [index, file] of files.entries()) {
    const bytes = Buffer.from(file.data, 'base64');
    if (bytes.length > TEAM_APP_FILE_BYTES) throw new TeamError(`${file.name} is larger than ${TEAM_APP_FILE_BYTES / 1024 / 1024} MB`, 413);
    const name = path.basename(file.name).replace(/[^\w.\- ]+/g, '_');
    const filePath = path.join(directory, `${index}-${name}`);
    await writeFile(filePath, bytes, { mode: 0o600 });
    const attachment: TeamAttachment = { kind: 'document', fileId: '', uniqueId: '', name: file.name, mimeType: file.mimeType, bytes: bytes.length, path: filePath, detectedMimeType: file.mimeType };
    if (isTeamTextFile(file.name, file.mimeType)) {
      const text = bytes.toString('utf8');
      attachment.extractedText = text.slice(0, TEXT_CHARACTERS);
      if (text.length > TEXT_CHARACTERS) attachment.problem = `Only the first ${TEXT_CHARACTERS.toLocaleString('en-US')} characters are shown here; the whole file is at its path.`;
    } else if (!file.mimeType.startsWith('image/')) attachment.problem = 'File saved; open it from its path.';
    saved.push(attachment);
  }
  return saved;
}
