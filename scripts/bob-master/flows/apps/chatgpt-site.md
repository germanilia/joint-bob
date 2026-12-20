---
name: chatgpt-site
description: ChatGPT on the web — ask a question (typed in, not submitted), explore GPTs
---

{
  "app": "ChatGPT web",
  "names": ["chatgpt.com", "chatgpt online", "chat gpt online"],
  "sites": ["chatgpt.com"],
  "flows": [
    {"id": "gpts", "say": "Show the GPTs to explore", "phrases": ["[show|open|go to|view] (gpts|explore gpts|explore)"], "steps": [{"page": "https://chatgpt.com/gpts"}]},
    {"id": "ask", "say": "Open a chat and have the question typed in", "ask": {"input": "Which words from `request` are the question to ask, complete?"}, "phrases": ["ask {input}", "(tell|ask) me {input}"], "steps": [{"page": "https://chatgpt.com/"}, {"work": true}]}
  ]
}
