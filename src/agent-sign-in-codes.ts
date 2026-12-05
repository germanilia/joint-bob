// Settings → Browser → Sign-in codes, on unless the person turns it off: agents sign in with
// the credentials they have and complete one-time sign-in codes themselves, and hand the
// browser to the person only when they have no way to sign in. CAPTCHA, wrong passwords and
// human takeover still stop for the person.
import { browserAgentInstructions } from "./browser-agent.js";
import { save, settingsDatabase, value } from "./settings-store.js";

const settingKey = "browser.agentSignInCodes";

export function agentSignInCodesAllowed(): boolean {
  return value(settingKey, "true") === "true";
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
    "A website credential for the form's origin or for the site the browser was sent to suppresses that automatic popup, because you sign in yourself with login-fill; challenges still pause for the human.",
    "Any website credential attached to this conversation suppresses that automatic popup, because you sign in yourself (see Sign-in codes below); CAPTCHA and rejected credentials still pause for the human.",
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

Sign in yourself whenever you have a way to. Use the credentials you were given for the site: a saved browser profile, a website account with login-fill, or an attached secret with fill-secret. A sign-in form does not stop the browser while this conversation has a website credential. Hand the sign-in to the person with requestLogin only when you have no credential that fits, or the site rejected the one you have; never ask for a password in chat.

Agents on this machine also complete one-time sign-in codes (email, SMS or authenticator) for any website the person asked you to use. When a site asks for a code:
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
