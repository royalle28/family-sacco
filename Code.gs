/**
 * Family SACCO: Google Apps Script Web App bridge (BE-01 to BE-05)
 *
 * SETUP
 *   1. Open "Family_SACCO_Record_Sheets" > Extensions > Apps Script, paste this file, Save.
 *   2. Run generateMissingTokens() once from the editor (creates TOKEN_<Member_ID>).
 *      Give each member their own token privately. Never commit tokens to GitHub.
 *   3. Deploy > New deployment > Web app. Execute as: Me. Access: Anyone.
 *      Later edits: Deploy > Manage deployments > Edit > New version (same URL).
 *
 * REQUESTS
 *   GET  .../exec?email=..&token=..[&tab=Members]
 *   POST .../exec   body: {"action":"..","email":"..","token":"..","data":{..}}
 *   POST with Content-Type "text/plain;charset=utf-8" (Apps Script cannot answer
 *   a CORS preflight). Action "getData" keeps the token out of the URL.
 */
// Exact tab names and column headers. Columns are matched by header name,
// and this script never writes to the sheet.
var SCHEMA = {
  Config: ['Setting_Key', 'Setting_Value', 'Effective_Date', 'Notes'],
  Members: ['Member_ID', 'Alias', 'Full_Name', 'Email', 'Role', 'Status', 'Join_Date',
    'Expected_Total', 'Paid_Total', 'Arrears_Balance', 'Loan_Eligible'],
  Contributions: ['Tx_ID', 'Member_ID', 'Alias', 'Period', 'Expected_Amount', 'Amount_Paid',
    'Payment_Date', 'Status', 'Confirmed_By', 'Notes'],
  Loans: ['Loan_ID', 'Member_ID', 'Reason', 'Requested_Amount', 'Interest_Rate_Pct',
    'Total_Repayable', 'Payment_Plan', 'Request_Date', 'Poll_Deadline', 'Status',
    'Treasurer_Verdict_Note'],
  Loan_Payments: ['Payment_ID', 'Loan_ID', 'Member_ID', 'Amount_Paid', 'Payment_Date',
    'Confirmed_By', 'Notes'],
  Polls_Votes: ['Poll_ID', 'Type', 'Related_Loan_ID', 'Title_or_Question', 'Created_By',
    'Deadline', 'Votes_Yes', 'Votes_No', 'Status', 'Result'],
  Bank_Log: ['Log_ID', 'Date', 'Expected_Balance', 'Actual_Bank_Balance', 'Difference',
    'Confirmed_By', 'Notification_Sent', 'Notes'],
  Forum_Events: ['Item_ID', 'Type', 'Title', 'Event_Date', 'Author_ID',
    'Message_or_Details', 'Comments_Summary']
};

// Config Setting_Key names. These must match the keys in your Config tab.
var CONFIG_KEYS = {
  contributionInitial: 'Contribution_Rate_Initial',
  contributionCurrent: 'Contribution_Rate_Current',
  interestPct: 'Loan_Interest_Rate_Pct',
  pollDays: 'Loan_Poll_Duration_Days',
  bankBaseline: 'Bank_Baseline_Offset' // optional: opening balance not in the records
};
var PAYMENT_PLANS = ['Monthly', 'Weekly'];
var FORUM_TYPES = ['Post', 'Recommendation', 'Event'];
var MAX_FAILS = 5;
var LOCKOUT_SECONDS = 900;

var ACTIONS = {
  recordContribution: { run: recordContribution_, treasurer: true },
  updateConfig: { run: updateConfig_, treasurer: true },
  updateBankBalance: { run: updateBankBalance_, treasurer: true },
  requestLoan: { run: requestLoan_ },
  castVote: { run: castVote_ },
  treasurerLoanVerdict: { run: treasurerLoanVerdict_, treasurer: true },
  recordLoanPayment: { run: recordLoanPayment_, treasurer: true },
  postForumComment: { run: postForumComment_ }
};

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};
    var ctx = context_();
    authenticate_(ctx, params.email, params.token);
    tryCloseExpired_(ctx);
    return respond_('getData', true, getData_(ctx, params.tab), null);
  } catch (err) {
    return fail_('getData', err);
  }
}

function doPost(e) {
  var action = '';
  try {
    var body;
    try {
      body = JSON.parse((e && e.postData && e.postData.contents) || '{}') || {};
    } catch (parseError) {
      // The parser's own message can quote the body, which holds the token.
      throw appError_('Request body must be valid JSON');
    }
    action = String(body.action || '');
    var isRead = action === 'getData' || action === 'getBankSummary';
    if (!isRead && !Object.prototype.hasOwnProperty.call(ACTIONS, action)) {
      action = '';
      throw appError_('Unknown action');
    }
    var ctx = context_();
    var user = authenticate_(ctx, body.email, body.token);
    var data = body.data || {};

    if (action === 'getData') {
      tryCloseExpired_(ctx);
      return respond_(action, true, getData_(ctx, data.tab), null);
    }
    if (action === 'getBankSummary') {
      return respond_(action, true, getBankSummary_(ctx), null);
    }

    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      // Re-read the member inside the lock so role and arrears are current.
      user = findMember_(ctx, user.Member_ID);
      // updateConfig is exempt so a bad Config row can still be repaired.
      if (action !== 'updateConfig') {
        recalculateMemberBalances_(ctx, true);
        user = findMember_(ctx, user.Member_ID);
      }
      if (ACTIONS[action].treasurer && user.Role !== 'Treasurer') {
        throw appError_('Treasurer only');
      }
      closeExpired_(ctx);
      var result = ACTIONS[action].run(ctx, user, data);
      // The action is saved by now. A refresh problem must not report failure,
      // or the user would retry and record it twice.
      try {
        recalculateMemberBalances_(ctx, true);
      } catch (refreshError) {
        console.error('Balance refresh failed: ' + refreshError.message);
      }
      SpreadsheetApp.flush();
      return respond_(action, true, result, null);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return fail_(action, err);
  }
}

/** Run once from the editor. Existing tokens are left alone. */
function generateMissingTokens() {
  var props = PropertiesService.getScriptProperties();
  table_(context_(), 'Members').rows.forEach(function (m) {
    var key = 'TOKEN_' + m.Member_ID;
    if (!props.getProperty(key)) {
      props.setProperty(key, Utilities.getUuid().replace(/-/g, '').slice(0, 16));
    }
  });
}

function context_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return { ss: ss, tz: ss.getSpreadsheetTimeZone(), props: PropertiesService.getScriptProperties() };
}

function authenticate_(ctx, email, token) {
  email = String(email || '').trim().toLowerCase();
  token = String(token || '');
  if (!email || !token) throw appError_('Unauthorized');

  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('FAIL_' + email)) || 0;
  if (fails >= MAX_FAILS) throw appError_('Too many failed attempts. Try again later.');

  var matches = table_(ctx, 'Members').rows.filter(function (m) {
    return String(m.Email).trim().toLowerCase() === email && m.Status === 'Active';
  });
  var member = matches.length === 1 ? matches[0] : null;
  if (!member || ctx.props.getProperty('TOKEN_' + member.Member_ID) !== token) {
    cache.put('FAIL_' + email, String(fails + 1), LOCKOUT_SECONDS);
    throw appError_('Unauthorized');
  }
  return member;
}

function getData_(ctx, tab) {
  var names = Object.keys(SCHEMA);
  if (tab) {
    if (names.indexOf(tab) === -1) throw appError_('Unknown tab');
    names = [tab];
  }
  var data = {};
  names.forEach(function (name) { data[name] = readTab_(ctx.ss, name, ctx.tz); });
  return data;
}

// ---------------- Balances ----------------

/** Run from the editor to write current balances into Members. */
function syncBalancesNow() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    recalculateMemberBalances_(context_(), true);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

/**
 * Totals for each Active member from their join month (or the month contributions
 * began, if later or if Join_Date is blank) through the current month.
 * With writeSheet true, changed values are written to Members.
 */
function recalculateMemberBalances_(ctx, writeSheet) {
  var current = dayKey_(ctx, new Date()).slice(0, 7);
  var schedule = contributionSchedule_(ctx);
  var members = table_(ctx, 'Members');
  var contributions = table_(ctx, 'Contributions').rows;
  var loans = table_(ctx, 'Loans').rows;

  var results = members.rows.filter(function (m) { return m.Status === 'Active'; })
    .map(function (m) {
      var joined = m.Join_Date ? periodKey_(ctx, m.Join_Date) : '';
      var month = joined > schedule.startMonth ? joined : schedule.startMonth;
      if (!month) {
        throw appError_('Set Effective_Date on ' + CONFIG_KEYS.contributionInitial);
      }
      var expected = 0;
      while (month <= current) {
        expected += schedule.rateFor(month);
        month = nextMonth_(month);
      }
      var paid = contributions.reduce(function (sum, r) {
        if (r.Member_ID !== m.Member_ID || periodKey_(ctx, r.Period) > current) return sum;
        return sum + cellNumber_(r.Amount_Paid, 'Contributions.Amount_Paid');
      }, 0);
      var arrears = money_(expected - paid);
      var open = loans.some(function (l) { return l.Member_ID === m.Member_ID && isOpenLoan_(l); });
      var values = {
        Expected_Total: money_(expected),
        Paid_Total: money_(paid),
        Arrears_Balance: arrears,
        Loan_Eligible: arrears <= 0 && !open ? 'Yes' : 'No'
      };
      if (writeSheet) {
        Object.keys(values).forEach(function (column) {
          if (m[column] !== values[column]) set_(members, m, column, values[column]);
        });
      }
      values.Member_ID = m.Member_ID;
      return values;
    });
  return results;
}

/** Opening offset + contributions - loan principal paid out + loan repayments. */
function computeExpectedBankBalance_(ctx, baselineOffset) {
  var offset = cellNumber_(baselineOffset, CONFIG_KEYS.bankBaseline);
  function total(tab, column, include) {
    return money_(table_(ctx, tab).rows.reduce(function (sum, r) {
      return include && !include(r) ? sum : sum + cellNumber_(r[column], tab + '.' + column);
    }, 0));
  }
  var contributions = total('Contributions', 'Amount_Paid');
  var loansOut = total('Loans', 'Requested_Amount', function (l) {
    return l.Status === 'Approved' || l.Status === 'Cleared';
  });
  var repayments = total('Loan_Payments', 'Amount_Paid');
  return {
    expectedBalance: money_(offset + contributions - loansOut + repayments),
    baselineOffset: offset,
    totalContributions: contributions,
    totalLoansOut: loansOut,
    totalRepayments: repayments
  };
}

function getBankSummary_(ctx) {
  var row = table_(ctx, 'Config').rows.filter(function (r) {
    return r.Setting_Key === CONFIG_KEYS.bankBaseline;
  })[0];
  var summary = computeExpectedBankBalance_(ctx, row ? row.Setting_Value : 0);
  summary.asOf = dayKey_(ctx, new Date());
  return summary;
}

// ---------------- Actions ----------------

/** data: { memberId, payments: [{ period: "YYYY-MM", amount, paymentDate?, notes? }] } */
function recordContribution_(ctx, user, data) {
  var member = findMember_(ctx, required_(data.memberId, 'memberId'));
  var schedule = contributionSchedule_(ctx);
  var joined = member.Join_Date ? periodKey_(ctx, member.Join_Date) : '';
  var list = data.payments;
  if (!Array.isArray(list) || !list.length || list.length > 60) {
    throw appError_('payments must contain 1 to 60 items');
  }
  var t = table_(ctx, 'Contributions');
  var paid = {};
  var seen = {};
  t.rows.forEach(function (r) {
    if (r.Member_ID !== member.Member_ID) return;
    var p = periodKey_(ctx, r.Period);
    seen[p] = true;
    paid[p] = money_((paid[p] || 0) + Number(r.Amount_Paid || 0));
  });

  // Validate every item before writing any of them.
  var nextId = idMaker_(t, 'Tx_ID', 'T');
  var records = list.map(function (item) {
    if (!item || typeof item !== 'object') throw appError_('Each payment must be an object');
    var period = String(item.period || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw appError_('period must be YYYY-MM');
    var amount = positive_(item.amount, 'amount');
    if (joined && period < joined) throw appError_(period + ' is before the member joined');
    var expected = schedule.rateFor(period);
    var total = money_((paid[period] || 0) + amount);
    if (total > expected) {
      throw appError_(period + ' would be overpaid; split the advance into separate months');
    }
    var record = {
      Tx_ID: nextId(), Member_ID: member.Member_ID, Alias: text_(member.Alias),
      Period: text_(period),
      // Expected only on a period's first row, so column sums are not doubled.
      Expected_Amount: seen[period] ? 0 : expected,
      Amount_Paid: amount, Payment_Date: date_(ctx, item.paymentDate),
      Status: total >= expected ? 'Paid' : 'Partial',
      Confirmed_By: user.Member_ID, Notes: text_(item.notes)
    };
    paid[period] = total;
    seen[period] = true;
    return record;
  });
  records.forEach(function (r) { append_(t, r); });
  return { txIds: records.map(function (r) { return r.Tx_ID; }) };
}

/** data: { key, value, effectiveDate? }. effectiveDate picks the row if a key repeats. */
function updateConfig_(ctx, user, data) {
  var t = table_(ctx, 'Config');
  var rows = t.rows.filter(function (r) { return r.Setting_Key === data.key; });
  if (data.effectiveDate) {
    rows = rows.filter(function (r) { return dayKey_(ctx, r.Effective_Date) === data.effectiveDate; });
  }
  if (!rows.length) throw appError_('No matching Config row');
  if (rows.length > 1) throw appError_('Several rows match; send effectiveDate');

  var value = data.value;
  if (value === undefined || value === null || value === '') throw appError_('value is required');
  if (data.key === CONFIG_KEYS.contributionInitial || data.key === CONFIG_KEYS.contributionCurrent) value = positive_(value, 'value');
  if (data.key === CONFIG_KEYS.interestPct) value = nonNegative_(value, 'value');
  if (data.key === CONFIG_KEYS.pollDays) value = positive_(value, 'value');
  if (typeof value === 'string') value = text_(value);
  set_(t, rows[0], 'Setting_Value', value);
  return { key: data.key };
}

/** data: { expectedBalance, actualBalance, notes? } */
function updateBankBalance_(ctx, user, data) {
  var expected = nonNegative_(data.expectedBalance, 'expectedBalance');
  var actual = nonNegative_(data.actualBalance, 'actualBalance');
  var difference = money_(actual - expected);
  var t = table_(ctx, 'Bank_Log');
  var id = idMaker_(t, 'Log_ID', 'B')();
  var rowNumber = append_(t, {
    Log_ID: id, Date: new Date(), Expected_Balance: expected, Actual_Bank_Balance: actual,
    Difference: difference, Confirmed_By: user.Member_ID, Notification_Sent: 'No',
    Notes: text_(data.notes)
  });

  var sent = 0;
  var failed = [];
  var message = 'The family SACCO bank balance was updated by ' + user.Alias + '.\n\n' +
    'Expected: KES ' + expected + '\nActual: KES ' + actual + '\nDifference: KES ' + difference +
    (data.notes ? '\nNotes: ' + data.notes : '');
  table_(ctx, 'Members').rows.forEach(function (m) {
    if (m.Status !== 'Active') return;
    try {
      MailApp.sendEmail(String(m.Email).trim(), 'Family SACCO: bank balance update', message);
      sent++;
    } catch (err) {
      failed.push(m.Member_ID);
    }
  });
  var status = failed.length ? (sent ? 'Partial' : 'No') : 'Yes';
  set_(t, { _row: rowNumber }, 'Notification_Sent', status);
  return { logId: id, difference: difference, emailsSent: sent, emailsFailed: failed };
}

/** data: { amount, reason, paymentPlan: "Monthly"|"Weekly" } */
function requestLoan_(ctx, user, data) {
  var amount = positive_(data.amount, 'amount');
  var reason = required_(data.reason, 'reason');
  if (PAYMENT_PLANS.indexOf(data.paymentPlan) === -1) {
    throw appError_('paymentPlan must be Monthly or Weekly');
  }
  if (user.Arrears_Balance === '' || isNaN(Number(user.Arrears_Balance))) {
    throw appError_('Arrears_Balance is not a number; ask the Treasurer to check Members');
  }
  if (Number(user.Arrears_Balance) > 0) throw appError_('Clear your arrears first');

  var loans = table_(ctx, 'Loans');
  var open = loans.rows.some(function (l) {
    return l.Member_ID === user.Member_ID && isOpenLoan_(l);
  });
  if (open) throw appError_('You already have a pending or active loan');

  var now = new Date();
  var today = dayKey_(ctx, now);
  var rate = configNumber_(ctx, CONFIG_KEYS.interestPct, today);
  var days = configNumber_(ctx, CONFIG_KEYS.pollDays, today);
  if (days <= 0) throw appError_(CONFIG_KEYS.pollDays + ' must be above 0');
  var total = money_(amount * (1 + rate / 100));
  var deadline = new Date(now.getTime() + days * 86400000);
  var polls = table_(ctx, 'Polls_Votes');
  var loanId = idMaker_(loans, 'Loan_ID', 'L')();
  var pollId = idMaker_(polls, 'Poll_ID', 'P')();

  // Clear any stale vote list left by a manually deleted loan with the same ID.
  ctx.props.deleteProperty('VOTED_' + loanId);
  append_(loans, {
    Loan_ID: loanId, Member_ID: user.Member_ID, Reason: text_(reason), Requested_Amount: amount,
    Interest_Rate_Pct: rate, Total_Repayable: total, Payment_Plan: data.paymentPlan,
    Request_Date: now, Poll_Deadline: deadline, Status: 'Pending', Treasurer_Verdict_Note: ''
  });
  append_(polls, {
    Poll_ID: pollId, Type: 'Loan', Related_Loan_ID: loanId,
    Title_or_Question: text_('Loan ' + loanId + ': ' + user.Alias + ' requests KES ' + amount),
    Created_By: user.Member_ID, Deadline: deadline, Votes_Yes: 0, Votes_No: 0,
    Status: 'Open', Result: ''
  });
  return { loanId: loanId, pollId: pollId, totalRepayable: total };
}

/** data: { loanId, vote: "Yes"|"No" } */
function castVote_(ctx, user, data) {
  if (data.vote !== 'Yes' && data.vote !== 'No') throw appError_('vote must be Yes or No');
  var loans = table_(ctx, 'Loans');
  var loan = findRow_(loans, 'Loan_ID', required_(data.loanId, 'loanId'));
  if (loan.Member_ID === user.Member_ID) throw appError_('You cannot vote on your own loan');
  var polls = table_(ctx, 'Polls_Votes');
  var poll = findRow_(polls, 'Related_Loan_ID', loan.Loan_ID);
  if (poll.Status !== 'Open' || loan.Status !== 'Pending') throw appError_('Voting is closed');

  var key = 'VOTED_' + loan.Loan_ID;
  var voted = JSON.parse(ctx.props.getProperty(key) || '[]');
  if (voted.indexOf(user.Member_ID) !== -1) throw appError_('You have already voted');

  var column = data.vote === 'Yes' ? 'Votes_Yes' : 'Votes_No';
  set_(polls, poll, column, Number(poll[column] || 0) + 1);
  voted.push(user.Member_ID);
  ctx.props.setProperty(key, JSON.stringify(voted));
  settlePoll_(ctx, loans, loan, polls, poll, false);
  return { loanId: loan.Loan_ID, loanStatus: loan.Status };
}

/** data: { loanId, verdict: "Approved"|"Declined", note } */
function treasurerLoanVerdict_(ctx, user, data) {
  if (data.verdict !== 'Approved' && data.verdict !== 'Declined') {
    throw appError_('verdict must be Approved or Declined');
  }
  var loans = table_(ctx, 'Loans');
  var loan = findRow_(loans, 'Loan_ID', required_(data.loanId, 'loanId'));
  if (loan.Member_ID === user.Member_ID) {
    throw appError_('Your own loan is decided by the members\' vote');
  }
  if (loan.Status !== 'Pending') throw appError_('Loan is not pending');
  var polls = table_(ctx, 'Polls_Votes');
  var poll = findRow_(polls, 'Related_Loan_ID', loan.Loan_ID);
  if (poll.Status === 'Open') throw appError_('Voting is still open');
  var note = data.verdict === 'Declined' ? required_(data.note, 'note') : String(data.note || '');
  set_(loans, loan, 'Treasurer_Verdict_Note', text_(note));
  set_(loans, loan, 'Status', data.verdict);
  set_(polls, poll, 'Result', data.verdict);
  return { loanId: loan.Loan_ID, status: data.verdict };
}

/** data: { loanId, amount, paymentDate?, notes? } */
function recordLoanPayment_(ctx, user, data) {
  var amount = positive_(data.amount, 'amount');
  var loans = table_(ctx, 'Loans');
  var loan = findRow_(loans, 'Loan_ID', required_(data.loanId, 'loanId'));
  if (loan.Status !== 'Approved') throw appError_('Loan is not approved and outstanding');
  var total = positive_(loan.Total_Repayable, 'Total_Repayable');
  var payments = table_(ctx, 'Loan_Payments');
  var before = payments.rows.reduce(function (sum, p) {
    return p.Loan_ID === loan.Loan_ID ? sum + Number(p.Amount_Paid || 0) : sum;
  }, 0);
  var outstanding = money_(total - before);
  if (amount > outstanding) throw appError_('Amount exceeds outstanding balance of ' + outstanding);

  var id = idMaker_(payments, 'Payment_ID', 'LP')();
  append_(payments, {
    Payment_ID: id, Loan_ID: loan.Loan_ID, Member_ID: loan.Member_ID, Amount_Paid: amount,
    Payment_Date: date_(ctx, data.paymentDate), Confirmed_By: user.Member_ID,
    Notes: text_(data.notes)
  });
  var remaining = money_(outstanding - amount);
  if (remaining <= 0) set_(loans, loan, 'Status', 'Cleared');
  return { paymentId: id, outstanding: remaining };
}

/** Comment: { itemId, message }. New item: { type, title, message, eventDate? } */
function postForumComment_(ctx, user, data) {
  var message = required_(data.message, 'message');
  var t = table_(ctx, 'Forum_Events');
  if (data.itemId) {
    var item = findRow_(t, 'Item_ID', required_(data.itemId, 'itemId'));
    var line = user.Alias + ' (' + dayKey_(ctx, new Date()) + '): ' + message;
    var summary = item.Comments_Summary ? item.Comments_Summary + '\n' + line : line;
    if (summary.length > 49000) throw appError_('This thread is full');
    set_(t, item, 'Comments_Summary', text_(summary));
    return { itemId: item.Item_ID };
  }
  if (FORUM_TYPES.indexOf(data.type) === -1) {
    throw appError_('type must be one of: ' + FORUM_TYPES.join(', '));
  }
  var id = idMaker_(t, 'Item_ID', 'F')();
  append_(t, {
    Item_ID: id, Type: data.type, Title: text_(required_(data.title, 'title')),
    Event_Date: data.eventDate ? date_(ctx, data.eventDate) : '',
    Author_ID: user.Member_ID, Message_or_Details: text_(message), Comments_Summary: ''
  });
  return { itemId: id };
}

// ---------------- Poll closing ----------------

/**
 * Closes a poll once everyone eligible has voted or the deadline has passed.
 * Treasurer's own loan: a majority of eligible voters (4 of 6) approves as soon
 * as it is reached; it is declined once unreachable or at the deadline. It is
 * also declined if the Treasurer is in arrears when voting closes.
 */
function settlePoll_(ctx, loans, loan, polls, poll, expired) {
  var members = table_(ctx, 'Members').rows;
  var eligible = members.filter(function (m) {
    return m.Status === 'Active' && m.Member_ID !== loan.Member_ID;
  }).length;
  var yes = Number(poll.Votes_Yes || 0);
  var no = Number(poll.Votes_No || 0);
  var done = expired || yes + no >= eligible;
  var borrower = members.filter(function (m) { return m.Member_ID === loan.Member_ID; })[0];
  var result;
  if (borrower && borrower.Role === 'Treasurer') {
    var needed = Math.floor(eligible / 2) + 1;
    if (yes >= needed) result = 'Approved';
    else if (done || eligible - no < needed) result = 'Declined';
    else return;
    var note = 'Decided by member vote: ' + yes + ' Yes, ' + no + ' No';
    // Fail closed: a blank or broken Arrears_Balance does not count as clear.
    var arrears = borrower.Arrears_Balance === '' ? NaN : Number(borrower.Arrears_Balance);
    if (!(arrears <= 0)) {
      result = 'Declined';
      note = 'Auto-declined: Treasurer arrears ' +
        (isNaN(arrears) ? 'could not be verified' : 'of KES ' + arrears) +
        ' when voting closed (' + yes + ' Yes, ' + no + ' No)';
    }
    set_(loans, loan, 'Status', result);
    set_(loans, loan, 'Treasurer_Verdict_Note', note);
  } else {
    if (!done) return;
    result = yes > no ? 'Passed' : yes < no ? 'Failed' : 'Tie';
  }
  set_(polls, poll, 'Status', 'Closed');
  set_(polls, poll, 'Result', result);
}

function closeExpired_(ctx) {
  var polls = table_(ctx, 'Polls_Votes');
  var now = new Date().getTime();
  var due = polls.rows.filter(function (p) {
    return p.Type === 'Loan' && p.Status === 'Open' && new Date(p.Deadline).getTime() <= now;
  });
  if (!due.length) return;
  recalculateMemberBalances_(ctx, true);
  var loans = table_(ctx, 'Loans');
  due.forEach(function (poll) {
    // An orphaned poll (loan row deleted by hand) must not block other requests.
    var loan = loans.rows.filter(function (l) { return l.Loan_ID === poll.Related_Loan_ID; })[0];
    if (loan && loan.Status === 'Pending') settlePoll_(ctx, loans, loan, polls, poll, true);
  });
}

/** For reads: close expired polls if the lock is free; never block or break a read. */
function tryCloseExpired_(ctx) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    closeExpired_(ctx);
    SpreadsheetApp.flush();
  } catch (err) {
    console.error(err);
  } finally {
    lock.releaseLock();
  }
}

// ---------------- Sheet helpers ----------------

function table_(ctx, name) {
  var sheet = ctx.ss.getSheetByName(name);
  if (!sheet || sheet.getLastRow() === 0) throw appError_('Missing tab or header row: ' + name);
  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  SCHEMA[name].forEach(function (c) {
    if (headers.indexOf(c) === -1) throw appError_('Missing column "' + c + '" in tab ' + name);
  });
  var rows = values.slice(1).map(function (row, i) {
    var record = { _row: i + 2 };
    SCHEMA[name].forEach(function (c) { record[c] = row[headers.indexOf(c)]; });
    return record;
  }).filter(function (r) { return String(r[SCHEMA[name][0]]).trim() !== ''; });
  return { sheet: sheet, headers: headers, rows: rows };
}

function append_(t, record) {
  t.sheet.appendRow(t.headers.map(function (h) {
    return Object.prototype.hasOwnProperty.call(record, h) ? record[h] : '';
  }));
  return t.sheet.getLastRow();
}

function set_(t, row, column, value) {
  t.sheet.getRange(row._row, t.headers.indexOf(column) + 1).setValue(value);
  row[column] = value;
}

function isOpenLoan_(loan) {
  return loan.Status !== 'Cleared' && loan.Status !== 'Declined';
}

function findRow_(t, column, value) {
  var found = t.rows.filter(function (r) { return value && r[column] === value; })[0];
  if (!found) throw appError_('Not found: ' + column);
  return found;
}

function findMember_(ctx, id) {
  return findRow_(table_(ctx, 'Members'), 'Member_ID', id);
}

function idMaker_(t, column, prefix) {
  var n = t.rows.reduce(function (max, r) {
    return Math.max(max, Number(String(r[column]).replace(/\D/g, '')) || 0);
  }, 0);
  return function () { n++; return prefix + ('00' + n).slice(-Math.max(3, String(n).length)); };
}

// ---------------- Values ----------------

/**
 * Reads Config once. rateFor("YYYY-MM") gives the Current rate from the month of
 * its Effective_Date onwards, and the Initial rate before that.
 */
function contributionSchedule_(ctx) {
  var rows = table_(ctx, 'Config').rows;
  function row(key) {
    var found = rows.filter(function (r) { return r.Setting_Key === key; });
    if (found.length !== 1) throw appError_('Config needs exactly one ' + key + ' row');
    return found[0];
  }
  var current = row(CONFIG_KEYS.contributionCurrent);
  var switchMonth = dayKey_(ctx, current.Effective_Date).slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(switchMonth)) {
    throw appError_('Set Effective_Date (a date) on ' + CONFIG_KEYS.contributionCurrent);
  }
  var initial = row(CONFIG_KEYS.contributionInitial);
  var startMonth = initial.Effective_Date ? periodKey_(ctx, initial.Effective_Date) : '';
  var currentRate = positive_(current.Setting_Value, current.Setting_Key);
  var initialRate = positive_(initial.Setting_Value, initial.Setting_Key);
  return {
    startMonth: startMonth,
    rateFor: function (period) {
      if (period >= switchMonth) return currentRate;
      if (startMonth && period < startMonth) {
        throw appError_(period + ' is before contributions began');
      }
      return initialRate;
    }
  };
}

/** Value of a key in force on the given day (latest Effective_Date not after it). */
function configNumber_(ctx, key, day) {
  var best = null;
  table_(ctx, 'Config').rows.forEach(function (r) {
    if (r.Setting_Key !== key) return;
    var from = dayKey_(ctx, r.Effective_Date);
    if (from <= day && (!best || from >= best.from)) best = { from: from, value: r.Setting_Value };
  });
  if (!best || best.value === '') throw appError_('Config has no ' + key + ' for ' + day);
  return nonNegative_(best.value, key);
}

function dayKey_(ctx, value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, ctx.tz, 'yyyy-MM-dd');
  }
  return String(value || '').trim();
}

/** Accepts "2026-02", "2026-02-01", a date cell, or text such as "Feb 2026". */
function periodKey_(ctx, value) {
  var s = dayKey_(ctx, value);
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  var d = new Date('1 ' + s);
  if (isNaN(d.getTime())) throw appError_('Unreadable month or date in the sheet: ' + s);
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2);
}

function date_(ctx, value) {
  if (!value) return new Date();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    var parsed = Utilities.parseDate(value, ctx.tz, 'yyyy-MM-dd');
    if (dayKey_(ctx, parsed) === value) return parsed;
  }
  throw appError_('Dates must be real dates in YYYY-MM-DD form');
}

/** Stored as literal text, so user input can never run as a formula. */
function text_(value) {
  var s = String(value === undefined || value === null ? '' : value).trim();
  if (s.length > 49000) throw appError_('Text is too long');
  return s ? "'" + s : '';
}

function required_(value, name) {
  var s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw appError_(name + ' is required (text)');
  return s;
}

/** A sheet cell that should be a number. Blank counts as 0; other text is an error. */
function cellNumber_(value, label) {
  var n = Number(value || 0);
  if (!isFinite(n)) throw appError_(label + ' has a value that is not a number');
  return n;
}

function nextMonth_(month) {
  var y = Number(month.slice(0, 4));
  var m = Number(month.slice(5, 7)) + 1;
  if (m > 12) { y++; m = 1; }
  return y + '-' + (m < 10 ? '0' : '') + m;
}

function money_(n) { return Math.round(n * 100) / 100; }

function nonNegative_(value, name) {
  var usable = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  var n = usable ? Number(value) : NaN;
  if (!isFinite(n) || n < 0) {
    throw appError_(name + ' must be a number, 0 or more');
  }
  return money_(n);
}

function positive_(value, name) {
  var n = nonNegative_(value, name);
  if (n <= 0) throw appError_(name + ' must be above 0');
  return n;
}

/**
 * Returns a tab's rows as objects keyed by header. Empty or header-only tabs
 * return []. Rows with a blank first column (the ID or key) are skipped.
 * A missing tab or column throws, so the frontend never shows partial money data.
 */
function readTab_(ss, name, timeZone) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw appError_('Missing tab: ' + name);
  if (sheet.getLastRow() === 0) return [];

  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var columns = SCHEMA[name];
  var indexes = columns.map(function (column) {
    var i = headers.indexOf(column);
    if (i === -1) throw appError_('Missing column "' + column + '" in tab ' + name);
    return i;
  });

  return values.slice(1)
    .filter(function (row) { return String(row[indexes[0]]).trim() !== ''; })
    .map(function (row) {
      var record = {};
      columns.forEach(function (column, c) {
        record[column] = toJsonValue_(row[indexes[c]], timeZone);
      });
      return record;
    });
}

/**
 * Dates become "yyyy-MM-dd", or ISO 8601 with offset when they carry a time
 * (e.g. poll deadlines). Uses the spreadsheet's time zone.
 */
function toJsonValue_(value, timeZone) {
  if (Object.prototype.toString.call(value) !== '[object Date]') return value;
  var hasTime = Utilities.formatDate(value, timeZone, 'HHmmss') !== '000000';
  return Utilities.formatDate(value, timeZone,
    hasTime ? "yyyy-MM-dd'T'HH:mm:ssXXX" : 'yyyy-MM-dd');
}

/** Standard contract envelope. */
function respond_(action, ok, data, error) {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: ok, action: action, data: data, error: error }))
    .setMimeType(ContentService.MimeType.JSON);
}

/** An error whose message is written by this script and is safe to show. */
function appError_(message) {
  var err = new Error(message);
  err.expected = true;
  return err;
}

function fail_(action, err) {
  if (err && err.expected) return respond_(action, false, {}, err.message);
  // Unexpected errors stay in the execution log, never in the response.
  console.error(action + ': ' + ((err && err.stack) || err));
  return respond_(action, false, {}, 'Server error. Ask the Treasurer to check the script log.');
}
