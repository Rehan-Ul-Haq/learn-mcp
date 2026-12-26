# Changelog

What changed for the people who use the server, newest first. Versions follow `package.json`: the middle number is the bootcamp step.

## 0.20.0, not released yet

**Added**

- Three plans for a company: Free, Pro ($29 a month) and Team ($99 a month), at `/plans`. Payment is in Stripe's test mode, so no real money moves.
- A company admin chooses, changes or cancels a plan on that page. Payment happens on Stripe's own pages, never in the chat.

## 0.19.1, 2026-12-26

**Fixed**

- A dashboard no longer compares a period with one your records don't fully cover. It said "up 912.4%" when the earlier half-year had only its last month. Now it says why there is no comparison.

**Changed**

- The tools' descriptions send questions about slow products, repeat customers, price changes, and an import and a draft together, to the dashboard rather than to a text answer.
- A one-month review dashboard reminds the app to look at the month's large orders too.

## 0.19.0, 2026-12-26

**Added**

- `show_dashboard`: one screen that answers an open question, such as "how did we do last quarter?". The app chooses the parts and the server fills in every figure. The period can be changed on the screen.
- A sales forecast. It is a simple projection, and says so.
- Screens for answers that had none: customers who stopped ordering, slow products, one-time and repeat customers, price changes, sales by city or category, and your latest import and draft order together.

**Changed**

- `monthly-sales-review` 2.0.0 uses one dashboard instead of three charts. The change from the month before now comes from the server.
- After you change the period, the grouping or the page on a screen, the app knows what the screen shows now.
- Charts are drawn at the width of the screen, so their labels can be read on a phone.

## 0.18.0, 2026-12-25

The first version with a staging server in front of production.

**Changed**

- Asking about an import or a report before you have started one is now a normal answer. Apps used to mark it as "Failed".
- `get_import_status` and `get_report_status` have a new field, `started`. When it is `false`, the other fields are left out. When it is `true`, they are all there, as before.
- The server gives its environment in its name, so an app shows whether it is connected to staging or production.

**For whoever runs the server**

- Dev, staging and production are separate: each has its own databases, queues, settings and secrets.
- Every push is tested. `main` goes to staging, where a real model answers 30 test prompts. Production needs a person's approval.
