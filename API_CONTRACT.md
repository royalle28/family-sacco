# Family SACCO API Contract (v0.4, BE-02)

For FE-01/FE-02 and BE-03. Items marked **PROPOSED** need sign-off. **LOCKED** items are PM decisions.

**Implemented in Code.gs:** GET, `getData`, `getMemberSummary`, `recordContribution`, `recordLoan`, `recordLoanPayment`, `recordBankCharge`.
Every other action is specified only and returns `UNKNOWN_ACTION`.

## 1. Conventions

- One Apps Script Web App URL (`API_URL`).
- Every response: `{ "ok": boolean, "action": string, "data": object, "error": string|null }`.
  On failure `data` is `{}` and `error` is `"CODE: message"` (field errors: `"VALIDATION: field: message"`). Branch on `ok` and `CODE`.
- **POST:** JSON string with `Content-Type: text/plain;charset=utf-8` (avoids a CORS preflight).
- POST body: `{ "action", "token", "email"?, "requestId"?, "data": {} }`. If `email` is sent it must match the token's member.
- Money: whole KES. Dates: `YYYY-MM-DD`. Periods: `YYYY-MM`.
- Row keys match sheet headers exactly. Empty cells are `""`.
- The server assigns IDs, aliases, statuses and `Confirmed_By`.
- `recordContribution` runs under `LockService` (`BUSY` if unavailable). Future writes must too.

## 2. Identity and roles (**LOCKED**)

Each member has a secret token in Script Properties, `TOKEN_M01` to `TOKEN_M07` (never in a sheet or repo). The server resolves token to the `Members` row and requires `Status = Active`. Treasurer actions require `Role = "Treasurer"`.

## 3. Reads

- `GET API_URL?tab=<name|all>&token=<token>`, `action: "getTab"`.
- `POST getData`: same data as `tab=all`.

`data` holds `viewer` `{Member_ID, Alias, Full_Name, Role}` (greet with `Full_Name`), `generatedAt`, the tabs, `memberSummaries`, `pool` and `analytics`. `GET` with a single tab omits `pool` and `analytics`. `Dashboard` is not exposed (**LOCKED**).

**Role scoping.** Treasurer sees everything. A Member gets:
- own rows only in `Members`, `Contributions`, `Loans`, `Loan_Payments`, `memberSummaries`;
- `pool` and `analytics` group totals (in a 7-person group, a change in a total can still hint at who borrowed or paid);
- other people's loan polls with `Title_or_Question = "Loan request"` and blank `Created_By`;
- blank `Bank_Log.Notes`, and no `Treasurer_Email` in `Config`.

Forum posts and comments stay visible to all.

### getMemberSummary
Request: a member reference (section 6). Members may only read their own, and may send `{}`.
Response: `{ "summary": Summary }`

```json
{ "memberId": "M02", "alias": "Member 2", "fullName": "John Maina",
  "lastPaidPeriod": "2026-02",
  "unpaidMonths": [{ "period": "2026-03", "expected": 300, "paid": 0, "due": 300 }],
  "prepaidMonths": [{ "period": "2027-01", "paid": 300 }],
  "expectedTotal": 14300, "paidTotal": 11300, "arrearsBalance": 3000,
  "creditBalance": 0, "overpaymentBalance": 0,
  "activeLoan": null, "lastLoan": null, "loanEligible": false }
```
(Arrays are shortened or illustrative.) Loan objects are enriched (section 4).

## 4. Derived values

- **Contribution rate for a month:** latest `Config` row with key `Contribution_Rate_Initial`, `Contribution_Rate_Current` or `CONTRIBUTION_AMOUNT` and `Effective_Date` <= the 1st of that month.
- `Expected_Total`: sum of rates from `Join_Date` month through the current month, with or without a row.
- `creditBalance`: sum of `Amount_Paid` on `Credit` rows.
- `arrearsBalance`: total due on unpaid months minus credit. If no month is unpaid, it is minus (credit + money in future months).
- `overpaymentBalance`: credit + money in future months.
- `lastPaidPeriod`: latest fully paid month (may be in the future).
- `Loan_Eligible`: active, `arrearsBalance <= 0`, and no loan in `Polling`, `Pending_Vote`, `Awaiting_Treasurer` or `Active`.
- API `Members` rows return these computed values, not the sheet formulas.

### Loan objects
`Loans` row plus `paidTotal`, `balanceRemaining` (>= 0; `outstanding` is an alias), `interestAmount` = `Total_Repayable - Requested_Amount`, `repaymentPct` (0-100, 1 decimal), `payments` (newest first). `Paid` and `Cleared` are read and stored as `Repaid`.

### `pool`
"Disbursed" means status `Active` or `Repaid`.

| Field | Formula |
|---|---|
| `contributionsPaid` | all `Contributions.Amount_Paid` |
| `loansDisbursed` | `Requested_Amount` of disbursed loans |
| `loanPaymentsTotal` | all `Loan_Payments.Amount_Paid` |
| `expectedInterest` | sum of `max(0, Total_Repayable - Requested_Amount)`, disbursed |
| `realizedInterest` | sum of `max(0, paidTotal - Requested_Amount)`, disbursed |
| `outstandingTotal` | `balanceRemaining` of `Active` loans |
| `activeLoans` | count of `Active` loans |
| `bankChargesTotal` | all charge rows |
| `netInterestAfterFees` | `expectedInterest - bankChargesTotal` |
| `availablePool` | `contributionsPaid - loansDisbursed + loanPaymentsTotal - bankChargesTotal` |
| `netSaccoValue` | `contributionsPaid + expectedInterest - bankChargesTotal` (includes interest not yet received) |
| `latestActualBankBalance`, `latestActualBankBalanceDate` | newest non-charge `Bank_Log` row with an actual balance, else `null` |
| `bankVariance`, `unexplainedVariance` | actual - `availablePool` (same value), else `null`. Negative means cash is missing or a fee is unlogged |

The variance compares that balance with **today's** pool, so later transactions show up in it.

### `analytics`
`monthlyContributions`, `monthlyRepayments`, `monthlyCharges`: arrays of `{ "month": "YYYY-MM", "amount": number }`, same zero-filled months, by date the money moved. Contributions use the dated `[req:]` tags; untagged money uses the row's `Payment_Date`.

## Bank_Log charge convention
One charge per row; no new columns.

| Column | Value |
|---|---|
| `Log_ID` | `BC0001`... (the `BC` prefix marks a charge) |
| `Date` | date of the charge |
| `Expected_Balance`, `Actual_Bank_Balance` | blank |
| `Difference` | **negative** amount, e.g. `-33` |
| `Confirmed_By` | Treasurer `Member_ID` |
| `Notification_Sent` | `NA` |
| `Notes` | description, plus `[req:<id>]` |

## 5. Enums

| Field | Values |
|---|---|
| Contribution `Status` | `Paid`, `Partial`, `Missed`, `Credit` (**new**) |
| Loan `Status` | `Pending_Vote`, `Awaiting_Treasurer`, `Active`, `Declined`, `Repaid` |
| `Payment_Plan` | `Monthly`, `Weekly` |
| Poll `Status` / `Result` | `Open`, `Closed` / `""`, `Passed`, `Failed`, `Tie` |
| Forum `Type` | `Announcement`, `Event`, `Discussion` |

## 6. POST actions

Errors: `UNAUTHORIZED`, `FORBIDDEN`, `VALIDATION`, `NOT_FOUND`, `UNKNOWN_ACTION`, `BUSY`, `DUPLICATE`, `PARTIAL_WRITE`, `ACTIVE_LOAN`, `INVALID_STATE`, `OVERPAYMENT`, `SHEET_DATA`, `SERVER_ERROR`.

### Member reference
Any of `memberId`, `Member_ID`, `member_id`, `member`, `alias`, `Alias`, `memberLabel`. The value may be an ID, alias, full name or label (`"Member 2 (M02)"`, `"M02 - John Maina"`). Case and spacing are ignored. Conflicting or ambiguous values are rejected.

### recordContribution (Treasurer)
Request: member reference*, `amount`|`Amount_Paid`*, `paymentDate`|`Payment_Date`*, `notes`|`Notes`, `period`|`Period`, top-level `requestId`.

- `amount`: positive whole number. Date: real, not in the future.
- `period` is optional and advisory (format checked). If no money reaches it, `warnings` says so.
- Money plus existing credit fills unpaid months oldest first (partial allowed), then future months in full only. The remainder becomes credit.
- At most 24 months ahead.
- Due months with no row get one (`Missed` if unpaid).
- **Credit storage:** one row per member with `Status = Credit`, blank `Period`, `Expected_Amount = 0`, `Amount_Paid = balance`. It is applied at the member's next payment, not automatically.
- **Idempotency:** touched rows get `[req:<id> <delta>/<amount> <Member_ID>]` in `Notes`. Repeating a `requestId` returns `replayed: true` and writes nothing, with no time limit. The same ID with another amount or member is rejected. Do not edit these tags.
- Without `requestId`, the same member, amount and date is rejected as `DUPLICATE`.

Response: `{ "rows": [ContributionRow], "member": MemberRow, "summary": Summary, "replayed": boolean, "warnings": [string] }`

### updateConfig (Treasurer, not implemented)
`key`*, `value`*, `effectiveDate`*, `notes`. Keys: `CONTRIBUTION_AMOUNT`, `Loan_Interest_Rate_Pct`, `Loan_Poll_Duration_Days` (**PROPOSED**, matches the sheet). Appends a row. Contribution changes are dated the 1st, not before the current month. Response: `{ "row" }`

### updateBankBalance (Treasurer, not implemented)
`actualBalance`*, `notes`. Server computes expected and difference, logs, emails active members; failed email gives `Notification_Sent: false`. Response: `{ "row" }`

### requestLoan (self, not implemented)
`amount`*, `reason`* (1-300), `paymentPlan`*. Errors `ARREARS`, `ACTIVE_LOAN`. `Total_Repayable = round(amount * (1 + rate/100))`. Creates loan and poll. Response: `{ "loan", "poll" }`

### castVote (not implemented)
`pollId`*, `vote`* (`Yes`/`No`). Errors `SELF_VOTE`, `POLL_CLOSED`, `ALREADY_VOTED`. Voter IDs kept in `VOTED_<Poll_ID>` Script Properties (**LOCKED**). Closes at deadline or when all have voted, then `Awaiting_Treasurer`.

### treasurerLoanVerdict (Treasurer, not implemented)
`loanId`*, `verdict`* (`Approve`/`Decline`), `note` (required to decline). Verdict is final, including 3-3. **Treasurer's own loan (LOCKED):** the other 6 decide; 4+ `Yes` approves, else declined. Response: `{ "loan" }`

### recordBankCharge (Treasurer)
Request: `amount`* (> 0, up to 2 decimals), `description`*, `date` (default today, not future), top-level `requestId`. Without `requestId`, the same amount, date and description is `DUPLICATE`.

Response: `{ "charge": BankLogRow, "pool": Pool, "replayed": boolean }`

### recordLoan (Treasurer)
For legacy and off-poll loans. Request: member reference*, `requestedAmount`*, `reason`*, `interestRatePct`, `totalRepayable`, `startDate` (default today, not future), `endDate`, `status` (default `Active`; or `Polling`, `Pending_Vote`, `Awaiting_Treasurer`, `Repaid`, `Paid`, `Cleared`, `Declined`), `paymentPlan`, `notes`.
- Rate if omitted: implied by `totalRepayable`, else Config `Loan_Interest_Rate_Pct`.
- `Payment_Plan` holds `[Monthly|Weekly | ]Start: date | End: date`. `Request_Date` = start; `Poll_Deadline` = end or start. `notes` goes to `Treasurer_Verdict_Note`.
- One open loan per member (`ACTIVE_LOAN`). Same member, amount and start date is `DUPLICATE`. No poll is created.

Response: `{ "loan": LoanRow, "memberId": string }`

### recordLoanPayment (Treasurer)
Request: `loanId`*, `amount`*, `paymentDate`*, `notes`, top-level `requestId`.
- Loan status must be `Active`, `Paid`, `Cleared` or `Repaid`. No overpayment.
- An `Active` loan becomes `Repaid` when fully repaid.
- Without `requestId`, the same loan, amount and date is `DUPLICATE`.

Response: `{ "payment": LoanPaymentRow, "summary": Summary, "replayed": boolean }`

### postForumComment (not implemented)
`message`* (1-500), `itemId` or `title`*. Author from token. Escape leading `= + - @`.

## 7. Open questions

1. Is the current month due from the 1st? Code assumes yes.
2. Confirm the interest rate (sheet says 10, noted as a value to enter).
3. Sign off **PROPOSED** items and the `Credit` status.
