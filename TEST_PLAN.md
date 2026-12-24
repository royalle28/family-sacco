# Family SACCO End-to-End Test Plan (QA-02)

**Before testing:** use a *copy* of the sheet with its own Web App. Use test email addresses you can open. Set contribution `300`, interest `10` (placeholder), poll window `7`. Each test starts from members with no arrears and no loans unless it says otherwise. To close a poll early, edit its `Deadline` and the loan's `Poll_Deadline` to a past time.

| # | Flow | Steps | Pass when | ✓ |
|---|---|---|---|---|
| 1 | Partial payment | Member owes one month (300). Treasurer records 100. | Row is `Partial`, arrears 200. Recording 200 more updates the same row to `Paid`, arrears 0. | ☐ |
| 2 | Advance payment split | Record 700 for a fully paid-up member. | Next months show 300 `Paid`, 300 `Paid`, 100 `Partial`. Arrears -700. | ☐ |
| 3 | Bank balance email | Treasurer enters a balance 50 below expected, with a note. Set one test member to not `Active`. | `Bank_Log` shows difference -50 and `Notification_Sent` TRUE. Every active member gets the email; the inactive one does not. A non-Treasurer attempt returns `FORBIDDEN`. | ☐ |
| 4 | Arrears loan block | Member with arrears requests a loan. | `ARREARS`; no loan or poll is created. | ☐ |
| 5 | Active loan block | Request a second loan while the first is pending, then again while `Active`. | `ACTIVE_LOAN` both times. | ☐ |
| 6 | Self-vote block | Borrower votes on own poll. | `SELF_VOTE`; counts unchanged. | ☐ |
| 7 | Duplicate vote block | Member votes, reloads, votes the other way. | `ALREADY_VOTED`; counts unchanged; ID appears once in `VOTED_<Poll_ID>`. | ☐ |
| 8 | 3–3 tie-breaker | Member's loan gets 3 Yes, 3 No (Treasurer votes too). Treasurer gives a verdict. Run once to approve, once to decline. | Result `Tie`, status `Awaiting_Treasurer`. Approve gives `Active`. Decline without a note is rejected; with a note gives `Declined`. | ☐ |
| 9 | Treasurer's own loan | Treasurer requests. Run A: 4 Yes, 2 No. Run B: 3 Yes, 3 No. Run C: 3 Yes, deadline passes. | A is `Active`; B and C are `Declined`. Treasurer's vote returns `SELF_VOTE`; verdict returns `SELF_VERDICT`. | ☐ |
| 10 | Repayment auto-clear | Active loan of 5,000 (repayable 5,500). Record 1,100, then try 5,000, then record 4,400. | After 1,100: outstanding 4,400, `Active`. 5,000 returns `OVERPAYMENT`. After 4,400: `Repaid`, and member can borrow again if not in arrears. | ☐ |

### Treasurer entry, credit and phone checks

Setup for 11-14: contribution `300`, a test member with alias `Amani` who is paid up to the current month, with no later rows. Examples assume the current month is December 2026.

| # | Flow | Steps | Pass when | ✓ |
|---|---|---|---|---|
| 11 | Alias lookup | As Treasurer, open Dashboard, choose `Amani` under Record contribution. | Badges show last paid `Dec 2026`, loan status and `Autofilled: Jan 2027`. Month is a list of `YYYY-MM` values, not a text box. Amount is editable. Changing member updates all of them. | ☐ |
| 12 | 1,000 split + 100 carryover | Choose `Amani`, type `1000`. Tap each preview line, oldest first, pressing Record contribution after each. | Preview shows Jan, Feb, Mar 2027 at 300 and Apr 2027 at 100 (carryover). After each save the member and remaining amount stay filled in. Four rows exist, totalling 1,000. | ☐ |
| 13 | Credit, both roles | After 12, view Dashboard and Contributions as Treasurer, then as Amani. | Treasurer sees "Amani: KES 1,000 paid ahead: covers Jan 2027 to Mar 2027, plus KES 100 carried toward Apr 2027". Amani sees the same as "You" and no other member's credit. | ☐ |
| 14 | Validation | Choose a month marked `(paid)` and press Record. Then try amounts blank, `0` and `10.5`. | Nothing is saved. The field is marked and a message explains why. | ☐ |
| 15 | Phone layout | At 320 px and 390 px width (or two real phones), open every tab, the loan dialog and the Treasurer console, in light and dark mode. | The page never scrolls sideways (the tab bar may scroll by itself). | ☐ |
| 16 | Apps Script redeployment | Note the `/exec` URL. Paste the new code, then Manage deployments, New version, Deploy. Reload the site. | URL unchanged, sign-in and one save work, and a request with a wrong code is rejected. | ☐ |

**Result:** ___ / 16 passed. Tester: ______ Date: ______
Record each failure with the flow number, what you did, and the exact error shown.
