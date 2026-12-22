/**
 * Family SACCO: Google Apps Script Web App bridge (BE-01, read-only)
 *
 * BIND TO THE SPREADSHEET
 *   1. Open the Google Sheet "Family_SACCO_Record_Sheets".
 *   2. Extensions > Apps Script. This creates a script bound to that sheet.
 *   3. Replace the contents of Code.gs with this file and Save.
 *
 * ACCESS KEY (strongly recommended: the data includes names, emails, money)
 *   Project Settings (gear icon) > Script Properties > Add property
 *     Property: API_KEY    Value: a long random passphrase
 *   When set, every request needs ?key=YOUR_PASSPHRASE.
 *   When NOT set, anyone who has the URL can read every tab.
 *   Never commit the key to GitHub; the frontend should ask the user for it.
 *
 * PUBLISH AS A WEB APP
 *   1. Deploy > New deployment > type: Web app.
 *   2. Execute as: Me.    Who has access: Anyone.
 *   3. Deploy, authorise, and copy the URL ending in /exec.
 *   To publish later edits on the SAME URL:
 *   Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy.
 *
 * USAGE
 *   GET .../exec?key=K                 all tabs
 *   GET .../exec?key=K&tab=Members     one tab
 *
 * RESPONSE
 *   { "ok": true, "action": "getData", "data": { "Members": [ {...} ] }, "error": null }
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

function doGet(e) {
  try {
    var params = (e && e.parameter) || {};

    var requiredKey = PropertiesService.getScriptProperties().getProperty('API_KEY');
    if (requiredKey && params.key !== requiredKey) {
      return respond_(false, {}, 'Unauthorized');
    }

    var tabNames = Object.keys(SCHEMA);
    if (params.tab) {
      if (tabNames.indexOf(params.tab) === -1) {
        return respond_(false, {}, 'Unknown tab: ' + params.tab +
          '. Valid tabs: ' + tabNames.join(', '));
      }
      tabNames = [params.tab];
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var timeZone = ss.getSpreadsheetTimeZone();
    var data = {};
    tabNames.forEach(function (name) {
      data[name] = readTab_(ss, name, timeZone);
    });

    return respond_(true, data, null);
  } catch (err) {
    return respond_(false, {}, String((err && err.message) || err));
  }
}

/**
 * Returns a tab's rows as objects keyed by header. Empty or header-only tabs
 * return []. Rows with a blank first column (the ID or key) are skipped.
 * A missing tab or column throws, so the frontend never shows partial money data.
 */
function readTab_(ss, name, timeZone) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('Missing tab: ' + name);
  if (sheet.getLastRow() === 0) return [];

  var values = sheet.getDataRange().getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var columns = SCHEMA[name];
  var indexes = columns.map(function (column) {
    var i = headers.indexOf(column);
    if (i === -1) throw new Error('Missing column "' + column + '" in tab ' + name);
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
function respond_(ok, data, error) {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: ok, action: 'getData', data: data, error: error }))
    .setMimeType(ContentService.MimeType.JSON);
}
