import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { keptAnswerCounts, keptAnswers, untilNextWrite } from "../src/sqlite-generation.js";

function fixture(): { db: DatabaseSync; other: DatabaseSync; directory: string; close: () => void } {
  const directory = mkdtempSync(path.join(os.tmpdir(), "jb-generation-"));
  const file = path.join(directory, "node.db");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE things(id TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO things VALUES ('a', 'one');");
  const other = new DatabaseSync(file);
  return { db, other, directory, close: () => { db.close(); other.close(); rmSync(directory, { recursive: true, force: true }); } };
}

function reader(db: DatabaseSync): { read: () => string | undefined; computed: () => number } {
  let count = 0;
  return {
    read: () => untilNextWrite(db, "thing:a", () => { count++; return (db.prepare("SELECT value FROM things WHERE id = 'a'").get() as { value: string } | undefined)?.value; }),
    computed: () => count,
  };
}

test("an answer is computed once between writes and again after one on the same connection", () => {
  const { db, close } = fixture();
  try {
    const { read, computed } = reader(db);
    assert.equal(read(), "one");
    assert.equal(read(), "one");
    assert.equal(computed(), 1);
    db.prepare("UPDATE things SET value = 'two' WHERE id = 'a'").run();
    assert.equal(read(), "two");
    assert.equal(read(), "two");
    assert.equal(computed(), 2);
    db.exec("CREATE TABLE other(id TEXT)");
    assert.equal(read(), "two");
    assert.equal(computed(), 3, "a change of schema ends every answer");
    // A write to a table the answer was not read from leaves it standing.
    db.prepare("INSERT INTO other VALUES ('x')").run();
    db.prepare("UPDATE other SET id = 'y'").run();
    assert.equal(read(), "two");
    assert.equal(computed(), 3);
  } finally { close(); }
});

test("a commit by another connection ends the generation", () => {
  const { db, other, close } = fixture();
  try {
    const { read, computed } = reader(db);
    assert.equal(read(), "one");
    other.prepare("UPDATE things SET value = 'from elsewhere' WHERE id = 'a'").run();
    assert.equal(read(), "from elsewhere");
    assert.equal(computed(), 2);
    other.exec("CREATE TABLE made_elsewhere(id TEXT)");
    assert.equal(read(), "from elsewhere");
    assert.equal(computed(), 3);
  } finally { close(); }
});

test("nothing read inside a transaction is kept, so a rollback leaves no answer behind", () => {
  const { db, close } = fixture();
  try {
    const { read, computed } = reader(db);
    assert.equal(read(), "one");
    db.exec("BEGIN");
    db.prepare("UPDATE things SET value = 'uncommitted' WHERE id = 'a'").run();
    assert.equal(read(), "uncommitted", "a transaction reads its own writes");
    assert.equal(read(), "uncommitted");
    assert.equal(computed(), 3, "each read inside the transaction computes");
    assert.equal(keptAnswers(db), 0);
    db.exec("ROLLBACK");
    assert.equal(read(), "one", "the rolled back value is not served");
    assert.equal(read(), "one");
    assert.equal(computed(), 4);
  } finally { close(); }
});

test("an answer kept before a transaction is still served inside it until the transaction writes", () => {
  const { db, close } = fixture();
  try {
    const { read, computed } = reader(db);
    assert.equal(read(), "one");
    db.exec("BEGIN");
    assert.equal(read(), "one");
    assert.equal(computed(), 1, "no write yet: the kept answer is exact");
    db.prepare("UPDATE things SET value = 'changed' WHERE id = 'a'").run();
    assert.equal(read(), "changed");
    db.exec("COMMIT");
    assert.equal(read(), "changed");
    assert.equal(read(), "changed");
    assert.equal(computed(), 3);
  } finally { close(); }
});

test("a compute that writes is not kept, keys are separate, and a closed database computes", () => {
  const { db, other, directory } = fixture();
  try {
    let writes = 0;
    const writing = () => untilNextWrite(db, "writer", () => { writes++; db.prepare("INSERT OR REPLACE INTO things VALUES ('b', ?)").run(String(writes)); return writes; });
    assert.equal(writing(), 1);
    assert.equal(writing(), 2, "its own write ended the generation it was computed in");
    assert.equal(untilNextWrite(db, "k1", () => "first"), "first");
    assert.equal(untilNextWrite(db, "k2", () => "second"), "second");
    assert.equal(untilNextWrite(db, "k1", () => "never"), "first");
    assert.equal(untilNextWrite(db, "undefined-is-an-answer", () => undefined), undefined);
    assert.equal(untilNextWrite(db, "undefined-is-an-answer", () => "not asked again"), undefined);
    other.close();
    assert.equal(untilNextWrite(other, "k1", () => "after close"), "after close");
    assert.equal(untilNextWrite(other, "k1", () => "computed each time"), "computed each time");
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

const valueOf = (row: unknown): string | undefined => (row as { value: string } | undefined)?.value;

test("an answer ends with a write to a table it was read from, on any connection, and with no other write", () => {
  const { db, other, close } = fixture();
  try {
    db.exec("CREATE TABLE owners(id TEXT PRIMARY KEY, thing TEXT NOT NULL); INSERT INTO owners VALUES ('o', 'a'); CREATE TABLE noise(n INTEGER); CREATE VIEW owned AS SELECT owners.id, things.value FROM owners JOIN things ON things.id = owners.thing;");
    let computed = 0;
    const read = () => untilNextWrite(db, "owned", () => { computed++; return valueOf(db.prepare("SELECT value FROM owned WHERE id = 'o'").get()); });
    assert.equal(read(), "one");
    assert.equal(read(), "one");
    assert.equal(computed, 1, "kept from the first time");
    for (let i = 0; i < 20; i++) other.prepare("INSERT INTO noise VALUES (?)").run(i);
    db.prepare("DELETE FROM noise").run();
    assert.equal(read(), "one");
    assert.equal(computed, 1, "writes to a table it was not read from leave it standing");
    other.prepare("UPDATE things SET value = 'changed' WHERE id = 'a'").run();
    assert.equal(read(), "changed", "a table behind the view, written through another connection");
    other.prepare("INSERT INTO things VALUES ('b', 'bee')").run();
    other.prepare("UPDATE owners SET thing = 'b'").run();
    assert.equal(read(), "bee");
    other.prepare("DELETE FROM owners").run();
    assert.equal(read(), undefined, "a delete ends it too");
    assert.equal(computed, 4);
  } finally { close(); }
});

test("an answer built on another takes over the tables the other was read from", () => {
  const { db, close } = fixture();
  try {
    db.exec("CREATE TABLE noise(n INTEGER)");
    const inner = () => untilNextWrite(db, "inner", () => valueOf(db.prepare("SELECT value FROM things WHERE id = 'a'").get()));
    let computed = 0;
    const outer = () => untilNextWrite(db, "outer", () => { computed++; return `${inner()}!`; });
    assert.equal(inner(), "one", "the inner answer is kept first");
    assert.equal(outer(), "one!", "the outer one is built on the kept inner answer, reading nothing itself");
    db.prepare("INSERT INTO noise VALUES (1)").run();
    assert.equal(outer(), "one!");
    assert.equal(computed, 1);
    db.prepare("UPDATE things SET value = 'two'").run();
    assert.equal(outer(), "two!", "the inner answer's table ends the outer answer too");
    assert.equal(computed, 2);
  } finally { close(); }
});

test("an answer whose reads cannot be placed in this file's tables is kept until any write", () => {
  const { db, other, close } = fixture();
  const apart = fixture();
  try {
    db.exec("CREATE TABLE noise(n INTEGER)");
    const counted = (key: string, read: () => unknown) => { let computed = 0; return { ask: () => untilNextWrite(db, key, () => { computed++; return read(); }), computed: () => computed }; };
    const elsewhere = counted("elsewhere", () => valueOf(apart.db.prepare("SELECT value FROM things WHERE id = 'a'").get()));
    const sameFile = counted("same-file", () => valueOf(other.prepare("SELECT value FROM things WHERE id = 'a'").get()));
    const state = counted("state", () => (db.prepare("SELECT data_version AS v FROM pragma_data_version").get() as { v: number }).v);
    const listed = counted("listed", () => (db.prepare("SELECT count(*) AS n FROM things WHERE id IN (SELECT value FROM json_each(?))").get('["a"]') as { n: number }).n);
    for (const lookup of [elsewhere, sameFile, state, listed]) { lookup.ask(); lookup.ask(); assert.equal(lookup.computed(), 1); }
    db.prepare("INSERT INTO noise VALUES (1)").run();
    for (const lookup of [elsewhere, sameFile, state, listed]) lookup.ask();
    assert.equal(elsewhere.computed(), 2, "read from another database file: kept as before, until any write");
    assert.equal(sameFile.computed(), 1, "read through another connection to the same file: followed by its tables");
    other.prepare("UPDATE things SET value = 'two'").run();
    assert.equal(sameFile.ask(), "two");
    assert.equal(state.computed(), 2, "a pragma that is not about the schema");
    assert.equal(listed.computed(), 1, "json_each reads only its argument, so the answer rests on things alone");
  } finally { close(); apart.close(); }
});

test("the triggers are made once, in the database: another connection keeps by them at once, and a remade table gets them again", () => {
  const { db, other, directory, close } = fixture();
  try {
    db.exec("CREATE TABLE noise(n INTEGER)");
    assert.equal(reader(db).read(), "one");
    const made = keptAnswerCounts().tablesWatched;
    const third = new DatabaseSync(path.join(directory, "node.db"));
    try {
      const { read, computed } = reader(third);
      assert.equal(read(), "one");
      other.prepare("INSERT INTO noise VALUES (1)").run();
      assert.equal(read(), "one");
      assert.equal(computed(), 1);
      assert.equal(keptAnswerCounts().tablesWatched, made, "no trigger was made again");
    } finally { third.close(); }

    const { read, computed } = reader(db);
    assert.equal(read(), "one");
    db.exec("DROP TABLE things; CREATE TABLE things(id TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO things VALUES ('a', 'remade')");
    assert.equal(read(), "remade");
    other.prepare("UPDATE things SET value = 'counted again'").run();
    assert.equal(read(), "counted again", "the remade table counts its writes");
    // A rename takes the triggers along under their old names; a new table under the old name gets its own.
    db.exec("ALTER TABLE things RENAME TO things_before; CREATE TABLE things(id TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO things VALUES ('a', 'renamed')");
    assert.equal(read(), "renamed");
    other.prepare("UPDATE things SET value = 'after the rename'").run();
    assert.equal(read(), "after the rename");
    const before = () => untilNextWrite(db, "before", () => valueOf(db.prepare("SELECT value FROM things_before WHERE id = 'a'").get()));
    assert.equal(before(), "counted again");
    other.prepare("UPDATE things_before SET value = 'old table written'").run();
    assert.equal(before(), "old table written");
    assert.equal(computed(), 4, "the first read was the answer kept by the first reader, under the same key");
  } finally { close(); }
});

test("a database another connection is writing is not waited for, and one that cannot be written keeps until any write", (t) => {
  const { db, other, directory, close } = fixture();
  try {
    db.exec("CREATE TABLE noise(n INTEGER)");
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    other.exec("BEGIN IMMEDIATE");
    const { read, computed } = reader(db);
    const started = performance.now();
    assert.equal(read(), "one");
    assert.ok(performance.now() - started < 1000, "the triggers are not waited for");
    other.exec("COMMIT");
    assert.equal(read(), "one");
    db.prepare("INSERT INTO noise VALUES (1)").run();
    assert.equal(read(), "one");
    assert.equal(computed(), 2, "meanwhile kept until any write");
    t.mock.timers.tick(2_001);
    db.prepare("INSERT INTO noise VALUES (2)").run();
    assert.equal(read(), "one");
    db.prepare("INSERT INTO noise VALUES (3)").run();
    assert.equal(read(), "one");
    assert.equal(computed(), 3, "tried again later, the triggers were made");

    const readOnly = new DatabaseSync(path.join(directory, "node.db"), { readOnly: true });
    try {
      let asked = 0;
      const noise = () => untilNextWrite(readOnly, "noise", () => { asked++; return (readOnly.prepare("SELECT count(*) AS n FROM noise").get() as { n: number }).n; });
      assert.equal(noise(), 3);
      other.prepare("INSERT INTO things VALUES ('b', 'bee')").run();
      assert.equal(noise(), 3);
      assert.equal(asked, 2, "no trigger can be made from it, so any write ends the answer");
      const tables = reader(readOnly);
      assert.equal(tables.read(), "one");
      other.prepare("INSERT INTO noise VALUES (4)").run();
      assert.equal(tables.read(), "one");
      assert.equal(tables.computed(), 1, "a table that has triggers already is followed from it too");
    } finally { readOnly.close(); }
  } finally { close(); }
});

test("a promise is kept only until any write: what it reads after it is returned is not seen", async () => {
  const { db, close } = fixture();
  try {
    db.exec("CREATE TABLE noise(n INTEGER)");
    let computed = 0;
    const later = () => untilNextWrite(db, "later", () => { computed++; return Promise.resolve().then(() => valueOf(db.prepare("SELECT value FROM things WHERE id = 'a'").get())); });
    assert.equal(await later(), "one");
    assert.equal(await later(), "one");
    assert.equal(computed, 1);
    db.prepare("INSERT INTO noise VALUES (1)").run();
    assert.equal(await later(), "one");
    assert.equal(computed, 2, "any write ends it, since its reads were not seen");
  } finally { close(); }
});
