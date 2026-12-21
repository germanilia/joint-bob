import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { listen } from "../src/bob-master/ears.js";

// Sound at the level of a voice, as the Mac app sends it: 24 kHz mono 16-bit.
function voice(seconds: number) {
  const samples = Buffer.alloc(Math.round(seconds * 24_000) * 2);
  for (let at = 0; at < samples.length; at += 2) samples.writeInt16LE(at % 8 < 4 ? 8000 : -8000, at);
  return samples;
}

async function fakeLine() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const close = async () => { for (const client of server.clients) client.terminate(); server.close(); await once(server, "close"); };
  return { server, open: () => new WebSocket("ws://127.0.0.1:" + address.port), close };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function* talking() {
  for (;;) {
    yield voice(0.1);
    await sleep(20);
  }
}

test("the line gets the microphone, and the app gets each word and one hand-over per instruction", async () => {
  const { server, open, close } = await fakeLine();
  const got: { type: string; delegation_id?: string; session?: { model: string; delegation: { type: string } } }[] = [];
  let bytes = 0;
  server.on("connection", client => client.on("message", data => {
    const event = JSON.parse(data.toString());
    if (event.type !== "session.input_audio.append") return void got.push(event);
    const first = bytes === 0, samples = Buffer.from(event.audio, "base64");
    // A sample is never split between two messages.
    assert.equal(samples.length % 2, 0);
    bytes += samples.length;
    if (!first) return;
    const reply = (value: object) => client.send(JSON.stringify(value));
    reply({ type: "session.input_transcript.delta", delta: "Open", start_ms: 0 });
    reply({ type: "session.input_transcript.delta", delta: " Notes", start_ms: 400 });
    reply({ type: "session.delegation.created", delegation: { id: "one" } });
    // The model hands the same words over a second time.
    reply({ type: "session.delegation.created", delegation: { id: "two" } });
    reply({ type: "session.output_transcript.delta", delta: "Opening." });
  }));
  server.on("connection", client => client.once("message", () => client.send(JSON.stringify({ type: "session.started" }))));
  const heard: string[] = [];
  async function* microphone() {
    const sound = voice(0.5);
    // A pipe can split a sample.
    yield sound.subarray(0, 4801);
    yield sound.subarray(4801);
    while (!heard.includes("said Opening.")) await sleep(5);
  }
  try {
    await listen("unused", microphone(), event => heard.push("heard" in event ? "heard " + event.heard : "said" in event ? "said " + event.said
      : "handover" in event ? "handover" : "ears " + event.ears), open);
  } finally { await close(); }
  assert.deepEqual(heard, ["ears open", "heard Open", "heard  Notes", "handover", "said Opening."]);
  assert.equal(bytes, 24_000);
  assert.equal(got[0].type, "session.start");
  assert.equal(got[0].session!.model, "gpt-live-1.2");
  assert.equal(got[0].session!.delegation.type, "client");
  // Every hand-over is answered, so the model neither speaks nor repeats it.
  assert.deepEqual(got.filter(event => event.type === "session.thinking.append").map(event => event.delegation_id), ["one", "two"]);
  assert.equal(got.at(-1)!.type, "session.close");
});

test("a line with no words rests, and a voice opens it again with the sound that woke it", async () => {
  const { server, open, close } = await fakeLine();
  let lines = 0, woke = 0;
  server.on("connection", client => {
    const first = ++lines === 1;
    client.on("message", data => {
      const event = JSON.parse(data.toString());
      if (event.type === "session.start") client.send(JSON.stringify({ type: "session.started" }));
      if (event.type === "session.input_audio.append" && !first) woke += Buffer.from(event.audio, "base64").length;
    });
  });
  const states: string[] = [];
  const until = async (state: string) => { while (states.at(-1) !== state) await sleep(5); };
  async function* microphone() {
    await until("open");
    // Fifteen seconds without a word.
    for (let part = 0; part < 30; part++) yield Buffer.alloc(24_000);
    await until("resting");
    yield voice(0.5);
    await until("open");
    await sleep(30);
  }
  try { await listen("unused", microphone(), event => { if ("ears" in event) states.push(event.ears); }, open); }
  finally { await close(); }
  assert.deepEqual(states, ["open", "resting", "open"]);
  assert.equal(woke, 24_000);
});

test("a line that cannot open ends the listening, so the Mac takes over", async () => {
  // Nothing listens on this port.
  const refused = () => new WebSocket("ws://127.0.0.1:1");
  await assert.rejects(listen("unused", talking(), () => undefined, refused), /Could not reach OpenAI/);
});

test("a line that connects and never starts its session ends the listening too", async () => {
  // The service takes the connection and then says nothing.
  const { open, close } = await fakeLine();
  try { await assert.rejects(listen("unused", talking(), () => undefined, open, 60), /did not start the live session/); }
  finally { await close(); }
});

test("an error event surfaces credit exhaustion and does not throw on a closing socket", async () => {
  const { server, open, close } = await fakeLine();
  server.on("connection", client => {
    client.on("message", data => {
      const event = JSON.parse(data.toString());
      if (event.type === "session.start") {
        client.send(JSON.stringify({ type: "session.started" }));
        setTimeout(() => {
          client.send(JSON.stringify({ type: "session.error", error: { type: "insufficient_quota", code: "credit_balance_exhausted" } }));
        }, 15);
      }
    });
  });
  try {
    await assert.rejects(listen("unused", talking(), () => undefined, open), /no credits left/);
  } finally { await close(); }
});

test("sending audio while the socket is no longer open does not crash listening", async () => {
  const { server, open, close } = await fakeLine();
  server.on("connection", client => {
    client.once("message", () => {
      client.send(JSON.stringify({ type: "session.started" }));
      client.close();
    });
  });
  async function* brief() {
    for (let i = 0; i < 6; i++) {
      yield voice(0.05);
      await sleep(20);
    }
  }
  try {
    await listen("unused", brief(), () => undefined, open);
  } finally { await close(); }
});
