---
name: contacts
description: Contacts — new contact card, new list or smart list, lists sidebar, my card, search, import, export vCard, settings
---

{
  "app": "Contacts",
  "ids": ["com.apple.AddressBook"],
  "names": ["apple contacts", "contacts app", "address book"],
  "everyday": true,
  "flows": [
    {"id": "add-contact", "say": "Start a new contact card and fill in the details asked for", "ask": {"details": "Which words from `request` give the new contact's name, number, email or other details?"}, "phrases": ["(new|add|create|make|save) [new] (contact|card|person|number) (for|called|named|with) {details}"], "steps": [{"menu": ["File → New Card", "File → New Contact"], "keys": "cmd+n"}, {"work": true}]},
    {"id": "new-contact", "say": "Start a new contact card", "phrases": ["(new|add|create|make) [new] (contact|card|person|entry)"], "steps": [{"menu": ["File → New Card", "File → New Contact"], "keys": "cmd+n"}]},
    {"id": "new-smart-list", "say": "Start a new smart list", "phrases": ["(new|add|create|make) [new] smart (list|group)"], "steps": [{"menu": ["File → New Smart List…"], "keys": "cmd+opt+n"}]},
    {"id": "new-list", "say": "Start a new list of contacts", "phrases": ["(new|add|create|make) [new] (list|group|contact list|contact group)"], "steps": [{"menu": ["File → New List", "File → New Group"]}]},
    {"id": "show-lists", "say": "Show the lists sidebar", "phrases": ["(show|open) (lists|groups|sidebar)"], "steps": [{"menu": ["View → Show Lists", "View → Show Groups"], "else": "The lists are already showing in Contacts."}]},
    {"id": "hide-lists", "say": "Hide the lists sidebar", "phrases": ["(hide|close) (lists|groups|sidebar)"], "steps": [{"menu": ["View → Hide Lists", "View → Hide Groups"], "else": "The lists are already hidden in Contacts."}]},
    {"id": "my-card", "say": "Go to my own contact card", "phrases": ["(show|open|go to) (own card|own contact|me|myself)"], "steps": [{"menu": ["Card → Go to My Card"], "keys": "cmd+shift+m"}]},
    {"id": "import", "say": "Open the import dialog for contact files", "phrases": ["import [vcard|vcards|cards|file]"], "steps": [{"menu": ["File → Import…"], "keys": "cmd+o"}]},
    {"id": "export-vcard", "say": "Export the selected contacts as a vCard", "phrases": ["export [it|them|contact|card|cards|selected] [as|to] (vcard|v card|vcf)", "export [contact|card|cards]"], "steps": [{"menu": ["File → Export → Export vCard…"]}]},
    {"id": "settings", "say": "Open the settings of Contacts", "phrases": ["[open|show|go to] (settings|preferences)"], "steps": [{"menu": ["Contacts → Settings…", "Contacts → Preferences…"], "keys": "cmd+comma"}]},
    {"id": "search-box", "say": "Go to the search field", "phrases": ["search", "(open|show|go to) search [box|field|bar]"], "steps": [{"menu": ["Edit → Find → Find"], "keys": "cmd+f"}]},
    {"id": "search", "say": "Search the contacts", "ask": {"input": "Which words from `request` are the name or detail to search for, complete and with no extra words?"}, "phrases": ["(search|look) [for] {input}", "(find|look up) [contact|card|number for|details for] {input}"], "steps": [{"type": "{{input}}", "via": ["Edit → Find → Find"], "submit": true}]}
  ]
}
