---
name: google-translate
description: Google Translate — translate words into English or into common languages
---

{
  "app": "Google Translate",
  "sites": ["translate.google.com"],
  "flows": [
    {"id": "to-spanish", "say": "Translate words into Spanish", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) spanish", "(how do you say|how to say|say) {input} in spanish"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=es&text={{input}}&op=translate"}]},
    {"id": "to-french", "say": "Translate words into French", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) french", "(how do you say|how to say|say) {input} in french"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=fr&text={{input}}&op=translate"}]},
    {"id": "to-german", "say": "Translate words into German", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) german", "(how do you say|how to say|say) {input} in german"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=de&text={{input}}&op=translate"}]},
    {"id": "to-italian", "say": "Translate words into Italian", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) italian", "(how do you say|how to say|say) {input} in italian"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=it&text={{input}}&op=translate"}]},
    {"id": "to-hebrew", "say": "Translate words into Hebrew", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) hebrew", "(how do you say|how to say|say) {input} in hebrew"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=iw&text={{input}}&op=translate"}]},
    {"id": "to-arabic", "say": "Translate words into Arabic", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) arabic", "(how do you say|how to say|say) {input} in arabic"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=ar&text={{input}}&op=translate"}]},
    {"id": "to-russian", "say": "Translate words into Russian", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) russian", "(how do you say|how to say|say) {input} in russian"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=ru&text={{input}}&op=translate"}]},
    {"id": "to-japanese", "say": "Translate words into Japanese", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) japanese", "(how do you say|how to say|say) {input} in japanese"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=ja&text={{input}}&op=translate"}]},
    {"id": "to-english", "say": "Translate words into English", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words and without the language?"}, "phrases": ["translate {input} (to|into) english", "(how do you say|how to say|say) {input} in english", "what does {input} mean in english"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=en&text={{input}}&op=translate"}]},
    {"id": "translate", "say": "Translate words into English, whatever language they are in", "ask": {"input": "Which words from `request` are the text to translate, complete and with no extra words?"}, "phrases": ["translate {input}"], "steps": [{"page": "https://translate.google.com/?sl=auto&tl=en&text={{input}}&op=translate"}]}
  ]
}
