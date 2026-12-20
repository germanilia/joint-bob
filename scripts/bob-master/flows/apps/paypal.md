---
name: paypal
description: PayPal website — account summary, activity; never sends or pays
---

{
  "app": "PayPal",
  "names": ["pay pal"],
  "sites": ["paypal.com"],
  "flows": [
    {"id": "activity", "say": "Show the activity and transactions", "phrases": ["[show|open|go to|view] (activity|transactions|transaction history|payment history)"], "steps": [{"page": "https://www.paypal.com/myaccount/transactions/"}]},
    {"id": "summary", "say": "Show the account summary", "phrases": ["[show|open|go to|view] (summary|account|account summary|balance|home)"], "steps": [{"page": "https://www.paypal.com/myaccount/summary"}]}
  ]
}
