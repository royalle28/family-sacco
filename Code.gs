/**
 * Family SACCO: Apps Script Web App bridge (BE-02).
 *
 * Deploy: Extensions > Apps Script (bound to the sheet) > Deploy > Web app,
 * Execute as: Me, Access: Anyone. To keep the same URL:
 * Manage deployments > Edit > New version.
 *
 * Script Properties (required): TOKEN_M01 ... TOKEN_M07, one long random
 * secret per member. Never put them in the sheet or the repo.
 * See API_CONTRACT.md for requests and responses.
 */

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

// Config keys that define the monthly contribution (values are read, never coded).
var RATE_KEYS = ['Contribution_Rate_Initial', 'Contribution_Rate_Current', 'CONTRIBUTION_AMOUNT'];
var OPEN_LOAN = ['Polling', 'Pending_Vote', 'Awaiting_Treasurer', 'Active'];
var MAX_ADVANCE_MONTHS = 24; // typo guard, e.g. 30000 entered for 3000
var LOCK_MS = 20000;

/* ---------- Entry points ---------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  return handle_('getTab', function () {
    var ctx = context_();
    var viewer = authenticate_(ctx, p.token, p.email);
    var data = readAll_(ctx, viewer);
    var tab = p.tab || 'all';
    if (tab === 'all') return data;
    if (!SCHEMA[tab]) fail_('VALIDATION', 'tab: unknown tab "' + tab + '"');
    var out = { viewer: data.viewer, generatedAt: data.generatedAt };
    out[tab] = data[tab];
    return out;
  });
}

function doPost(e) {
  var body = null;
  try { body = JSON.parse(e.postData.contents); } catch (err) { /* reported below */ }
  var action = body && typeof body.action === 'string' ? body.action : '';
  return handle_(action, function () {
    if (!body) fail_('VALIDATION', 'body: must be a JSON object');
    var data = body.data || {};

    if (action === 'recordContribution') {
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(LOCK_MS)) fail_('BUSY', 'Another update is running. Try again.');
      try {
        var ctx = context_(); // read inside the lock
        var actor = authenticate_(ctx, body.token, body.email);
        requireTreasurer_(actor);
        return recordContribution_(ctx, actor, data, body.requestId || data.requestId);
      } finally {
        SpreadsheetApp.flush();
        lock.releaseLock();
      }
    }

    var c = context_();
    var viewer = authenticate_(c, body.token, body.email);
    if (action === 'getData') return readAll_(c, viewer);
    if (action === 'getMemberSummary') {
      var self = viewer.Role !== 'Treasurer';
      var target = self && !hasMemberInput_(data) ? viewer : resolveMember_(c, data);
      if (self && target.Member_ID !== viewer.Member_ID) {
        fail_('FORBIDDEN', 'You can only view your own summary.');
      }
      return { summary: summarize_(c, target) };
    }
    fail_('UNKNOWN_ACTION', 'Action "' + action + '" is not available yet.');
  });
}

function handle_(action, fn) {
  var result;
  try {
    result = { ok: true, action: action, data: fn(), error: null };
  } catch (err) {
    var message = String((err && err.message) || err);
    if (!(err && err.isApi)) message = 'SERVER_ERROR: ' + message;
    result = { ok: false, action: action, data: {}, error: message };
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

function fail_(code, message) {
  var err = new Error(code + ': ' + message);
  err.isApi = true;
  throw err;
}

/* ---------- Reading ---------- */

function context_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = ss.getSpreadsheetTimeZone();
  var now = new Date();
  var ctx = {
    ss: ss, tz: tz, tabs: {},
    today: Utilities.formatDate(now, tz, 'yyyy-MM-dd'),
    now: Utilities.formatDate(now, tz, "yyyy-MM-dd'T'HH:mm:ssXXX")
  };
  ctx.month = ctx.today.slice(0, 7);
  return ctx;
}

/** Rows keyed by header; each keeps its sheet row number in a hidden _row. */
function tab_(ctx, name) {
  if (ctx.tabs[name]) return ctx.tabs[name];
  var sheet = ctx.ss.getSheetByName(name);
  if (!sheet) fail_('SHEET_DATA', 'Missing tab: ' + name);
  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var col = {};
  SCHEMA[name].forEach(function (column) {
    col[column] = headers.indexOf(column);
    if (col[column] === -1) fail_('SHEET_DATA', 'Missing column ' + column + ' in ' + name);
  });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    if (String(values[r][col[SCHEMA[name][0]]]).trim() === '') continue;
    var rec = {};
    SCHEMA[name].forEach(function (column) {
      var v = values[r][col[column]];
      rec[column] = column === 'Period' ? cellPeriod_(ctx, v) : toJson_(ctx, v);
    });
    Object.defineProperty(rec, '_row', { value: r + 1 });
    rows.push(rec);
  }
  ctx.tabs[name] = { sheet: sheet, col: col, width: headers.length, rows: rows };
  return ctx.tabs[name];
}

function toJson_(ctx, v) {
  if (Object.prototype.toString.call(v) !== '[object Date]') return v;
  var timed = Utilities.formatDate(v, ctx.tz, 'HHmmss') !== '000000';
  return Utilities.formatDate(v, ctx.tz, timed ? "yyyy-MM-dd'T'HH:mm:ssXXX" : 'yyyy-MM-dd');
}

/** Sheets may turn "2026-03" into a date, so normalise both forms. */
function cellPeriod_(ctx, v) {
  var s = String(toJson_(ctx, v)).trim();
  var m = s.match(/^(\d{4}-(0[1-9]|1[0-2]))(-\d{2}.*)?$/);
  return m ? m[1] : s; // invalid text is kept and rejected where it matters
}

function readAll_(ctx, viewer) {
  var data = {
    viewer: { Member_ID: viewer.Member_ID, Role: viewer.Role },
    generatedAt: ctx.now
  };
  Object.keys(SCHEMA).forEach(function (name) {
    data[name] = tab_(ctx, name).rows.map(function (r) { return Object.assign({}, r); });
  });
  var treasurer = viewer.Role === 'Treasurer';
  data.memberSummaries = [];
  data.Members.forEach(function (m) {
    var own = m.Member_ID === viewer.Member_ID;
    if (m.Status === 'Active') {
      var s = summarize_(ctx, m);
      applySummary_(m, s);
      if (treasurer || own) data.memberSummaries.push(s);
    }
    if (!treasurer && !own) m.Email = '';
  });
  return data;
}

function applySummary_(row, s) {
  row.Expected_Total = s.expectedTotal;
  row.Paid_Total = s.paidTotal;
  row.Arrears_Balance = s.arrearsBalance;
  row.Loan_Eligible = s.loanEligible ? 'YES' : 'NO';
}

/* ---------- Identity ---------- */

function authenticate_(ctx, token, email) {
  if (!token) fail_('UNAUTHORIZED', 'token is required.');
  var props = PropertiesService.getScriptProperties();
  var found = tab_(ctx, 'Members').rows.filter(function (m) {
    return props.getProperty('TOKEN_' + m.Member_ID) === String(token);
  });
  var m = found.length === 1 ? found[0] : null;
  if (!m || m.Status !== 'Active' ||
      (email && norm_(email) !== norm_(m.Email))) {
    fail_('UNAUTHORIZED', 'Email or token is incorrect.');
  }
  return m;
}

function requireTreasurer_(member) {
  if (member.Role !== 'Treasurer') fail_('FORBIDDEN', 'Treasurer only.');
}

function norm_(v) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').toLowerCase(); }

var MEMBER_FIELDS = ['memberId', 'Member_ID', 'member_id', 'member', 'alias', 'Alias', 'memberLabel'];

function hasMemberInput_(data) {
  return MEMBER_FIELDS.some(function (f) { return norm_(data[f]) !== ''; });
}

/** Accepts ID, alias, full name, or a label such as "Member 2 (M02)". */
function resolveMember_(ctx, data) {
  var members = tab_(ctx, 'Members').rows;
  function exact(text) {
    return members.filter(function (m) {
      return [m.Member_ID, m.Alias, m.Full_Name].some(function (k) {
        return norm_(k) !== '' && norm_(k) === text;
      });
    });
  }
  function match(field, raw) {
    var hits = exact(norm_(raw));
    if (!hits.length) {
      var parts = String(raw).split(/[()\[\]|:\u2013\u2014]|\s-\s/)
        .map(norm_).filter(Boolean);
      var sets = parts.map(exact);
      if (sets.length && sets.every(function (s) { return s.length; })) {
        hits = sets.reduce(function (a, s) {
          return a.filter(function (m) { return s.indexOf(m) !== -1; });
        });
        if (!hits.length) fail_('VALIDATION', field + ': "' + raw + '" names different members.');
      }
    }
    if (!hits.length) fail_('NOT_FOUND', field + ': no member matches "' + raw + '".');
    if (hits.length > 1) fail_('VALIDATION', field + ': "' + raw + '" is ambiguous; send memberId.');
    return hits[0];
  }
  var chosen = null;
  MEMBER_FIELDS.forEach(function (field) {
    if (norm_(data[field]) === '') return;
    var m = match(field, data[field]);
    if (chosen && chosen !== m) fail_('VALIDATION', field + ': conflicts with another member field.');
    chosen = m;
  });
  if (!chosen) fail_('VALIDATION', 'memberId: choose a member (ID, alias or name).');
  return chosen;
}

/* ---------- Ledger rules ---------- */

function addMonth_(period) {
  var y = Number(period.slice(0, 4)), m = Number(period.slice(5, 7)) + 1;
  if (m > 12) { y++; m = 1; }
  return y + '-' + (m < 10 ? '0' : '') + m;
}

/** Latest Config rate effective on or before the 1st of the period. */
function rateFor_(ctx, period) {
  var best = null;
  tab_(ctx, 'Config').rows.forEach(function (c) {
    var from = String(c.Effective_Date).slice(0, 10);
    if (RATE_KEYS.indexOf(c.Setting_Key) === -1 || from > period + '-01') return;
    if (!best || from >= best.from) best = { from: from, value: Number(c.Setting_Value) };
  });
  if (!best || !(best.value > 0)) fail_('SHEET_DATA', 'No contribution rate for ' + period);
  return best.value;
}

/** One member's contribution rows: paid per month, plus unapplied credit. */
function ledger_(ctx, member) {
  var led = { months: {}, credit: 0, creditRow: null, paidTotal: 0 };
  tab_(ctx, 'Contributions').rows.forEach(function (r) {
    if (r.Member_ID !== member.Member_ID) return;
    var amount = Number(r.Amount_Paid) || 0;
    led.paidTotal += amount;
    if (r.Status === 'Credit') {
      led.credit += amount;
      led.creditRow = led.creditRow || r;
      return;
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.Period)) {
      fail_('SHEET_DATA', 'Period: ' + r.Tx_ID + ' must be YYYY-MM.');
    }
    var m = led.months[r.Period] || (led.months[r.Period] = { paid: 0, row: r });
    m.paid += amount;
  });
  return led;
}

function joinMonth_(member) {
  var p = String(member.Join_Date).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(p)) {
    fail_('SHEET_DATA', 'Join_Date is invalid for ' + member.Member_ID);
  }
  return p;
}

function summarize_(ctx, member) {
  var led = ledger_(ctx, member);
  var unpaid = [], prepaid = [], expected = 0, owed = 0, ahead = 0, lastPaid = null;
  for (var p = joinMonth_(member); p <= ctx.month; p = addMonth_(p)) {
    var rate = rateFor_(ctx, p);
    var paid = led.months[p] ? led.months[p].paid : 0;
    expected += rate;
    if (paid < rate) {
      unpaid.push({ period: p, expected: rate, paid: paid, due: rate - paid });
      owed += rate - paid;
    }
  }
  Object.keys(led.months).sort().forEach(function (p) {
    var paid = led.months[p].paid;
    if (paid >= rateFor_(ctx, p)) lastPaid = p;
    if (p > ctx.month && paid > 0) { prepaid.push({ period: p, paid: paid }); ahead += paid; }
  });

  var payments = tab_(ctx, 'Loan_Payments').rows;
  var loans = tab_(ctx, 'Loans').rows.filter(function (l) {
    return l.Member_ID === member.Member_ID;
  }).map(function (l) {
    var repaid = payments.reduce(function (t, x) {
      return t + (x.Loan_ID === l.Loan_ID ? Number(x.Amount_Paid) || 0 : 0);
    }, 0);
    return Object.assign({}, l, { outstanding: Math.max(0, (Number(l.Total_Repayable) || 0) - repaid) });
  });
  var open = loans.filter(function (l) { return OPEN_LOAN.indexOf(l.Status) !== -1; });
  var arrears = owed > 0 ? owed - led.credit : -(led.credit + ahead);

  return {
    memberId: member.Member_ID, alias: member.Alias, fullName: member.Full_Name,
    lastPaidPeriod: lastPaid, unpaidMonths: unpaid, prepaidMonths: prepaid,
    expectedTotal: expected, paidTotal: led.paidTotal, arrearsBalance: arrears,
    creditBalance: led.credit, overpaymentBalance: led.credit + ahead,
    activeLoan: open.length ? open[open.length - 1] : null,
    lastLoan: loans.length ? loans[loans.length - 1] : null,
    loanEligible: member.Status === 'Active' && arrears <= 0 && !open.length
  };
}

/* ---------- recordContribution ---------- */

function recordContribution_(ctx, actor, data, requestId) {
  var member = resolveMember_(ctx, data);
  if (member.Status !== 'Active') fail_('VALIDATION', 'memberId: member is not active.');

  var amount = Number(pick_(data, ['amount', 'Amount_Paid']));
  if (!(amount > 0) || Math.floor(amount) !== amount) {
    fail_('VALIDATION', 'amount: must be a positive whole number of KES.');
  }
  var date = String(pick_(data, ['paymentDate', 'Payment_Date']));
  var d = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(d.getTime()) ||
      d.toISOString().slice(0, 10) !== date) {
    fail_('VALIDATION', 'paymentDate: must be a real date, YYYY-MM-DD.');
  }
  if (date > ctx.today) fail_('VALIDATION', 'paymentDate: cannot be in the future.');

  // Optional and advisory: allocation is always oldest-first.
  var period = String(pick_(data, ['period', 'Period']));
  if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    fail_('VALIDATION', 'Period: must be YYYY-MM.');
  }
  var notes = String(pick_(data, ['notes', 'Notes'])).replace(/[\r\n\[\]]+/g, ' ').trim().slice(0, 200);
  if (/^[=+\-@]/.test(notes)) notes = "'" + notes;

  // Idempotency. Every touched row is tagged [req:ID delta/amount member].
  var key = String(requestId || '');
  if (key && !/^[A-Za-z0-9-]{8,64}$/.test(key)) {
    fail_('VALIDATION', 'requestId: 8-64 letters, digits or hyphens.');
  }
  var auto = !key;
  if (auto) key = 'auto-' + [member.Member_ID, amount, date].join('-');
  var table = tab_(ctx, 'Contributions');
  var replay = replay_(ctx, table, key, amount, member);
  if (replay) {
    // Without a requestId we cannot tell a retry from a second payment.
    if (auto) fail_('DUPLICATE', 'amount: same member, amount and date already recorded. ' +
      'For a genuine second payment, send a new requestId.');
    return replay;
  }

  var led = ledger_(ctx, member);
  var pool = led.credit + amount;
  var changes = [];
  var p = joinMonth_(member);
  // Due months: partial allowed. A row is created even if unpaid ("Missed"),
  // so that the sheet's SUMIF formulas show the true arrears.
  for (; p <= ctx.month; p = addMonth_(p)) {
    var rate = rateFor_(ctx, p);
    var cur = led.months[p];
    var paid = cur ? cur.paid : 0;
    var add = Math.min(pool, Math.max(0, rate - paid));
    if (add > 0 || !cur) changes.push({ period: p, rate: rate, add: add, cur: cur });
    pool -= add;
  }
  // Future months: whole months only; the remainder stays as credit.
  for (var n = 0; pool > 0; p = addMonth_(p)) {
    var r = rateFor_(ctx, p);
    var c = led.months[p];
    var need = Math.max(0, r - (c ? c.paid : 0));
    if (need === 0) continue;
    if (pool < need) break;
    if (++n > MAX_ADVANCE_MONTHS) fail_('VALIDATION', 'amount: covers too many months ahead.');
    changes.push({ period: p, rate: r, add: need, cur: c });
    pool -= need;
  }
  var creditDelta = pool - led.credit;
  if (creditDelta !== 0) changes.push({ credit: true, add: creditDelta, cur: led.creditRow && { row: led.creditRow } });

  write_(ctx, table, member, actor, changes, { date: date, notes: notes, key: key, amount: amount });

  delete ctx.tabs.Contributions; // re-read what was written
  SpreadsheetApp.flush();
  var out = replay_(ctx, tab_(ctx, 'Contributions'), key, amount, member);
  out.replayed = false;
  out.warnings = period && !changes.some(function (x) { return x.period === period && x.add > 0; })
    ? ['No money went to ' + period + '; payments clear the oldest months first.'] : [];
  return out;
}

function pick_(data, names) {
  for (var i = 0; i < names.length; i++) {
    if (data[names[i]] != null && data[names[i]] !== '') return data[names[i]];
  }
  return '';
}

/** Returns the earlier result for this key, or null if never applied. */
function replay_(ctx, table, key, amount, member) {
  var re = new RegExp('\\[req:' + key + ' (-?\\d+)/(\\d+) (\\w+)\\]', 'g');
  var rows = [], applied = 0;
  table.rows.forEach(function (row) {
    var hit, seen = false;
    re.lastIndex = 0;
    while ((hit = re.exec(String(row.Notes)))) {
      if (Number(hit[2]) !== amount || hit[3] !== member.Member_ID) {
        fail_('VALIDATION', 'requestId: already used for a different payment.');
      }
      applied += Number(hit[1]);
      seen = true;
    }
    if (seen) rows.push(Object.assign({}, row));
  });
  if (!rows.length) return null;
  if (applied !== amount) {
    fail_('PARTIAL_WRITE', 'Only ' + applied + ' of ' + amount + ' was saved. ' +
      'Check Contributions rows tagged ' + key + ' before retrying.');
  }
  var summary = summarize_(ctx, member);
  var row = Object.assign({}, member);
  applySummary_(row, summary);
  return { rows: rows, member: row, summary: summary, replayed: true, warnings: [] };
}

function write_(ctx, table, member, actor, changes, pay) {
  var sheet = table.sheet, col = table.col;
  var nextId = table.rows.reduce(function (max, r) {
    return Math.max(max, Number(String(r.Tx_ID).replace(/\D/g, '')) || 0);
  }, 0) + 1;
  var appended = [];

  changes.forEach(function (ch) {
    var old = ch.cur ? ch.cur.row : null;
    var total = (old ? Number(old.Amount_Paid) || 0 : 0) + ch.add;
    var tag = '[req:' + pay.key + ' ' + ch.add + '/' + pay.amount + ' ' + member.Member_ID + ']';
    var note = [old ? old.Notes : '', pay.notes, tag].filter(Boolean).join(' ');
    var expected = ch.credit ? 0 : ch.rate;
    // Status counts every row for the month, not only the one being edited.
    var monthPaid = ch.credit ? 0 : (ch.cur ? ch.cur.paid : 0) + ch.add;
    var values = {
      Expected_Amount: expected,
      Amount_Paid: total,
      Payment_Date: ch.add !== 0 ? pay.date : (old ? old.Payment_Date : ''),
      Status: ch.credit ? 'Credit' : monthPaid >= ch.rate ? 'Paid' : monthPaid > 0 ? 'Partial' : 'Missed',
      Confirmed_By: actor.Member_ID,
      Notes: note
    };
    if (old) {
      // Extra duplicate rows keep their Expected_Amount; only edit single cells.
      Object.keys(values).forEach(function (name) {
        var cell = sheet.getRange(old._row, col[name] + 1);
        if (name === 'Payment_Date') cell.setNumberFormat('@');
        cell.setValue(values[name]);
      });
      return;
    }
    values.Tx_ID = 'TX' + ('000' + nextId++).slice(-Math.max(4, String(nextId).length));
    values.Member_ID = member.Member_ID;
    values.Alias = member.Alias;
    values.Period = ch.credit ? '' : ch.period;
    var line = [];
    for (var i = 0; i < table.width; i++) line.push('');
    Object.keys(values).forEach(function (name) { line[col[name]] = values[name]; });
    appended.push(line);
  });

  if (!appended.length) return;
  var start = sheet.getLastRow() + 1;
  var short = start + appended.length - 1 - sheet.getMaxRows();
  if (short > 0) sheet.insertRowsAfter(sheet.getMaxRows(), short);
  ['Period', 'Payment_Date'].forEach(function (name) {
    sheet.getRange(start, col[name] + 1, appended.length, 1).setNumberFormat('@');
  });
  sheet.getRange(start, 1, appended.length, table.width).setValues(appended);
}
