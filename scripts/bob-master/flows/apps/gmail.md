---
name: gmail
description: Gmail — mailbox views, unread, search, mail from a person, labels, compose a draft, settings pages
---

{
  "app": "Gmail",
  "names": ["google mail"],
  "sites": ["mail.google.com"],
  "flows": [
    {"id": "inbox", "say": "Show the inbox", "phrases": ["[show|open|go to] inbox", "[show|open|go to] (incoming|new) (mail|emails|messages)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#inbox"}]},
    {"id": "unread", "say": "Show the unread mail", "phrases": ["[show|open|go to|find] [me] unread [mail|emails|email|messages]", "[show|open|go to|find] [me] (mail|emails|messages) i (haven't|have not|didn't|did not) (read|opened)", "[show|open] new unread [mail|emails]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#search/is%3Aunread"}]},
    {"id": "starred", "say": "Show the starred mail", "phrases": ["[show|open|go to] starred [mail|emails|messages]", "[show|open|go to] (mail|emails|messages) i starred"], "steps": [{"page": "https://mail.google.com/mail/u/0/#starred"}]},
    {"id": "snoozed", "say": "Show the snoozed mail", "phrases": ["[show|open|go to] snoozed [mail|emails|messages]", "[show|open|go to] (mail|emails|messages) i snoozed"], "steps": [{"page": "https://mail.google.com/mail/u/0/#snoozed"}]},
    {"id": "important", "say": "Show the mail marked important", "phrases": ["[show|open|go to] important [mail|emails|messages]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#imp"}]},
    {"id": "sent", "say": "Show the Sent folder", "phrases": ["[show|open|go to] sent [mail|emails|messages|folder|items]", "[show|open|go to] (outgoing|outbox) [mail|emails|messages|folder]", "[show|open|go to] (mail|emails|messages) i (sent|wrote)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#sent"}]},
    {"id": "drafts", "say": "Show the drafts", "phrases": ["[show|open|go to] drafts [folder]", "[show|open|go to] (mail|email|emails) drafts", "[show|open|go to] unfinished (mail|emails|messages)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#drafts"}]},
    {"id": "scheduled", "say": "Show the scheduled mail", "phrases": ["[show|open|go to] scheduled [mail|emails|messages]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#scheduled"}]},
    {"id": "all-mail", "say": "Show all mail", "phrases": ["[show|open|go to] all (mail|emails|messages)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#all"}]},
    {"id": "spam", "say": "Show the spam folder", "phrases": ["[show|open|go to] spam [folder|mail|emails|messages]", "[show|open|go to] junk [folder|mail|emails]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#spam"}]},
    {"id": "trash", "say": "Show the Trash folder", "phrases": ["[show|open|go to] (trash|bin|recycle bin) [folder|mail|emails]", "[show|open|go to] (deleted|removed|binned) (mail|emails|messages)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#trash"}]},
    {"id": "social", "say": "Show the Social category of the inbox", "phrases": ["[show|open|go to] social [category|tab|mail|emails]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#category/social"}]},
    {"id": "promotions", "say": "Show the Promotions category of the inbox", "phrases": ["[show|open|go to] promotions [category|tab|mail|emails]", "[show|open|go to] promotional (mail|emails)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#category/promotions"}]},
    {"id": "updates", "say": "Show the Updates category of the inbox", "phrases": ["[show|open|go to] updates [category|tab|mail|emails]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#category/updates"}]},
    {"id": "attachments", "say": "Show the mail that has attachments", "phrases": ["[show|open|find] [me] (mail|emails|messages) with (attachments|attachment)", "[show|open|find] [me] (attachments|attached files)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#search/has%3Aattachment"}]},
    {"id": "unread-from", "say": "Show the unread mail from a person", "ask": {"name": "Which words from `request` name the sender, complete and with no extra words?"}, "phrases": ["[show|find] unread (mail|emails|messages) from {name}"], "steps": [{"page": "https://mail.google.com/mail/u/0/#search/from%3A{{name}}%20is%3Aunread"}]},
    {"id": "from", "say": "Show the mail from a person", "ask": {"name": "Which words from `request` name the sender, complete and with no extra words?"}, "phrases": ["[show|find|open|search] [me] [all] (mail|emails|email|messages) from {name}", "[show|find] [me] what {name} (wrote|emailed) [me]", "(search|look) for [mail|emails] from {name}"], "steps": [{"page": "https://mail.google.com/mail/u/0/#search/from%3A{{name}}"}]},
    {"id": "settings-labels", "say": "Open the labels settings", "phrases": ["[open|show|go to] (labels|label settings)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#settings/labels"}]},
    {"id": "label", "say": "Open a label", "ask": {"name": "Which words from `request` name the label, complete and with no extra words?"}, "phrases": ["[show|open|go to] label {name}", "[show|open|go to] {name} label"], "steps": [{"page": "https://mail.google.com/mail/u/0/#label/{{name}}"}]},
    {"id": "compose-to", "say": "Start a new email draft to a person", "ask": {"name": "Which words from `request` name the recipient, complete and with no extra words?"}, "phrases": ["(email|write email to|compose email to|draft email to|new email to|start email to) {name} [about {topic}]", "(write|compose|draft) (message|mail) to {name} [about {topic}]"], "steps": [{"page": "https://mail.google.com/mail/u/0/#inbox?compose=new"}, {"work": true}]},
    {"id": "compose", "say": "Start a new email draft", "phrases": ["(new|compose|write|draft|start) [new] (email|mail|message)", "compose"], "steps": [{"page": "https://mail.google.com/mail/u/0/#inbox?compose=new"}]},
    {"id": "settings-filters", "say": "Open the filters settings", "phrases": ["[open|show|go to] (filters|filter settings|blocked addresses)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#settings/filters"}]},
    {"id": "settings-forwarding", "say": "Open the forwarding and POP/IMAP settings", "phrases": ["[open|show|go to] (forwarding|forwarding settings|imap settings|pop settings)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#settings/fwdandpop"}]},
    {"id": "settings-inbox", "say": "Open the inbox settings", "phrases": ["[open|show|go to] inbox settings"], "steps": [{"page": "https://mail.google.com/mail/u/0/#settings/inbox"}]},
    {"id": "settings-accounts", "say": "Open the accounts and import settings", "phrases": ["[open|show|go to] (accounts and import|account settings)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#settings/accounts"}]},
    {"id": "settings", "say": "Open the general settings", "phrases": ["[open|show|go to] (settings|preferences|general settings)"], "steps": [{"page": "https://mail.google.com/mail/u/0/#settings/general"}]},
    {"id": "search", "say": "Search the mail for words", "ask": {"input": "Which words from `request` are the thing to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] {input}", "look up {input}"], "steps": [{"page": "https://mail.google.com/mail/u/0/#search/{{input}}"}]}
  ]
}
