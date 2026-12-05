// Settings → Browser → Sign-in codes: when the person allows it, agents complete one-time
// sign-in codes themselves instead of handing the browser to the person. CAPTCHA, wrong
// passwords and human takeover still stop for the person.
import { browserAgentInstructions } from "./browser-agent.js";
import { save, settingsDatabase, value } from "./settings-store.js";

const settingKey = "browser.agentSignInCodes";

export function agentSignInCodesAllowed(): boolean {
  return value(settingKey, "false") === "true";
}

export function saveAgentSignInCodes(allowed: boolean): void {
  save(settingsDatabase(), settingKey, String(allowed));
}

const humanCodeSentences: Array<[string, string]> = [
  [
    "Recognized one-time-code prompts open the live browser inline in the conversation for the human;",
    "Recognized one-time-code prompts are yours to complete (see Sign-in codes below);",
  ],
  [
    "Never use it to retry rejected credentials or automate MFA/CAPTCHA.",
    "Never use it to retry rejected credentials or automate CAPTCHA.",
  ],
  [
    "Do not retry a wrong password or automate MFA/CAPTCHA.",
    "Do not retry a wrong password or automate CAPTCHA.",
  ],
  [
    "Do not automate MFA, one-time-code or CAPTCHA fields, retry a wrong password, or bypass human takeover. Pause for the human on any challenge.",
    "Do not automate CAPTCHA fields, retry a wrong password, or bypass human takeover. Pause for the human on CAPTCHA and other challenges that are not a sign-in code.",
  ],
];

const signInCodeRule = `

## Sign-in codes

The person allowed agents on this machine to complete one-time sign-in codes (email, SMS or authenticator) for any website they asked you to use. When a site asks for a code:
- Prefer the email option when the site offers it. Read the newest code message from that site in the person's mailbox with the mail tools you have; on a team, ask the member that has the mailbox. Use only a code sent after you requested it, from that site.
- For an SMS or authenticator code, ask the person in this conversation for the code, saying which site asks for it, and wait for their reply.
- Type the code only into the requesting site's code field with fill SELECTOR CODE, then submit with a normal click and verify the signed-in page.
- Never type a code into a different site, never send a code anywhere else, and do not save codes. If a code is rejected, request one new code once; after a second rejection ask the person.`;

/** The browser instructions for this machine: sign-in codes are the agent's job only when the person allowed it. */
export function browserInstructionsForNode(): string {
  if (!agentSignInCodesAllowed()) return browserAgentInstructions;
  let text = browserAgentInstructions;
  for (const [humanOnly, agentAllowed] of humanCodeSentences) {
    if (!text.includes(humanOnly)) throw new Error(`Browser instructions changed; update the sign-in code wording for: ${humanOnly}`);
    text = text.replace(humanOnly, agentAllowed);
  }
  return text + signInCodeRule;
}
