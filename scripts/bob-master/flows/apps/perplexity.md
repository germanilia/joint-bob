---
name: perplexity
description: Perplexity website — ask a question and get its answer, discover
---

{
  "app": "Perplexity",
  "sites": ["perplexity.ai"],
  "flows": [
    {"id": "discover", "say": "Show the Discover page of news and topics", "phrases": ["[show|open|go to|view] discover"], "steps": [{"page": "https://www.perplexity.ai/discover"}]},
    {"id": "ask", "say": "Ask Perplexity a question or search the web with it", "ask": {"input": "Which words from `request` are the question or topic, complete and with no extra words?"}, "phrases": ["ask {input}", "(search|look) [for] {input}", "look up {input}", "find [me] {input}"], "steps": [{"page": "https://www.perplexity.ai/search?q={{input}}"}]}
  ]
}
