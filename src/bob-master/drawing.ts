// Drawings on the person's screen: which words ask for one, read by rule, and the parts a quick model draws it with. Each part goes to
// the Mac as soon as its line is complete, so the drawing begins about a second after the words.
import { z } from "zod";
import type { ProviderConfig } from "./providers.js";

// The canvas is 1000 wide, whatever the screen has, and as high as the screen's shape makes it.
const WIDTH = 1000;
const name = z.string().trim().min(1).max(80), place = z.number().min(-WIDTH).max(3 * WIDTH);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const line = { name, color, width: z.number().min(0).max(80).default(4), fill: color.optional().catch(undefined) };
const pathData = z.string().trim().min(3).max(6_000).regex(/^M[MLCQAZ\d\s.,-]+$/).transform(withoutArcs);
export const partSchema = z.union([
  z.object({ name, gone: z.literal(true) }),
  z.object({ name, color, text: z.string().trim().min(1).max(200), x: place, y: place, size: z.number().min(6).max(400) }),
  z.object({ ...line, d: pathData }),
]);
export type Part = z.infer<typeof partSchema>;
// A line around something in a picture. A model that reads pictures gives a place in it as [y, x], both from 0 to 1000.
const markSchema = z.object({ ...line, closed: z.boolean().default(false), points: z.array(z.tuple([z.number(), z.number()])).min(2).max(200) });

export const drawSchema = z.strictObject({ op: z.literal("draw"), text: z.string().trim().min(1).max(6_000),
  // The screen's height as a share of its width, what is drawn on it already, and a picture of it as a JPEG in base64.
  ratio: z.number().min(0.2).max(4), parts: z.array(partSchema).max(400), image: z.string().max(8_000_000).optional() });

const forms = `Answer with one JSON object per line and nothing else. Each is one part of the drawing, in the order a person would draw it, and it appears as soon as its line is complete:`;
const named = `Every part has a name of its own that begins with the thing it belongs to: "car body", "car left wheel".`;

function freely(height: number, drawn: Part[]) {
  return `You draw on a person's screen with a pen. The canvas is ${WIDTH} wide and ${height} high, with 0,0 at the top left. What lies behind it can be dark or light.
${forms}
{"name":"rocket body","color":"#ffffff","width":4,"fill":"#ff5533","d":"M 480 300 C 480 220 520 220 520 300 L 520 380 L 480 380 Z"}
{"name":"title","color":"#ffffff","text":"Stay curious","x":500,"y":90,"size":44}
"d" is SVG path data with only the absolute commands M, L, C, Q and Z. Leave "fill" out for an open line. "text" is centered on x, with its baseline at y. Write a text only when the person asks for one.
${named}
Draw boldly, with bright colors that stand out from each other and smooth curves: large shapes first, details after them. A scene or a figure takes 20 to 40 parts, something simple such as an arrow one to three. Draw straight onto the screen: no filled background, sky or frame behind it unless the person asks for one. When they leave open what it shows, choose one clear subject, such as a rocket or an island with a palm tree. Use about two thirds of the canvas unless the person says where or how big, and stay 30 away from its edges.
` + (drawn.length ? `These parts are on the screen already, in the same form:
${drawn.map(part => JSON.stringify(part)).join("\n")}
Answer only with what changes: a new part, a part under the name it has there to replace it, or {"name":"sun","gone":true} to take one away. When the person wants a new picture in place of this one, begin with {"name":"*","gone":true}.
` : "");
}

const onPicture = `The picture shows a person's screen. They want something drawn on it.
${forms}
{"name":"bridge left tower","color":"#ff3355","width":5,"closed":false,"points":[[412,120],[400,133],[395,150]]}
{"name":"note","color":"#ff3355","text":"Look here","x":410,"y":300,"size":40}
Each point is [y, x], both normalized to 0-1000, and so are the x and y of a text. "closed" joins the last point to the first. "fill" with a color fills the shape.
${named}
To outline or trace something, follow its visible edge closely, with a point at every bend and 15 to 60 points a line. To circle something, go around it with a little room to spare, in one closed line. Choose a color that stands out there. Write a text only when the person asks for one.
`;

// The models draw round things with an arc at times, although they are told not to. The pen on the Mac gets it as curves of a quarter turn
// at most.
function withoutArcs(data: string) {
  if (!data.includes("A")) return data;
  let at = [0, 0], start = at;
  return [...data.matchAll(/([MLCQAZ])([^MLCQAZ]*)/g)].map(([whole, letter, given]) => {
    const numbers = (given.match(/-?\d*\.?\d+/g) ?? []).map(Number), from = at;
    if (letter === "Z") at = start;
    else if (numbers.length > 1) at = numbers.slice(-2);
    if (letter === "M") start = numbers.slice(0, 2);
    if (letter !== "A") return whole.trim();
    const ends = [from, ...Array.from({ length: Math.floor(numbers.length / 7) }, (_, one) => numbers.slice(one * 7 + 5, one * 7 + 7))];
    return ends.slice(1).map((to, one) => arc(ends[one], numbers.slice(one * 7), to)).join(" ");
  }).join(" ");
}

function arc([x, y]: number[], [rx, ry, turn, large, sweep]: number[], [toX, toY]: number[]) {
  const angle = turn * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  // Where the ellipse is a circle of radius 1. One that is too small for both of its ends grows until it reaches them.
  const flat = (px: number, py: number) => [(px * cos + py * sin) / rx, (py * cos - px * sin) / ry];
  const [ax, ay] = flat(x, y), [bx, by] = flat(toX, toY), apart = Math.hypot(bx - ax, by - ay), size = Math.max(1, apart / 2);
  if (!(apart > 0) || !Number.isFinite(apart)) return `L ${toX} ${toY}`;
  const side = Math.sqrt(size * size - apart * apart / 4) * (large === sweep ? -1 : 1);
  const cx = (ax + bx) / 2 - side * (by - ay) / apart, cy = (ay + by) / 2 + side * (bx - ax) / apart;
  const begin = Math.atan2(ay - cy, ax - cx), way = Math.atan2(by - cy, bx - cx) - begin;
  const round = way + (sweep && way < 0 ? 2 : !sweep && way > 0 ? -2 : 0) * Math.PI, count = Math.ceil(Math.abs(round) / (Math.PI / 2) - 1e-6);
  const step = round / count, pull = 4 / 3 * Math.tan(step / 4);
  const back = (px: number, py: number) => {
    const [u, v] = [(cx + size * px) * rx, (cy + size * py) * ry];
    return `${(u * cos - v * sin).toFixed(1)} ${(u * sin + v * cos).toFixed(1)}`;
  };
  return Array.from({ length: count }, (_, one) => {
    const a = begin + one * step, b = a + step;
    return `C ${back(Math.cos(a) - pull * Math.sin(a), Math.sin(a) + pull * Math.cos(a))} ${back(Math.cos(b) + pull * Math.sin(b), Math.sin(b) - pull * Math.cos(b))} ${back(Math.cos(b), Math.sin(b))}`;
  }).join(" ");
}

// Points become one smooth line through the middle of each two.
function smooth(points: [number, number][], closed: boolean) {
  const at = ([x, y]: [number, number]) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  const middle = (a: [number, number], b: [number, number]) => at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  if (closed) return `M ${middle(points.at(-1)!, points[0])} ` + points.map((point, index) => `Q ${at(point)} ${middle(point, points[(index + 1) % points.length])}`).join(" ") + " Z";
  return `M ${at(points[0])} ` + points.slice(1, -1).map((point, index) => `Q ${at(point)} ${middle(point, points[index + 2])}`).join(" ") + ` L ${at(points.at(-1)!)}`;
}

// Draws what the words ask for and hands over each part as it comes. Offered a way to say that something is missing in the picture, the
// model said so of clouds that were there. Without it, it writes on the screen that it finds no red car.
export async function draw(config: ProviderConfig, input: z.infer<typeof drawSchema>, onPart: (part: Part) => void, signal?: AbortSignal) {
  const height = Math.round(WIDTH * input.ratio);
  let count = 0;
  const take = (given: unknown) => {
    const mark = input.image ? markSchema.safeParse(given) : undefined, part = partSchema.safeParse(given);
    if (mark?.success) {
      const { points, closed, ...rest } = mark.data;
      onPart({ ...rest, d: smooth(points.map(([y, x]) => [x, y * height / WIDTH]), closed) });
    } else if (part.success) {
      onPart(input.image && "text" in part.data ? { ...part.data, y: part.data.y * height / WIDTH } : part.data);
    } else return;
    count += 1;
  };
  const before = input.parts.length && input.image ? `On the screen already, drawn before: ${input.parts.map(part => part.name).join(", ")}. A part under one of these names replaces it.\n` : "";
  const { askLines } = await import("./providers.js");
  await askLines(config, (input.image ? onPicture + before : freely(height, input.parts)) + "The person says: " + input.text, take, signal, input.image);
  if (!count) throw new Error("The model drew nothing. Say it again in other words.");
}
