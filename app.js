"use strict";
const { KEYS } = window.APP_CONFIG;
const $ = (s) => document.querySelector(s);
let db, me, auth;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v) => Number(v) || 0;
const round = (v) => Math.round(v * 100) / 100;
const sum = (rows, key) => rows.reduce((t, r) => t + num(r[key]), 0);
const money = (v) => `KES ${num(v).toLocaleString("en-KE")}`;
const day = (v) => String(v || "").slice(0, 10);
const month = (v) => String(v || "").slice(0, 7);
const today = () => new Date().toLocaleDateString("en-CA");
const nextMonth = (p) => {
  const [y, m] = p.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const member = (id) => db.Members.find((m) => m.Member_ID === id) || {};
const loanById = (id) => db.Loans.find((l) => l.Loan_ID === id);
const isTreasurer = () => me?.Role === "Treasurer";
const activeMembers = () => db.Members.filter((m) => m.Member_ID && m.Status === "Active");
const list = (items, empty) => items.length ? items.join("") : `<p>${empty}</p>`;
const setting = (key) => db.Config
  .filter((c) => c.Setting_Key === key && day(c.Effective_Date) <= today())
  .sort((a, b) => day(a.Effective_Date).localeCompare(day(b.Effective_Date))).at(-1)?.Setting_Value ?? "";
const voted = () => JSON.parse(sessionStorage.getItem(`voted:${me.Member_ID}`) || "[]");

/* ---------- Contribution ledger ---------- */

// Monthly rate in force for a YYYY-MM period, from either contribution key in Config
const rateFor = (period) => num(db.Config
  .filter((c) => [KEYS.rateInitial, KEYS.rate].includes(c.Setting_Key) && month(c.Effective_Date) <= period)
  .sort((a, b) => day(a.Effective_Date).localeCompare(day(b.Effective_Date))).at(-1)?.Setting_Value);

// Month-by-month position of one member. Money above a month's due carries forward.
function ledger(id) {
  const now = month(today()), months = new Map();
  for (const c of db.Contributions.filter((x) => x.Member_ID === id && month(x.Period))) {
    const m = months.get(month(c.Period)) || { paid: 0, expected: 0 };
    m.paid = round(m.paid + num(c.Amount_Paid));
    m.expected = Math.max(m.expected, num(c.Expected_Amount));
    months.set(month(c.Period), m);
  }
  const recorded = [...months.keys()].sort();
  const start = [month(member(id).Join_Date), recorded[0]].filter(Boolean).sort()[0] || now;
  const end = [now, recorded.at(-1)].filter(Boolean).sort().at(-1);
  const rows = [];
  let carry = 0;
  for (let p = start; p <= end; p = nextMonth(p)) {
    const m = months.get(p) || { paid: 0, expected: 0 };
    const due = m.expected || rateFor(p);
    const have = round(m.paid + carry), covered = Math.min(have, due);
    carry = round(have - covered);
    rows.push({ period: p, due, covered, owe: round(due - covered), hasExpected: m.expected > 0 });
  }
  return {
    rows, months, end,
    owing: round(rows.filter((r) => r.period <= now).reduce((t, r) => t + r.owe, 0)),
    credit: round(carry + rows.filter((r) => r.period > now).reduce((t, r) => t + r.covered, 0)),
    next: rows.find((r) => r.owe > 0) || { period: nextMonth(end), owe: rateFor(nextMonth(end)) }
  };
}

// Splits a payment over unpaid months, oldest first, starting at `from`
function allocate(id, amount, from) {
  const now = month(today()), { rows, end } = ledger(id), lines = [];
  let left = round(num(amount));
  const take = (r) => {
    if (left <= 0 || r.owe <= 0 || r.period < from) return;
    const paid = Math.min(left, r.owe), full = paid === r.owe, future = r.period > now;
    lines.push({
      Period: r.period,
      // Count a month's due once; a part-paid future month is pure credit
      Expected_Amount: r.hasExpected || (future && !full) ? 0 : r.due,
      Amount_Paid: paid,
      Status: !full ? "Partial" : future ? "Advance" : "Paid"
    });
    left = round(left - paid);
  };
  rows.forEach(take);
  let p = nextMonth(end);
  while (p < from) p = nextMonth(p);
  for (let i = 0; left > 0 && i < 120; i++, p = nextMonth(p)) {
    const due = rateFor(p);
    if (due <= 0) break;
    take({ period: p, due, owe: due, hasExpected: false });
  }
  return { lines, unallocated: left, credit: round(lines.filter((l) => l.Period > now).reduce((t, l) => t + l.Amount_Paid, 0)) };
}

function loanSummary(id) {
  const loan = db.Loans.find((l) => l.Member_ID === id && ["Active", "Polling", "Awaiting_Treasurer"].includes(l.Status));
  if (!loan) return "No open loan.";
  if (loan.Status !== "Active") return `Loan of ${money(loan.Requested_Amount)} is waiting for a vote or verdict.`;
  const paid = db.Loan_Payments.filter((p) => p.Loan_ID === loan.Loan_ID)
    .sort((a, b) => day(a.Payment_Date).localeCompare(day(b.Payment_Date)));
  const last = paid.at(-1);
  return `Loan balance ${money(Math.max(0, round(num(loan.Total_Repayable) - sum(paid, "Amount_Paid"))))} of ${money(loan.Total_Repayable)}. ` +
    (last ? `Last repayment ${money(last.Amount_Paid)} on ${day(last.Payment_Date)}.` : "No repayments yet.");
}

/* ---------- Rendering ---------- */

function toast(message, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 5000);
}

// index.html has no credit line, so add it to the passbook once
function ensureCreditLine() {
  if ($('[data-kpi="credit"]')) return;
  const row = document.createElement("div");
  row.innerHTML = '<dt>Carryover credit</dt><dd data-kpi="credit">—</dd>';
  $('[data-kpi="arrears"]').parentElement.after(row);
}

function renderHistory() {
  const now = month(today()), { months } = ledger(me.Member_ID);
  $("#history").innerHTML = list([...months].sort(([a], [b]) => b.localeCompare(a)).map(([period, m]) => {
    const due = m.expected || rateFor(period);
    const status = m.paid >= due ? (period > now ? "Advance" : "Paid") : m.paid > 0 ? "Partial" : "Missed";
    return `<tr><td>${period}</td><td>${money(m.paid)} of ${money(due)}</td><td><span class="badge ${status}">${status}</span></td></tr>`;
  }), "");
}

function render() {
  const mine = db.Contributions.filter((c) => c.Member_ID === me.Member_ID);
  const bank = [...db.Bank_Log].sort((a, b) => day(a.Date).localeCompare(day(b.Date))).at(-1);
  ensureCreditLine();
  const kpis = {
    myPaid: money(sum(mine, "Amount_Paid")),
    arrears: money(Math.max(0, num(me.Arrears_Balance))),
    credit: money(ledger(me.Member_ID).credit),
    groupPool: money(sum(db.Contributions, "Amount_Paid")),
    bankBalance: bank ? money(bank.Actual_Bank_Balance) : "Not confirmed",
    activeLoans: db.Loans.filter((l) => l.Status === "Active").length
  };
  for (const [k, v] of Object.entries(kpis)) $(`[data-kpi="${k}"]`).textContent = v;
  $("#who").textContent = `${me.Alias} (${me.Role})`;

  $("#announcements").innerHTML = list(db.Forum_Events.filter((f) => f.Type === "Announcement")
    .map((f) => `<li>${esc(f.Title)}: ${esc(f.Message_or_Details)}</li>`), "No announcements yet.");
  renderForum();
  renderHistory();

  const myLoans = db.Loans.filter((l) => l.Member_ID === me.Member_ID);
  $("#my-loans").innerHTML = list(myLoans.map((l) => `<p>${esc(l.Reason)}: ${money(l.Requested_Amount)}, ${esc(l.Status)}. ${esc(l.Treasurer_Verdict_Note)}</p>`), "No loans yet.");
  const why = num(me.Arrears_Balance) > 0 ? "Clear your arrears first."
    : myLoans.some((l) => ["Polling", "Active", "Awaiting_Treasurer"].includes(l.Status)) ? "You already have a loan open."
    : me.Loan_Eligible === "NO" ? "Ask the treasurer why you are not eligible." : "";
  const blocked = Boolean(why);
  $("#ask-loan").disabled = blocked;
  $("#loan-why").textContent = blocked ? `You can't request a loan yet. ${why}` : "";
  $("#rate-note").textContent = `Flat one-time interest: ${setting(KEYS.interest)}%`;

  $("#poll-list").innerHTML = list(db.Polls_Votes.filter((p) => p.Status === "Open" && day(p.Deadline) >= today()).map((p) => {
    const own = loanById(p.Related_Loan_ID)?.Member_ID === me.Member_ID;
    const buttons = own ? "<p>You can't vote on your own loan.</p>"
      : voted().includes(p.Poll_ID) ? "<p>You have voted.</p>"
      : ["Yes", "No"].map((v) => `<button data-poll="${esc(p.Poll_ID)}" data-vote="${v}">Vote ${v}</button>`).join(" ");
    return `<article class="card"><h3>${esc(p.Title_or_Question)}</h3><p>Closes ${day(p.Deadline)}. Yes ${num(p.Votes_Yes)}, No ${num(p.Votes_No)}</p>${buttons}</article>`;
  }), "Nothing to vote on right now.");

  renderTreasurer();
  route();
}

function renderForum() {
  $("#posts").innerHTML = [["Announcement", "Announcements"], ["Event", "Events"], ["Discussion", "Discussions"]].map(([type, title]) =>
    `<h3>${title}</h3>` + list(db.Forum_Events.filter((f) => f.Type === type).map((f) => `<article class="card">
      <h4>${esc(f.Title)}</h4>
      ${f.Event_Date ? `<p>${esc(day(f.Event_Date))}</p>` : ""}
      <p>${esc(f.Message_or_Details)}</p>
      <p class="comments">${esc(f.Comments_Summary)}</p>
      <form data-action="postForumComment">
        <input type="hidden" name="Item_ID" value="${esc(f.Item_ID)}">
        <label>Comment or recommendation<textarea name="Comment" maxlength="500" required></textarea></label>
        <button>Post comment</button>
      </form>
    </article>`), `No ${title.toLowerCase()} yet.`)).join("");
}

const field = (label, name, type = "number", extra = 'min="0" step="any" required') =>
  `<label>${label}<input name="${name}" type="${type}" ${extra}></label>`;
const select = (label, name, options) =>
  `<label>${label}<select name="${name}" required><option value="">Choose</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</select></label>`;
// novalidate lets the submit handler name each missing field
const form = (action, title, body, button) =>
  `<form class="card" data-action="${action}" novalidate><h3>${title}</h3>${body}<button>${button}</button></form>`;

function renderTreasurer() {
  const box = $("#treasurer");
  if (!isTreasurer()) return void (box.innerHTML = "");
  const people = activeMembers();
  const paidOn = field("Payment date", "Payment_Date", "date", `value="${today()}" required`);
  const note = field("Note (optional)", "Notes", "text", "");
  const positive = 'min="1" step="any" required';
  const standing = people.map((m) => {
    const l = ledger(m.Member_ID);
    return `<tr><td>${esc(m.Alias)}</td><td>${money(l.owing)}</td><td>${money(l.credit)}</td></tr>`;
  }).join("");
  const pending = db.Loans.filter((l) => ["Polling", "Awaiting_Treasurer"].includes(l.Status)).map((l) => {
    const p = db.Polls_Votes.find((x) => x.Related_Loan_ID === l.Loan_ID) || {};
    const closed = l.Status === "Awaiting_Treasurer" || day(p.Deadline) < today() || num(p.Votes_Yes) + num(p.Votes_No) >= people.length - 1;
    const head = `<p>${esc(member(l.Member_ID).Alias)}: ${money(l.Requested_Amount)} for ${esc(l.Reason)}. Yes ${num(p.Votes_Yes)}, No ${num(p.Votes_No)}</p>`;
    if (!closed) return `<div class="card">${head}<p>Voting is open until ${day(p.Deadline)}.</p></div>`;
    return `<form class="card" data-action="treasurerLoanVerdict">${head}<input type="hidden" name="Loan_ID" value="${esc(l.Loan_ID)}">${field("Reason (required to decline)", "Note", "text", "")}<button value="Approve">Approve</button> <button value="Decline">Decline</button></form>`;
  });
  box.innerHTML = `<h2>Treasurer console</h2>` +
    form("recordContribution", "Record contribution",
      select("Member", "Member_ID", people.map((m) => [m.Member_ID, [m.Alias, m.Full_Name, m.Member_ID].filter(Boolean).join(", ")])) +
      '<div id="member-info" aria-live="polite"></div>' +
      field("Start from month", "Period", "month", "required") +
      field("Amount paid (KES)", "Amount_Paid", "number", positive) +
      '<div id="preview" class="scroll" aria-live="polite"></div>' + paidOn + note, "Record contribution") +
    `<div class="card scroll"><h3>Member standing by month schedule</h3><table><thead><tr><th>Member</th><th>Owing</th><th>Credit</th></tr></thead><tbody>${standing}</tbody></table></div>` +
    form("recordLoanPayment", "Record loan repayment",
      select("Loan", "Loan_ID", db.Loans.filter((l) => l.Status === "Active").map((l) => [l.Loan_ID, `${member(l.Member_ID).Alias}: ${l.Reason}`])) +
      field("Amount paid (KES)", "Amount_Paid", "number", positive) + paidOn + note, "Record repayment") +
    form("updateBankBalance", "Update bank balance",
      "<p>All active members will be emailed.</p>" + field("Expected balance (KES)", "Expected_Balance") +
      field("Actual bank balance (KES)", "Actual_Bank_Balance") + note, "Update balance and email members") +
    recordLoanForm(people) +
    `<h3>Pending loan verdicts</h3>` + list(pending, "No loans waiting.") +
    form("updateConfig", "Settings",
      field("Monthly contribution (KES)", "rate", "number", `value="${esc(setting(KEYS.rate))}" ${positive}`) +
      field("Loan interest (%)", "interest", "number", `value="${esc(setting(KEYS.interest))}" min="0" step="any" required`) +
      field("Poll length (days)", "pollDays", "number", `value="${esc(setting(KEYS.pollDays))}" min="1" step="1" required`) +
      field("Effective from", "Effective_Date", "date", `value="${today()}" required`), "Save settings");
}

const recordLoanForm = (people) => form("recordLoan", "Record Existing / Approved Loan",
  select("Member", "memberId", people.map((m) => [m.Member_ID, m.Alias])) +
  field("Requested amount (KES)", "requestedAmount", "number", 'min="1" step="any" required') +
  field("Interest rate (%)", "interestRatePct", "number", 'min="0" step="any" value="0" required') +
  field("Total repayable (KES)", "totalRepayable", "number", 'min="1" step="any" required') +
  field("Start date", "startDate", "date", "required") +
  field("End date (optional)", "endDate", "date", "") +
  `<label>Status<select name="status">${["Active", "Paid", "Cleared", "Awaiting_Treasurer", "Declined"]
    .map((s) => `<option value="${s}">${s.replace("_", " ")}</option>`).join("")}</select></label>` +
  field("Reason", "reason", "text", 'maxlength="300" required') +
  field("Notes (optional)", "notes", "text", 'maxlength="300" placeholder="Approved verbally / Migrated existing loan"') +
  '<p id="record-loan-msg" role="status"></p>', "Record loan");

// Re-query the message line: a successful save re-renders the whole console
function loanMessage(text, ok) {
  const p = $("#record-loan-msg");
  if (!p) return;
  p.className = ok ? "ok-note" : "invalid-note";
  p.textContent = text;
}

async function recordLoan(data, button) {
  const payload = {
    ...data, reason: data.reason.trim(), notes: data.notes.trim(),
    requestedAmount: num(data.requestedAmount), interestRatePct: num(data.interestRatePct), totalRepayable: num(data.totalRepayable)
  };
  if (!payload.reason) return loanMessage("Reason is missing.");
  if (payload.endDate && payload.endDate < payload.startDate) return loanMessage("End date is before the start date.");
  button.disabled = true;
  loanMessage("Saving…", true);
  try {
    await Api.send("recordLoan", payload, auth);
  } catch (e) {
    button.disabled = false;
    return loanMessage(`Not saved. ${e.message}`);
  }
  const done = `Loan of ${money(payload.requestedAmount)} recorded for ${member(payload.memberId).Alias}.`;
  try {
    await refresh();
    loanMessage(done, true);
  } catch {
    loanMessage(`${done} The screen could not refresh, so reload the page. Do not submit again.`, true);
  }
}

// Fill defaults from the chosen member's records
function autofill(f) {
  const id = f.elements.Member_ID.value, info = f.querySelector("#member-info");
  if (!id) {
    f.elements.Period.value = f.elements.Amount_Paid.value = info.innerHTML = "";
    return preview(f);
  }
  const l = ledger(id);
  const last = db.Contributions.filter((c) => c.Member_ID === id && num(c.Amount_Paid) > 0)
    .sort((a, b) => day(a.Payment_Date).localeCompare(day(b.Payment_Date)) || month(a.Period).localeCompare(month(b.Period))).at(-1);
  f.elements.Period.value = l.next.period;
  f.elements.Amount_Paid.value = l.next.owe || "";
  info.innerHTML =
    `<p>${last ? `Last contribution: ${money(last.Amount_Paid)} for ${month(last.Period)}, paid ${day(last.Payment_Date) || "(no date)"}.` : "No contributions recorded."}</p>` +
    `<p>Owing ${money(l.owing)}. Carryover credit ${money(l.credit)}.</p><p>${esc(loanSummary(id))}</p>`;
  preview(f);
}

function preview(f) {
  const { Member_ID, Period, Amount_Paid } = f.elements, box = f.querySelector("#preview");
  if (!Member_ID.value || !Period.value || !(num(Amount_Paid.value) > 0)) return void (box.innerHTML = "");
  const a = allocate(Member_ID.value, Amount_Paid.value, Period.value);
  const older = ledger(Member_ID.value).rows.some((r) => r.owe > 0 && r.period < Period.value);
  box.innerHTML = `<table><thead><tr><th>Month</th><th>Applies</th><th>Status</th></tr></thead><tbody>${a.lines.map((l) =>
    `<tr><td>${l.Period}</td><td>${money(l.Amount_Paid)}</td><td><span class="badge ${l.Status}">${l.Status}</span></td></tr>`).join("")}</tbody></table>` +
    `<p>Credit for months after this one: ${money(a.credit)}</p>` +
    (older ? "<p><strong>Older months are still unpaid and will be skipped.</strong></p>" : "") +
    (a.unallocated ? `<p><strong>${money(a.unallocated)} can't be allocated. Check the Config rates.</strong></p>` : "");
}

// One message per missing or invalid field, using the visible label
const problems = (f) => [...f.elements]
  .filter((el) => el.name && el.willValidate && !el.validity.valid)
  .map((el) => {
    const label = el.closest("label")?.firstChild.textContent.trim() || el.name;
    return el.validity.valueMissing ? `${label} is missing` : `${label}: ${el.validationMessage}`;
  });

function route() {
  const views = [...document.querySelectorAll(".view")];
  const current = views.find((v) => `#${v.id}` === location.hash) || views[0];
  views.forEach((v) => (v.hidden = v !== current));
  document.querySelectorAll("nav a").forEach((a) => a.toggleAttribute("aria-current", a.hash === `#${current.id}`));
  $("#treasurer").hidden = !isTreasurer() || current.id !== "dashboard";
}

/* ---------- Session and actions ---------- */

async function refresh() {
  db = await Api.getData(auth);
  for (const tab of ["Members", "Contributions", "Loans", "Loan_Payments"])
    db[tab].forEach((r) => (r.Member_ID = String(r.Member_ID ?? "").trim()));
  me = db.Members.find((m) => String(m.Email).trim().toLowerCase() === auth.email.toLowerCase());
  if (me?.Status !== "Active") throw new Error("Account not active");
  $("#login").hidden = true;
  $("#app").hidden = false;
  render();
}

function signOut() {
  sessionStorage.clear();
  db = me = auth = null;
  $("#posts").innerHTML = "";
  $("#treasurer").innerHTML = "";
  $("#app").hidden = true;
  $("#login").hidden = false;
}

async function send(action, data, button, done) {
  button.disabled = true;
  try {
    await Api.send(action, data, auth);
  } catch (e) {
    button.disabled = false;
    toast(`Not saved. ${e.message}`, "error");
    return false;
  }
  toast(done);
  if (action === "castVote") sessionStorage.setItem(`voted:${me.Member_ID}`, JSON.stringify([...voted(), data.Poll_ID]));
  button.disabled = false;
  try { await refresh(); } catch { toast("Saved, but the screen could not refresh. Reload the page.", "error"); }
  return true;
}

const messages = { recordBankCharge: "Bank charge logged", recordContribution: "Contribution recorded", recordLoanPayment: "Repayment recorded", updateBankBalance: "Balance updated and members notified", postForumComment: "Comment posted", treasurerLoanVerdict: "Verdict saved", updateConfig: "Settings saved", requestLoan: "Loan request sent" };
const treasurerActions = ["recordContribution", "recordLoanPayment", "updateBankBalance", "treasurerLoanVerdict", "updateConfig", "recordLoan", "recordBankCharge"];

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, button = e.submitter || f.querySelector("button");
  if (button.disabled) return;
  const data = Object.fromEntries(new FormData(f));
  if (f.id === "login-form") {
    button.disabled = true;
    try {
      auth = { email: data.email.trim(), token: data.token };
      await refresh();
      sessionStorage.setItem("auth", JSON.stringify(auth));
      f.reset();
      toast(`Signed in as ${me.Alias}`);
    } catch (err) { signOut(); toast(`Could not sign in. ${err.message}`, "error"); }
    button.disabled = false;
    return;
  }
  const action = f.dataset.action;
  if (treasurerActions.includes(action) && !isTreasurer()) return toast("Treasurer only.", "error");
  const missing = problems(f);
  if (missing.length) {
    const text = `${missing.join(". ")}.`;
    return action === "recordLoan" ? loanMessage(text) : toast(text, "error");
  }
  if (action === "recordLoan") return recordLoan(data, button);
  if (action === "recordContribution") {
    const a = allocate(data.Member_ID, data.Amount_Paid, data.Period);
    if (!a.lines.length || a.unallocated) return toast("This amount can't be fully allocated. Check the Config rates.", "error");
    data.Alias = member(data.Member_ID).Alias;
    data.Amount_Paid = num(data.Amount_Paid);
    data.Allocations = a.lines;
  }
  if (action === "treasurerLoanVerdict") {
    data.Verdict = button.value;
    if (data.Verdict === "Decline" && !data.Note.trim()) return toast("Add a reason before declining.", "error");
  }
  if (action === "postForumComment") {
    data.Comment = data.Comment.trim();
    if (!data.Comment) return toast("Write a comment first.", "error");
  }
  if (action === "requestLoan") {
    data.Member_ID = me.Member_ID;
    data.Interest_Rate_Pct = setting(KEYS.interest);
    data.Total_Repayable = Math.round(num(data.Requested_Amount) * (100 + num(data.Interest_Rate_Pct))) / 100;
  }
  if (await send(action, data, button, messages[action]) && action === "requestLoan") {
    f.reset();
    $("#loan-dialog").close();
  }
});

document.addEventListener("change", (e) => {
  if (e.target.name === "Member_ID" && e.target.form?.dataset.action === "recordContribution") autofill(e.target.form);
});
document.addEventListener("input", (e) => {
  const loanForm = e.target.form?.dataset.action === "recordLoan" && e.target.form;
  if (loanForm && ["requestedAmount", "interestRatePct"].includes(e.target.name)) {
    const { requestedAmount: a, interestRatePct: r, totalRepayable: t } = loanForm.elements;
    t.value = num(a.value) > 0 ? Math.round(num(a.value) * (100 + num(r.value)) / 100) : "";
  }
  if (["Period", "Amount_Paid"].includes(e.target.name) && e.target.form?.dataset.action === "recordContribution") preview(e.target.form);
});

document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b?.dataset.vote) send("castVote", { Poll_ID: b.dataset.poll, Vote: b.dataset.vote }, b, "Vote recorded");
  if (b?.id === "ask-loan") $("#loan-dialog").showModal();
  if (b?.id === "close-loan") $("#loan-dialog").close();
  if (b?.id === "switch") signOut();
});
window.addEventListener("hashchange", () => me && route());

$("#demo-hint").hidden = !Api.isMock;
auth = JSON.parse(sessionStorage.getItem("auth") || "null");
if (auth) refresh().catch(() => { signOut(); toast("Please sign in again.", "error"); });
else signOut();
