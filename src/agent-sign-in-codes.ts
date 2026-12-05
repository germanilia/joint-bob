// Settings → Browser → Sign-in codes, on unless the person turns it off: agents sign in with
// the credentials they have, ask the person in chat for the other sign-in fields and codes,
// and hand the browser to the person only when that fails. CAPTCHA, wrong passwords and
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
    "Never ask the user to send credentials as a chat message.",
    "Never ask the user to send a password as a chat message; ask in chat for the other sign-in fields (see Sign-in codes below).",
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

Sign in yourself whenever you have a way to. Use the credentials you were given for the site: a saved browser profile, a website account with login-fill, or an attached secret with fill-secret. A sign-in form does not stop the browser while this conversation has a website credential. When you have no credential that fits, sign in together with the person in this conversation, not in the browser:
- Read the sign-in form yourself (evaluate the visible fields, their labels and the sign-in options) and ask the person in chat for what the site asks for, such as an ID number, username, email, phone number or date of birth, and which option to use when the site offers several (prefer a code by SMS or email).
- Fill each value with fill SELECTOR TEXT, submit with a normal click, read the next step and continue the same way until the signed-in page shows.
- Never ask for a password in chat: for a password field, use requestLogin with a loginSelector for the password field and a readySelector for the signed-in page, which shows the person a secure sign-in card in this conversation.
- Ask the person to open the browser only when this fails: a CAPTCHA, a step you cannot read or fill, or a rejected password.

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
