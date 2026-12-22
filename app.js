"use strict";
const { KEYS, ACTIONS } = window.APP_CONFIG;
const $ = (s) => document.querySelector(s);
let db, me, auth;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v) => Number(v) || 0;
const sum = (rows, key) => rows.reduce((t, r) => t + num(r[key]), 0);
const money = (v) => `KES ${num(v).toLocaleString("en-KE")}`;
const day = (v) => String(v || "").slice(0, 10);
const today = () => new Date().toLocaleDateString("en-CA");
const member = (id) => db.Members.find((m) => m.Member_ID === id) || {};
const loanById = (id) => db.Loans.find((l) => l.Loan_ID === id);
const isTreasurer = () => me?.Role === "Treasurer";
const list = (items, empty) => items.length ? items.join("") : `<p>${empty}</p>`;
const setting = (key, on = today()) => db.Config
  .filter((c) => c.Setting_Key === key && day(c.Effective_Date) <= on)
  .sort((a, b) => day(a.Effective_Date).localeCompare(day(b.Effective_Date))).at(-1)?.Setting_Value ?? "";
const voted = () => JSON.parse(sessionStorage.getItem(`voted:${me.Member_ID}`) || "[]");

function toast(message, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 5000);
}

function render() {
  const mine = db.Contributions.filter((c) => c.Member_ID === me.Member_ID);
  const bank = [...db.Bank_Log].sort((a, b) => day(a.Date).localeCompare(day(b.Date))).at(-1);
  const kpis = {
    myPaid: money(sum(mine, "Amount_Paid")),
    arrears: money(Math.max(0, num(me.Arrears_Balance))),
    groupPool: money(sum(db.Contributions, "Amount_Paid")),
    bankBalance: bank ? money(bank.Actual_Bank_Balance) : "Not confirmed",
    activeLoans: db.Loans.filter((l) => l.Status === "Active").length
  };
  for (const [k, v] of Object.entries(kpis)) $(`[data-kpi="${k}"]`).textContent = v;
  $("#who").textContent = `${me.Alias} (${me.Role})`;

  $("#announcements").innerHTML = list(db.Forum_Events.filter((f) => f.Type === "Announcement")
    .map((f) => `<li>${esc(f.Title)}: ${esc(f.Message_or_Details)}</li>`), "No announcements yet.");
  renderForum();

  $("#history").innerHTML = list([...mine].sort((a, b) => String(b.Period).localeCompare(String(a.Period)))
    .map((c) => `<tr><td>${esc(String(c.Period).slice(0, 7))}</td><td>${money(c.Amount_Paid)} of ${money(c.Expected_Amount)}</td><td><span class="badge ${esc(c.Status)}">${esc(c.Status)}</span></td></tr>`), "");

  const myLoans = db.Loans.filter((l) => l.Member_ID === me.Member_ID);
  $("#my-loans").innerHTML = list(myLoans.map((l) => `<p>${esc(l.Reason)}: ${money(l.Requested_Amount)}, ${esc(l.Status)}. ${esc(l.Treasurer_Verdict_Note)}</p>`), "No loans yet.");
  const reasons = [
    num(me.Arrears_Balance) > 0 && `You have ${money(me.Arrears_Balance)} in arrears. Clear it first.`,
    myLoans.some((l) => ["Polling", "Active"].includes(l.Status)) && "You already have a loan pending or active."
  ].filter(Boolean);
  if (me.Loan_Eligible === "NO" && !reasons.length) reasons.push("Your record is marked not eligible. Ask the treasurer why.");
  $("#ask-loan").disabled = reasons.length > 0;
  $("#loan-why").textContent = reasons.length ? `You can't request a loan yet. ${reasons.join(" ")}` : "You can request a loan.";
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
  $("#posts").innerHTML = [["Announcement", "Announcements"], ["Event", "Events"], ["Discussion", "Discussions"], ["Recommendation", "Recommendations"]].map(([type, title]) =>
    `<h3>${title}</h3>` + list(db.Forum_Events.filter((f) => f.Type === type).map((f) => `<article class="card">
      <h4>${esc(f.Title)}</h4>${f.Event_Date ? `<p>${esc(day(f.Event_Date))}</p>` : ""}
      <p>${esc(f.Message_or_Details)}</p><p class="comments">${esc(f.Comments_Summary)}</p>
      <form data-action="postForumComment"><input type="hidden" name="Item_ID" value="${esc(f.Item_ID)}">
        <label>Comment<textarea name="Comment" maxlength="500" required></textarea></label><button>Post comment</button></form>
    </article>`), `No ${title.toLowerCase()} yet.`)).join("");
}

const field = (label, name, type = "number", extra = 'min="0" step="any" required') => `<label>${label}<input name="${name}" type="${type}" ${extra}></label>`;
const select = (label, name, options) => `<label>${label}<select name="${name}" required><option value="">Choose</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</select></label>`;
const form = (action, title, body, button) => `<form class="card" data-action="${action}"><h3>${title}</h3>${body}<button>${button}</button></form>`;

const cents = (v) => Math.round(num(v) * 100) / 100;
const periodOf = (v) => String(v || "").slice(0, 7);
const addMonth = (p, n = 1) => { const [y, m] = p.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
// null means no rate is known for that month
function due(memberId, period) {
  const rows = db.Contributions.filter((c) => c.Member_ID === memberId && periodOf(c.Period) === period);
  const expected = num(rows[0]?.Expected_Amount) || num(setting(KEYS.rate, `${period}-01`));
  return expected ? Math.max(0, cents(expected - sum(rows, "Amount_Paid"))) : null;
}
function periods(memberId) {
  const known = db.Contributions.filter((c) => c.Member_ID === memberId).map((c) => periodOf(c.Period)).sort();
  let p = periodOf(member(memberId).Join_Date) || known[0] || periodOf(today());
  const out = [], end = addMonth(periodOf(today()), 12);
  for (; p <= end; p = addMonth(p)) out.push(p);
  return out;
}
function split(memberId, start, amount) {
  const parts = [];
  for (let p = start, left = cents(amount), i = 0; left > 0 && i < 36; p = addMonth(p), i++) {
    const owed = due(memberId, p);
    if (owed === null) break;
    const pay = Math.min(owed, left);
    if (pay > 0) parts.push({ Period: p, Amount_Paid: pay });
    left = cents(left - pay);
  }
  return parts;
}
const balance = (l) => Math.max(0, cents(num(l.Total_Repayable) - sum(db.Loan_Payments.filter((p) => p.Loan_ID === l.Loan_ID), "Amount_Paid")));
const expectedBank = () => cents(sum(db.Contributions, "Amount_Paid") + sum(db.Loan_Payments, "Amount_Paid")
  - sum(db.Loans.filter((l) => ["Active", "Repaid"].includes(l.Status)), "Requested_Amount"));

// Keeps dependent fields in step with whatever the treasurer changed
function sync(f, changed) {
  const e = f.elements, action = f.dataset.action;
  if (action === "recordContribution") {
    const id = e.Member_ID.value;
    if (changed === "Member_ID") {
      const all = id ? periods(id) : [];
      e.Period.innerHTML = all.map((p) => `<option value="${p}">${p}${due(id, p) === 0 ? " (paid)" : ""}</option>`).join("");
      e.Period.value = all.find((p) => due(id, p) > 0) || all.at(-1) || "";
    }
    const owed = id ? due(id, e.Period.value) : null;
    if (changed === "Member_ID" || changed === "Period") e.Amount_Paid.value = owed || "";
    const parts = e.split.checked && id ? split(id, e.Period.value, e.Amount_Paid.value) : [];
    f.querySelector("output").textContent = !id ? "" : owed === null ? "No rate in Config for this month."
      : `Remaining for ${e.Period.value}: ${money(owed)}.` + (parts.length ? ` Will record: ${parts.map((p) => `${p.Period} ${money(p.Amount_Paid)}`).join(", ")}` : "");
  }
  if (action === "recordLoanPayment") {
    const l = loanById(e.Loan_ID.value);
    f.querySelector("output").textContent = l ? `Remaining: ${money(balance(l))}` : "";
    f.querySelectorAll("[data-fill]").forEach((b) => (b.disabled = !l));
  }
  if (action === "updateBankBalance") {
    const diff = cents(e.Actual_Bank_Balance.value - e.Expected_Balance.value);
    f.querySelector("output").textContent = e.Actual_Bank_Balance.value === "" ? "" : `Difference: ${money(diff)}${diff ? (diff > 0 ? " (bank has more)" : " (bank is short)") : " (matches)"}`;
  }
}

function renderTreasurer() {
  const box = $("#treasurer");
  if (!isTreasurer()) return void (box.innerHTML = "");
  const people = db.Members.filter((m) => m.Status === "Active");
  const paidOn = field("Payment date", "Payment_Date", "date", `value="${today()}" required`);
  const note = field("Note (optional)", "Notes", "text", "");
  const positive = 'min="0.01" step="any" required';
  const pending = db.Loans.filter((l) => l.Status === "Polling").map((l) => {
    const p = db.Polls_Votes.find((x) => x.Related_Loan_ID === l.Loan_ID) || {};
    const closed = day(p.Deadline) < today() || num(p.Votes_Yes) + num(p.Votes_No) >= people.length - 1;
    const head = `<p>${esc(member(l.Member_ID).Alias)}: ${money(l.Requested_Amount)} for ${esc(l.Reason)}. Yes ${num(p.Votes_Yes)}, No ${num(p.Votes_No)}</p>`;
    if (!closed) return `<div class="card">${head}<p>Voting is open until ${day(p.Deadline)}.</p></div>`;
    return `<form class="card" data-action="treasurerLoanVerdict">${head}<input type="hidden" name="Loan_ID" value="${esc(l.Loan_ID)}">${field("Reason (required to decline)", "Note", "text", "")}<button value="Approve">Approve</button> <button value="Decline">Decline</button></form>`;
  });
  const loans = db.Loans.filter((l) => l.Status === "Active" && balance(l) > 0)
    .map((l) => [l.Loan_ID, `${l.Loan_ID}: ${member(l.Member_ID).Alias}, ${money(balance(l))} left`]);
  box.innerHTML = `<h2>Treasurer console</h2>` +
    form("recordContribution", "Record contribution",
      select("Member", "Member_ID", people.map((m) => [m.Member_ID, `${m.Alias} (${m.Member_ID})`])) +
      `<label>Month<select name="Period" required></select></label>` +
      field("Amount paid (KES)", "Amount_Paid", "number", positive) +
      `<label class="check"><input type="checkbox" name="split"> Split advance into months</label><output></output>` + paidOn + note, "Record contribution") +
    form("recordLoanPayment", "Record loan repayment",
      select("Loan", "Loan_ID", loans) + `<output></output><p>${[["Full", 1], ["Half", .5], ["Quarter", .25]].map(([t, v]) => `<button type="button" class="chip" data-fill="${v}" disabled>${t}</button>`).join(" ")}</p>` +
      field("Amount paid (KES)", "Amount_Paid", "number", positive) + paidOn + note, "Record repayment") +
    form("updateBankBalance", "Update bank balance",
      "<p>All active members will be emailed.</p>" + field("Expected balance (KES)", "Expected_Balance", "number", `value="${expectedBank()}" step="any" required`) +
      field("Actual bank balance (KES)", "Actual_Bank_Balance") + "<output></output>" + note, "Update balance and email members") +
    `<h3>Pending loan verdicts</h3>` + list(pending, "No loans waiting.") +
    form("updateConfig", "Settings",
      field("Monthly contribution (KES)", "rate", "number", `value="${esc(setting(KEYS.rate))}" ${positive}`) +
      field("Loan interest (%)", "interest", "number", `value="${esc(setting(KEYS.interest))}" min="0" step="any" required`) +
      field("Poll length (days)", "pollDays", "number", `value="${esc(setting(KEYS.pollDays))}" min="1" step="1" required`) +
      field("Effective from", "Effective_Date", "date", `value="${today()}" required`), "Save settings");
}

function route() {
  const views = [...document.querySelectorAll(".view")];
  const current = views.find((v) => `#${v.id}` === location.hash) || views[0];
  views.forEach((v) => (v.hidden = v !== current));
  document.querySelectorAll("nav a").forEach((a) => a.toggleAttribute("aria-current", a.hash === `#${current.id}`));
  $("#treasurer").hidden = !isTreasurer() || current.id !== "dashboard";
}

async function refresh() {
  db = await Api.getData(auth);
  me = db.Members.find((m) => String(m.Email).toLowerCase() === auth.email.toLowerCase());
  if (me?.Status !== "Active") throw new Error("Account not active");
  $("#login").hidden = true;
  $("#skeleton").hidden = true;
  $("#app").hidden = false;
  render();
}

function signOut() {
  sessionStorage.clear();
  db = me = auth = null;
  $("#posts").innerHTML = "";
  $("#treasurer").innerHTML = "";
  $("#app").hidden = true;
  $("#skeleton").hidden = true;
  $("#login").hidden = false;
}

function receipt(action, itemId, text) {
  const el = document.createElement("div");
  el.className = "card receipt";
  el.innerHTML = `<p><b>${esc(messages[action])}</b> at ${new Date().toLocaleTimeString()}<br>${esc(text)}</p><button type="button" class="chip" data-dismiss>Dismiss</button>`;
  const target = itemId ? $(`input[value="${CSS.escape(itemId)}"]`)?.form : $(`form[data-action="${action}"]`);
  if (target) target.before(el); else $(".view:not([hidden])").prepend(el);
  el.scrollIntoView({ block: "nearest" });
}

// payloads: one write each, sent in order with the existing actions
async function send(action, payloads, button, summary) {
  const buttons = button.form ? [...button.form.querySelectorAll("button")] : [button];
  buttons.forEach((b) => (b.disabled = true));
  button.classList.add("busy");
  let saved = 0, error;
  try {
    for (const data of payloads) { await Api.send(action, data, auth); saved++; }
  } catch (e) { error = e; }
  buttons.forEach((b) => (b.disabled = false));
  button.classList.remove("busy");
  if (error && !saved) { toast(`Not confirmed. ${error.message}. Check the records before retrying.`, "error"); return false; }
  if (action === "castVote") sessionStorage.setItem(`voted:${me.Member_ID}`, JSON.stringify([...voted(), payloads[0].Poll_ID]));
  if (error) toast(`Only ${saved} of ${payloads.length} months confirmed. Check the history before retrying.`, "error");
  else toast(messages[action]);
  try { await refresh(); } catch { toast("Saved, but the screen could not refresh. Reload the page.", "error"); return true; }
  if (!error) receipt(action, payloads[0].Item_ID, summary);
  return true;
}

const messages = { recordContribution: "Contribution recorded", recordLoanPayment: "Repayment recorded", updateBankBalance: "Balance updated and members notified", treasurerLoanVerdict: "Verdict saved", updateConfig: "Settings saved", requestLoan: "Loan request sent", castVote: "Vote recorded", postForumComment: "Comment posted", [ACTIONS.createPost]: "Posted to the forum" };

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, button = e.submitter || f.querySelector("button:not([type=button])");
  const data = Object.fromEntries(new FormData(f));
  if (f.id === "login-form") {
    button.disabled = true;
    button.classList.add("busy");
    try {
      auth = { email: data.email.trim(), token: data.token };
      $("#login").hidden = true;
      $("#skeleton").hidden = false;
      await refresh();
      sessionStorage.setItem("auth", JSON.stringify(auth));
      f.reset();
      toast(`Signed in as ${me.Alias}`);
    } catch (err) { signOut(); toast(`Could not sign in. ${err.message}`, "error"); }
    button.disabled = false;
    button.classList.remove("busy");
    return;
  }
  const action = f.dataset.action;
  let payloads = [data], summary = data.Title || data.Comment || data.Reason || "";
  if (action === "recordContribution") {
    const owed = due(data.Member_ID, data.Period);
    if (data.split) {
      const parts = split(data.Member_ID, data.Period, data.Amount_Paid);
      if (cents(sum(parts, "Amount_Paid")) !== cents(data.Amount_Paid)) return toast("The amount can't be fully split. Check the Config rate or lower it.", "error");
      delete data.split;
      payloads = parts.map((p) => ({ ...data, ...p }));
    } else if (owed !== null && num(data.Amount_Paid) > owed) return toast(`Only ${money(owed)} is due for that month. Tick the split option for advances.`, "error");
    summary = `${member(data.Member_ID).Alias}: ${payloads.map((p) => `${p.Period} ${money(p.Amount_Paid)}`).join(", ")}`;
  }
  if (action === "recordLoanPayment") {
    if (num(data.Amount_Paid) > balance(loanById(data.Loan_ID))) return toast("That is more than the remaining balance.", "error");
    summary = `${data.Loan_ID}: ${money(data.Amount_Paid)} on ${data.Payment_Date}`;
  }
  if (action === "updateBankBalance") summary = `Actual ${money(data.Actual_Bank_Balance)}, expected ${money(data.Expected_Balance)}`;
  if (action === "treasurerLoanVerdict") {
    data.Verdict = button.value;
    if (data.Verdict === "Decline" && !data.Note.trim()) return toast("Add a reason before declining.", "error");
    summary = `${data.Loan_ID}: ${data.Verdict}`;
  }
  if (action === "postForumComment" && !data.Comment.trim()) return toast("Write a comment first.", "error");
  if (action === ACTIONS.createPost) {
    if (!data.Title.trim() || !data.Message_or_Details.trim()) return toast("Add a title and a message.", "error");
    if (data.Type !== "Event") delete data.Event_Date;
  }
  if (action === "requestLoan") {
    data.Member_ID = me.Member_ID;
    data.Interest_Rate_Pct = setting(KEYS.interest);
    data.Total_Repayable = Math.round(num(data.Requested_Amount) * (100 + num(data.Interest_Rate_Pct))) / 100;
    summary = `${money(data.Requested_Amount)}, total repayable ${money(data.Total_Repayable)}`;
  }
  if (await send(action, payloads, button, summary)) {
    if (action === "requestLoan") { f.reset(); $("#loan-dialog").close(); }
    if (action === ACTIONS.createPost) { f.reset(); eventDate(); }
  }
});

function eventDate() {
  const f = $("#composer"), on = f.elements.Type.value === "Event";
  $("#event-date").hidden = !on;
  f.elements.Event_Date.required = on;
}
document.addEventListener("input", (e) => {
  const f = e.target.form;
  if (f?.id === "composer") eventDate();
  else if (f?.dataset.action) sync(f, e.target.name);
});

document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b?.dataset.vote) send("castVote", [{ Poll_ID: b.dataset.poll, Vote: b.dataset.vote }], b, `You voted ${b.dataset.vote}`);
  if (b?.id === "ask-loan") $("#loan-dialog").showModal();
  if (b?.id === "close-loan") $("#loan-dialog").close();
  if (b?.id === "switch") signOut();
  if (b?.dataset.dismiss !== undefined) b.closest(".receipt").remove();
  if (b?.dataset.fill) {
    b.form.elements.Amount_Paid.value = cents(balance(loanById(b.form.elements.Loan_ID.value)) * b.dataset.fill);
  }
});
window.addEventListener("hashchange", () => me && route());

$("#composer").dataset.action = ACTIONS.createPost;
$("#demo-hint").hidden = !Api.isMock;
auth = JSON.parse(sessionStorage.getItem("auth") || "null");
if (auth) $("#skeleton").hidden = false;
if (auth) refresh().catch(() => { signOut(); toast("Please sign in again.", "error"); });
else signOut();
