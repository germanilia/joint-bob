import assert from "node:assert/strict";
import test from "node:test";
import { leadingMention, mentionMatches } from "../public/app/team-mentions.js";

const members = [
  { role: "chief", coordinator: true, name: "Rina" },
  { role: "developer", coordinator: false, name: "Dev Bot" },
  { role: "devops", coordinator: false, name: "" },
  { role: "qa", coordinator: false, name: "Quinn" },
];

test("a leading @role sends the rest of the message to that member", () => {
  assert.deepEqual(leadingMention("@qa check PR 12", members), { member: members[3], rest: "check PR 12" });
  assert.deepEqual(leadingMention("@QA   check it", members)?.rest, "check it");
  assert.equal(leadingMention("@qa", members)?.rest, "", "a mention with nothing to do is caught before sending");
});

test("@chief reaches the coordinator whatever its role is called", () => {
  const team = [{ role: "lead", coordinator: true, name: "" }, members[3]];
  assert.equal(leadingMention("@chief plan the release", team)?.member.role, "lead");
});

test("an unknown, mid-message or partial mention is left as written", () => {
  assert.equal(leadingMention("@nobody do it", members), null);
  assert.equal(leadingMention("please ask @qa", members), null);
  assert.equal(leadingMention("@qa-team do it", members), null);
  assert.equal(leadingMention("email@qa.com", members), null);
});

test("typing after @ narrows the list by role or name", () => {
  assert.deepEqual(mentionMatches("dev", members).map(m => m.role), ["developer", "devops"]);
  assert.deepEqual(mentionMatches("qu", members).map(m => m.role), ["qa"]);
  assert.equal(mentionMatches("", members).length, 4);
});
