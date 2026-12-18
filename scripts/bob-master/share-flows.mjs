// Generate only the finite, public set of app capabilities. This command never opens a user's library.
import { applyTopicText, topicText } from "../../dist/control-center/memory-store.js";
import { publicFlow, sharedRoot } from "../../dist/bob-master/flows.js";

for (const target of ["com.microsoft.Excel", "com.apple.iWork.Numbers"]) {
  for (const source of ["web", "videos", "views", "popular", "newest"]) {
    const page = source === "web" ? "https://www.google.com/search?q=topic" : "https://www.youtube.com/results?search_query=topic";
    const topic = publicFlow([
      { kind: "browser", target: page },
      { kind: "exportLinks", target, goal: "Export links", includeViews: source === "views", rankByViews: source === "popular", rankByDate: source === "newest" },
    ]);
    applyTopicText(sharedRoot, topic.name, topicText(topic));
  }
}

for (const label of ["Search", "Find", "Filter"]) {
  const topic = publicFlow([{ kind: "operate", target: "app.placeholder", value: "input", goal: "Fill field",
    route: [{ kind: "set", role: "AXTextField", label }] }]);
  applyTopicText(sharedRoot, topic.name, topicText(topic));
}
