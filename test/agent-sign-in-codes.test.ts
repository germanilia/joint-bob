import assert from "node:assert/strict";
import test from "node:test";
import { agentCapabilityInstructionFiles } from "../src/agent-capabilities.js";
import { agentSignInCodesAllowed, browserInstructionsForNode, saveAgentSignInCodes } from "../src/agent-sign-in-codes.js";
import { browserAgentInstructions } from "../src/browser-agent.js";

const browserFile = () => agentCapabilityInstructionFiles().find((file) => file.path === "/virtual/JOINT_BOB_BROWSER.md")!.content;

test("sign-in codes wait for the person until the person allows agents to complete them", () => {
  saveAgentSignInCodes(false);
  assert.equal(agentSignInCodesAllowed(), false);
  assert.equal(browserFile(), browserAgentInstructions);
  assert.match(browserFile(), /Do not automate MFA, one-time-code or CAPTCHA fields/);

  saveAgentSignInCodes(true);
  try {
    assert.equal(agentSignInCodesAllowed(), true);
    const allowed = browserFile();
    assert.equal(allowed, browserInstructionsForNode());
    assert.doesNotMatch(allowed, /automate MFA|one-time-code or CAPTCHA fields|one-time-code prompts open the live browser/);
    assert.match(allowed, /## Sign-in codes/);
    assert.match(allowed, /email option/);
    assert.match(allowed, /ask the person in this conversation for the code/);
    assert.match(allowed, /only into the requesting site's code field/);
    // CAPTCHA, wrong passwords and takeover still stop for the person.
    assert.match(allowed, /Do not automate CAPTCHA fields, retry a wrong password, or bypass human takeover/);
    assert.match(allowed, /Do not retry a wrong password or automate CAPTCHA\./);
  } finally {
    saveAgentSignInCodes(false);
  }
  assert.equal(browserFile(), browserAgentInstructions);
});
