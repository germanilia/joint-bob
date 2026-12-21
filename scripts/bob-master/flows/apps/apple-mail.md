---
name: apple-mail
description: Apple Mail — new message, reply and forward drafts, get mail, search, go to mailboxes, mark read, flag, mute, archive, layout, sorting
---

{
  "app": "Apple Mail",
  "ids": ["com.apple.mail"],
  "names": ["mail app"],
  "flows": [
    {"id": "compose-to", "say": "Start a new email and write it with the details asked for", "ask": {"who": "Which words from `request` say who the email is for and what it is about, complete?"}, "phrases": ["(new|compose|write|draft|start) [new] (message|email|mail) (to|for|about) {who}", "(write to|write email to|draft email to) {who}"], "steps": [{"menu": ["File → New Message"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-message", "say": "Open a new email window", "phrases": ["(new|compose|write|draft|start|create) [new] (message|email|mail)", "compose"], "steps": [{"menu": ["File → New Message"], "keys": "cmd+n"}]},
    {"id": "reply-all-with", "say": "Open a reply to everyone and write it as asked", "ask": {"text": "Which words from `request` say what the reply should say?"}, "phrases": ["reply (all|to all|to everyone) (saying|with|that) {text}"], "steps": [{"menu": ["Message → Reply All"], "keys": "cmd+shift+r"}, {"work": true}]},
    {"id": "reply-with", "say": "Open a reply to the sender and write it as asked", "ask": {"text": "Which words from `request` say what the reply should say?"}, "phrases": ["(reply|answer|respond) [to it|to this|to that|to email|to message|to sender] (saying|with|that) {text}"], "steps": [{"menu": ["Message → Reply"], "keys": "cmd+r"}, {"work": true}]},
    {"id": "reply-all", "say": "Open a reply to everyone on the email", "phrases": ["reply (all|to all|to everyone)", "(answer|respond) to (all|everyone)"], "steps": [{"menu": ["Message → Reply All"], "keys": "cmd+shift+r"}]},
    {"id": "reply", "say": "Open a reply to the sender of the email", "phrases": ["(reply|answer|respond) [to it|to this|to that|to email|to message|to sender|to them]"], "steps": [{"menu": ["Message → Reply"], "keys": "cmd+r"}]},
    {"id": "forward-to", "say": "Open a forward of the email and fill it in as asked", "ask": {"who": "Which words from `request` say who to forward it to and any note to add?"}, "phrases": ["forward [it|this|that|email|message] to {who}"], "steps": [{"menu": ["Message → Forward"], "keys": "cmd+shift+f"}, {"work": true}]},
    {"id": "forward", "say": "Open a forward of the email", "phrases": ["forward [it|this|that|email|message]"], "steps": [{"menu": ["Message → Forward"], "keys": "cmd+shift+f"}]},
    {"id": "get-mail", "say": "Check for new email", "phrases": ["(get|check [for]|fetch|download) [new] (mail|email|emails|messages)", "(refresh|reload|sync) [inbox|mail|mailbox]", "any new (mail|email|emails)"], "steps": [{"menu": ["Mailbox → Get New Mail", "Mailbox → Get All New Mail"], "keys": "cmd+shift+n"}]},
    {"id": "online", "say": "Take all accounts online", "phrases": ["(take|bring|put) [all] accounts online", "go online"], "steps": [{"menu": ["Mailbox → Take All Accounts Online"]}]},
    {"id": "inbox", "say": "Go to the Inbox", "phrases": ["[show|open|go to|switch to] inbox", "view (mail|inbox|emails|email|messages)"], "steps": [{"menu": ["Mailbox → Go to Favorite Mailbox → Inbox"]}]},
    {"id": "vips", "say": "Go to the VIPs mailbox", "phrases": ["[show|open|go to|switch to] (vip|vips) [mailbox|mail|email|emails]"], "steps": [{"menu": ["Mailbox → Go to Favorite Mailbox → VIPs", "Mailbox → Go to Favorite Mailbox → VIP"]}]},
    {"id": "flagged", "say": "Go to the Flagged mailbox", "phrases": ["[show|open|go to|switch to] flagged [mailbox|mail|email|emails|messages]"], "steps": [{"menu": ["Mailbox → Go to Favorite Mailbox → Flagged"]}]},
    {"id": "drafts", "say": "Go to the Drafts mailbox", "phrases": ["[show|open|go to|switch to] drafts [mailbox|folder]", "[show|open|go to] unsent (drafts|emails|messages)"], "steps": [{"menu": ["Mailbox → Go to Favorite Mailbox → Drafts"]}]},
    {"id": "mark-all-read", "say": "Mark every message in the mailbox as read", "phrases": ["mark (all|everything|all messages|all emails|all mail) [as] read"], "steps": [{"menu": ["Mailbox → Mark All Messages as Read"]}]},
    {"id": "mark-read", "say": "Mark the message as read", "phrases": ["mark [it|this|that|message|email|them] [as] read"], "steps": [{"menu": ["Message → Mark as Read"], "else": "That message is already marked as read."}]},
    {"id": "mark-unread", "say": "Mark the message as unread", "phrases": ["mark [it|this|that|message|email|them] [as] unread", "mark [it|this|that|message|email] as new"], "steps": [{"menu": ["Message → Mark as Unread"], "else": "That message is already marked as unread."}]},
    {"id": "flag", "say": "Flag the message", "phrases": ["flag [it|this|that|message|email|them]"], "steps": [{"menu": ["Message → Flag → Red"]}]},
    {"id": "unflag", "say": "Take the flag off the message", "phrases": ["unflag [it|this|that|message|email|them]"], "steps": [{"work": true}]},
    {"id": "mute", "say": "Mute the conversation", "phrases": ["mute (thread|conversation|message|email)"], "steps": [{"menu": ["Message → Mute"], "else": "That conversation is already muted."}]},
    {"id": "unmute", "say": "Unmute the conversation", "phrases": ["unmute (thread|conversation|message|email)"], "steps": [{"menu": ["Message → Unmute"], "else": "That conversation is not muted."}]},
    {"id": "archive", "say": "Archive the message", "phrases": ["archive (it|this|that|message|email|them|messages|emails|thread|conversation)"], "steps": [{"menu": ["Message → Archive"], "keys": "cmd+ctrl+a"}]},
    {"id": "show-mailboxes", "say": "Show the mailbox list", "phrases": ["(show|open) (mailbox list|mailboxes|folders|sidebar)"], "steps": [{"menu": ["View → Show Mailbox List", "View → Show Sidebar"], "else": "The mailbox list is already showing in Mail."}]},
    {"id": "hide-mailboxes", "say": "Hide the mailbox list", "phrases": ["(hide|close) (mailbox list|mailboxes|folders|sidebar)"], "steps": [{"menu": ["View → Hide Mailbox List", "View → Hide Sidebar"], "else": "The mailbox list is already hidden in Mail."}]},
    {"id": "column-layout", "say": "Switch the column layout on or off", "phrases": ["[use|turn on|turn off|toggle|switch to] column (layout|view)", "(show|hide) (preview|preview pane|side preview|reading pane)"], "steps": [{"menu": ["View → Use Column Layout", "View → Show Side Preview", "View → Hide Side Preview"]}]},
    {"id": "conversations", "say": "Turn grouping by conversation on or off", "phrases": ["[turn on|turn off|toggle] organize by (conversation|thread)", "(group|organize) [messages|emails] by (conversation|thread)", "[turn on|turn off|toggle] (conversation|thread) view", "stop grouping [messages|emails] [by conversation|by thread]"], "steps": [{"menu": ["View → Organize by Conversation"]}]},
    {"id": "sort-date", "say": "Sort the messages by date", "phrases": ["sort [messages|emails|mail|list] by (date|time|newest|oldest)"], "steps": [{"menu": ["View → Sort By → Date"]}]},
    {"id": "sort-from", "say": "Sort the messages by sender", "phrases": ["sort [messages|emails|mail|list] by (sender|from)"], "steps": [{"menu": ["View → Sort By → From"]}]},
    {"id": "sort-subject", "say": "Sort the messages by subject", "phrases": ["sort [messages|emails|mail|list] by (subject|title)"], "steps": [{"menu": ["View → Sort By → Subject"]}]},
    {"id": "sort-unread", "say": "Sort the messages by unread", "phrases": ["sort [messages|emails|mail|list] by (unread|read)", "(put|show) unread [messages|emails] first"], "steps": [{"menu": ["View → Sort By → Unread"]}]},
    {"id": "viewer-window", "say": "Open a new viewer window", "phrases": ["(new|open|another) [new] viewer window", "(new|open|another) [new] (mail|mailbox) window"], "steps": [{"menu": ["File → New Viewer Window"], "keys": "cmd+opt+n"}]},
    {"id": "print", "say": "Open the print dialog for the message", "phrases": ["print [it|this|that|message|email]"], "steps": [{"menu": ["File → Print…"], "keys": "cmd+p"}]},
    {"id": "accounts", "say": "Open the account settings", "phrases": ["[open|show|manage] (accounts|account settings|email accounts|mail accounts)"], "steps": [{"menu": ["Mail → Accounts…"]}]},
    {"id": "settings", "say": "Open the settings of Mail", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Mail → Settings…", "Mail → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the mailbox search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]", "search (mailbox|mail|email|inbox)"], "steps": [{"menu": ["Edit → Find → Mailbox Search"], "keys": "cmd+opt+f"}]},
    {"id": "search", "say": "Search the mailboxes for messages", "ask": {"input": "Which words from `request` are the thing to search the email for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "find [me] [emails|messages|mail] {input}", "search (mail|email|emails|inbox|mailbox) for {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Mailbox Search"], "submit": true}]}
  ]
}
