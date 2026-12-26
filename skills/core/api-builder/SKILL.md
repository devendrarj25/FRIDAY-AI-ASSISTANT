---
name: api-builder
description: Designs a web API contract first (paths, fields, statuses, one error shape), checks it for the usual mistakes, writes it out as OpenAPI 3.1, then builds the handlers and tests from it. Use when the owner wants to build an API, an endpoint or a backend for an app.
license: same as the FRIDAY repository
allowed-tools: tools/data/http-client#request tools/developer/dev-runner#run_tests
metadata:
  title: API builder
  category: developer
  version: 1
---

# API builder

Goal: the contract is agreed before a line of code, and the code cannot drift from it.

## Steps

1. **Ask who calls it and for what.** Write three real calls in words ("the app shows my last ten orders"). Those are the endpoints; more are not needed yet.
2. **Write the contract** as rows: method, path, one line of purpose, auth, query, body, answers. Fields as `"qty":"integer!"`: the `!` means required, `[]` a list. Every endpoint uses the same error shape.
3. **Run `scripts/check-contract.mjs`.** It names double paths, verbs in paths, missing statuses, lists without a limit and mixed styles, and gives the OpenAPI 3.1 file. Settle each point or say why not.
4. **Show him the contract** as a small table with one example a call. Changes are cheap now.
5. **Choose the stack he has.** Look at the project first; a new framework needs a reason.
6. **Build one endpoint through to the end:** check the input at the door, then the work, then the answer. Tests first: it works, a wrong input (400), no sign-in (401), somebody else's row (403 or 404), not there (404), the same request twice.
7. **Run the tests, start it, call it** with HTTP Client. He says yes before code runs. Then the next endpoint.

## Decisions that are hard to change later

| Question           | Default                                                   |
| ------------------ | --------------------------------------------------------- |
| Names              | things in the plural, small letters: `/orders/{id}/items` |
| Ids                | uuid, not a counter others can guess                      |
| Money              | whole paise as an integer, and the currency               |
| Times              | UTC, `2027-01-31T10:00:00Z`                               |
| Lists              | `limit` and a `cursor`; a hard maximum                    |
| Repeat of a POST   | an `Idempotency-Key` header for payments and orders       |
| Change that breaks | a new version beside the old one, with an end date        |

## Safety

- Check on every call that the row belongs to the caller. A right id is no right.
- Take only the fields you listed; never pass the body straight into the database.
- Parameters in SQL, never glued strings. A limit on calls and on body size.
- Errors tell the caller what to change, and never a trace, a path or a query.
- Secrets come from the environment. None stands in code, logs or examples.

## Checks before the answer goes out

- [ ] The contract check is clean, or each open point is explained.
- [ ] Each status in the contract has a test that ran.
- [ ] The example calls were really made, and their answers are shown.
