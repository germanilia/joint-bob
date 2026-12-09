import assert from "node:assert/strict";
import { test } from "node:test";
import { namesOfRemoval } from "../public/app/action-feedback.js";

test("a confirmed removal names what it removes: what it quotes, or all that follows its verb", () => {
  assert.deepEqual(namesOfRemoval("Delete Work account?"), ["work account"]);
  assert.deepEqual(namesOfRemoval("Delete conversation “Fix the  bug”?"), ["fix the bug"]);
  assert.deepEqual(namesOfRemoval("Delete browser profile?", "Permanently delete “Gmail” and its cookies"), ["gmail"]);
  assert.deepEqual(namesOfRemoval(`Delete "Ops team"?`, "Its members stay as assistants"), ["ops team"]);
  assert.deepEqual(namesOfRemoval("Remove Joint Bob dev from Joint Bob?"), ["joint bob dev"]);
  assert.deepEqual(namesOfRemoval("Remove the folder?"), ["folder"]);
});

test("a removal of many, or of something unnamed, names nothing a toolbar or a form row would show", () => {
  // Matched against a row's whole text: a single word of the title would match a toolbar that says it.
  for (const title of ["Delete 3 conversations?", "Delete this dashboard?", "Remove 2 selected skills?"]) {
    for (const name of namesOfRemoval(title)) assert.ok(name.includes(" "), `${title} names "${name}", not one word of it`);
  }
});
