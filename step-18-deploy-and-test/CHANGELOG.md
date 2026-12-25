# Changelog

What changed for the people who use the server, newest first. Versions follow `package.json`: the middle number is the bootcamp step.

## 0.18.0, 2026-12-25

The first version with a staging server in front of production.

**Changed**

- Asking about an import or a report before you have started one is now a normal answer. Apps used to mark it as "Failed".
- `get_import_status` and `get_report_status` have a new field, `started`. When it is `false`, the other fields are left out. When it is `true`, they are all there, as before.
- The server gives its environment in its name, so an app shows whether it is connected to staging or production.

**For whoever runs the server**

- Dev, staging and production are separate: each has its own databases, queues, settings and secrets.
- Every push is tested. `main` goes to staging, where a real model answers 30 test prompts. Production needs a person's approval.
