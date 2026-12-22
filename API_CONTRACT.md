# Family SACCO API Contract (v0.2, QA-02)

For FE-01/FE-02 and BE-02/BE-03. Sample payload: `mock-data.json`.
Items marked **PROPOSED** still need sign-off. **LOCKED** items are PM decisions.

## 1. Conventions

- One Apps Script Web App URL (`API_URL`).
- Every response: `{ "ok": boolean, "action": string, "data": object, "error": string|null }`.
  On failure `ok` is `false`, `data` is `{}`, and `error` is `"CODE: readable message"`. Branch on `ok` and `CODE`, not HTTP status (Apps Script returns 200).
- **POST:** send a JSON string with header `Content-Type: text/plain;charset=utf-8`. `application/json` triggers a CORS preflight that Apps Script cannot answer.
- POST body: `{ "action": "...", "token": "...", "requestId": "uuid", "data": {} }`.
  A repeated `requestId` within 10 minutes returns the first result and writes nothing (double-tap protection, **PROPOSED**).
- Money: whole KES, numbers. Dates: `YYYY-MM-DD`. Periods: `YYYY-MM`. Date-times: ISO 8601, `+03:00`.
- Row keys match the sheet column headers exactly. Empty cells are `""`.
- Server assigns all IDs, aliases, totals, statuses and `Confirmed_By`. It ignores client values for these.
- All writes run under `LockService`.

## 2. Identity and roles (**LOCKED**)

A member ID sent by the browser can be faked. Each member gets a secret token/PIN, stored in PropertiesService as `TOKEN_M01` to `TOKEN_M07` (never in a sheet or the repo). Use long random values. The server resolves token → `Member_ID` → `Members` row, and requires `Status = Active`. Treasurer actions require `Role === "Treasurer"`. Hiding buttons in the UI is not enough.

## 3. GET

`GET API_URL?tab=<name>&token=<token>`

`tab`: `Config`, `Members`, `Contributions`, `Loans`, `Loan_Payments`, `Polls_Votes`, `Bank_Log`, `Forum_Events`, or `all`.

Response (`action: "getTab"`):

```json
{ "ok": true, "action": "getTab",
  "data": { "viewer": { "Member_ID": "M01", "Role": "Treasurer" },
            "generatedAt": "2026-12-22T09:00:00+03:00",
            "Members": [] },
  "error": null }
```

`tab=all` returns every tab key, as in the mock. **PROPOSED:** non-Treasurers receive `Email` only on their own row.

## 4. Derived values

- **Rate in force:** the latest `Config` row for the key with `Effective_Date` <= the date concerned.
- `Expected_Total`: sum of the contribution rate for every month from `Join_Date` through the current month.
- `Arrears_Balance = Expected_Total - Paid_Total`. Negative means paid in advance.
- `Loan_Eligible`: `Arrears_Balance <= 0` and no loan in `Pending_Vote`, `Awaiting_Treasurer` or `Active`.
- Loan outstanding: `Total_Repayable` minus the sum of its `Loan_Payments`.
- `Expected_Balance`: all `Paid_Total` + all loan payments - principal of `Active` and `Repaid` loans.

Contribution rows in the mock are a sample; `Members` totals cover the full history.

## 5. Enums

| Field | Values |
|---|---|
| Contribution `Status` | `Paid`, `Partial`, `Missed` |
| Loan `Status` | `Pending_Vote`, `Awaiting_Treasurer`, `Active`, `Declined`, `Repaid` |
| `Payment_Plan` | `Monthly`, `Weekly` |
| Poll `Status` / `Result` | `Open`, `Closed` / `""`, `Passed`, `Failed`, `Tie` |
| Forum `Type` | `Post`, `Event` |

## 6. POST actions

Common errors: `UNAUTHORIZED`, `FORBIDDEN`, `VALIDATION`, `NOT_FOUND`, `UNKNOWN_ACTION`, `BUSY`.
Each success echoes `action` and returns the `data` shown. "Row" means the full sheet row.

### recordContribution (Treasurer)
Request: `memberId`*, `amount`*, `paymentDate`*, `notes`.
- Active member; `amount` a positive integer; date not in the future.
- Allocation: oldest unpaid or partial month first, then future months at the rate in force for each. One row per member and period; a top-up updates `Amount_Paid` and `Payment_Date` and appends to `Notes`.
- Advance money is split into separate monthly rows. The last row may be `Partial`.

Response: `{ "rows": [ContributionRow], "member": MemberRow }`

### updateConfig (Treasurer)
Request: `key`*, `value`*, `effectiveDate`*, `notes`.
- `key` is `CONTRIBUTION_AMOUNT` (integer > 0), `LOAN_INTEREST_RATE_PCT` (>= 0) or `POLL_WINDOW_DAYS` (integer >= 1).
- Appends a row; history is never overwritten.
- A contribution change must be dated the 1st of a month, and not earlier than the current month (**PROPOSED**).
- Existing loans and polls keep their rate and deadline. Already-paid advance months are re-evaluated and may become `Partial`.

Response: `{ "row": ConfigRow }`

### updateBankBalance (Treasurer)
Request: `actualBalance`* (>= 0), `notes` (required if the difference is not 0, **PROPOSED**).
- Server computes `Expected_Balance` and `Difference = actual - expected`.
- Logs the row, then emails all `Active` members. A failed email keeps the row with `Notification_Sent: false`.

Response: `{ "row": BankLogRow }`

### requestLoan (any member, for self)
Request: `amount`*, `reason`*, `paymentPlan`*.
- Positive integer; reason 1–300 characters; plan from the enum.
- `ARREARS` if `Arrears_Balance > 0`. `ACTIVE_LOAN` if a loan is pending or active.
- Server snapshots the rate: `Total_Repayable = round(amount * (1 + rate/100))`.
- Creates the loan (`Pending_Vote`) and its poll. Deadline is request time + `POLL_WINDOW_DAYS`.

Response: `{ "loan": LoanRow, "poll": PollRow }`

### castVote (any member)
Request: `pollId`*, `vote`* (`Yes` or `No`).
- `SELF_VOTE` for the borrower. `POLL_CLOSED` after the deadline. `ALREADY_VOTED` for a second vote; votes are final.
- `Polls_Votes` stores counts only, so voter IDs are kept in Script Properties under the poll ID as `VOTED_<Poll_ID>`, a JSON array of `Member_ID`s (**LOCKED**: one vote per member).
- The poll closes at the deadline or once all eligible members have voted; the loan becomes `Awaiting_Treasurer` (for the Treasurer's own loan, see below). Check the deadline on every read and write.

Response: `{ "poll": PollRow }`

### treasurerLoanVerdict (Treasurer)
Request: `loanId`*, `verdict`* (`Approve` or `Decline`), `note` (required to decline).
- Loan must be `Awaiting_Treasurer`, otherwise `INVALID_STATE` (**PROPOSED**: no verdict while voting is open).
- The Treasurer's verdict is final, including on a 3–3 tie.
- `SELF_VERDICT` if the Treasurer is the borrower.
- **Treasurer's own loan (LOCKED):** the other 6 members decide. 4 or more `Yes` approves (`Active`); anything less, including 3–3, is `Declined`. Missing votes are not `Yes`. It is applied when the poll closes and never enters `Awaiting_Treasurer`. **PROPOSED:** if the Treasurer is in arrears at closing, it is `Declined`.
- Recheck arrears before approving. `Approve` sets `Active`; `Decline` sets `Declined`.

Response: `{ "loan": LoanRow }`

### recordLoanPayment (Treasurer)
Request: `loanId`*, `amount`*, `paymentDate`*, `notes`.
- Loan must be `Active`; `amount` a positive integer no larger than the outstanding balance (`OVERPAYMENT`).
- Full repayment sets `Repaid`.

Response: `{ "payment": LoanPaymentRow, "loan": LoanRow, "outstanding": 0 }`

### postForumComment (any member)
Request: `message`* (1–500 characters), and either `itemId` (comment) or `title`* with optional `type` and `eventDate` (new item; `eventDate` required for `Event`).
- Author comes from the token.
- A comment appends a line to `Comments_Summary`: `[YYYY-MM-DD M06] text`. Strip line breaks.
- Prefix text starting with `=`, `+`, `-` or `@` with `'` to block formula injection (apply to every free-text field). Render with `textContent`, not `innerHTML`.

Response: `{ "item": ForumRow }`

## 7. Example

```json
{ "action": "castVote", "token": "<token>", "requestId": "9b1c-example",
  "data": { "pollId": "P002", "vote": "Yes" } }
```
```json
{ "ok": false, "action": "castVote", "data": {},
  "error": "SELF_VOTE: You cannot vote on your own loan." }
```

## 8. Open questions

1. What is the real interest rate? `10` is a placeholder.
2. Is the current month's contribution due from the 1st? This contract assumes yes.
3. Sign off the remaining **PROPOSED** items.

The `Dashboard` tab is not exposed by the API (**LOCKED**).
