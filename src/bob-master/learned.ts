import { appAliases } from "./app-flows.js";
import { forgetFlow, learnedFlows } from "./flows.js";
import { listPlaces, readPlace, sameHost, savePlace } from "./places.js";
import { wayOf } from "./rooms.js";

type Learned = { place: string; name: string; notes: { id: string; text: string }[]; flows: { id: string; text: string }[]; rooms: { id: string; text: string }[] };

// What Bob learned by itself, by the app or the website it learned it in: how the place works, what its panels hold and the jobs it can do there again.
export function learnedPlaces(): Learned[] {
  const names = new Map(Object.entries(appAliases()).map(([id, [name]]) => [sameHost(id), name]));
  const places = new Map(listPlaces().map(({ place, name, notes, rooms }): [string, Learned] => [place, { place, name, flows: [], notes: notes.map(({ id, text }) => ({ id, text })),
    rooms: rooms.map(({ id, through, holds }) => ({ id, text: wayOf(through) + ": " + holds.map(({ label }) => label).join(", ") })).sort((a, b) => a.text.localeCompare(b.text)) }]));
  for (const { id, place, does } of learnedFlows()) {
    const learned = places.get(place) ?? { place, name: names.get(place) ?? place, notes: [], flows: [], rooms: [] };
    learned.flows.push({ id, text: does });
    places.set(place, learned);
  }
  return [...places.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Drops one note, flow or panel, or all that Bob learned in a place.
export function forgetLearned(place: string, item?: string) {
  const kept = readPlace(place);
  if (kept) savePlace({ ...kept, notes: item ? kept.notes.filter(({ id }) => id !== item) : [], rooms: item ? kept.rooms.filter(({ id }) => id !== item) : [] });
  for (const flow of learnedFlows()) if (flow.place === place && (!item || flow.id === item)) forgetFlow(flow.id);
}
