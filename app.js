"use strict";
const { KEYS } = window.APP_CONFIG;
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
const setting = (key) => db.Config
  .filter((c) => c.Setting_Key === key && day(c.Effective_Date) <= today())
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
  const why = num(me.Arrears_Balance) > 0 ? "Clear your arrears first."
    : myLoans.some((l) => ["Polling", "Active"].includes(l.Status)) ? "You already have a loan open."
    : me.Loan_Eligible === "NO" ? "Ask the treasurer why you are not eligible." : "";
  const blocked = me.Loan_Eligible === "NO" || Boolean(why);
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
const form = (action, title, body, button) =>
  `<form class="card" data-action="${action}"><h3>${title}</h3>${body}<button>${button}</button></form>`;

function renderTreasurer() {
  const box = $("#treasurer");
  if (!isTreasurer()) return void (box.innerHTML = "");
  const people = db.Members.filter((m) => m.Status === "Active");
  const paidOn = field("Payment date", "Payment_Date", "date", `value="${today()}" required`);
  const note = field("Note (optional)", "Notes", "text", "");
  const positive = 'min="1" step="any" required';
  const pending = db.Loans.filter((l) => l.Status === "Polling").map((l) => {
    const p = db.Polls_Votes.find((x) => x.Related_Loan_ID === l.Loan_ID) || {};
    const closed = day(p.Deadline) < today() || num(p.Votes_Yes) + num(p.Votes_No) >= people.length - 1;
    const head = `<p>${esc(member(l.Member_ID).Alias)}: ${money(l.Requested_Amount)} for ${esc(l.Reason)}. Yes ${num(p.Votes_Yes)}, No ${num(p.Votes_No)}</p>`;
    if (!closed) return `<div class="card">${head}<p>Voting is open until ${day(p.Deadline)}.</p></div>`;
    return `<form class="card" data-action="treasurerLoanVerdict">${head}<input type="hidden" name="Loan_ID" value="${esc(l.Loan_ID)}">${field("Reason (required to decline)", "Note", "text", "")}<button value="Approve">Approve</button> <button value="Decline">Decline</button></form>`;
  });
  box.innerHTML = `<h2>Treasurer console</h2>` +
    form("recordContribution", "Record contribution",
      select("Member", "Member_ID", people.map((m) => [m.Member_ID, m.Alias])) +
      field("Month (record advance months one at a time)", "Period", "month", "required") +
      field("Amount paid (KES)", "Amount_Paid", "number", positive) + paidOn + note, "Record contribution") +
    form("recordLoanPayment", "Record loan repayment",
      select("Loan", "Loan_ID", db.Loans.filter((l) => l.Status === "Active").map((l) => [l.Loan_ID, `${member(l.Member_ID).Alias}: ${l.Reason}`])) +
      field("Amount paid (KES)", "Amount_Paid", "number", positive) + paidOn + note, "Record repayment") +
    form("updateBankBalance", "Update bank balance",
      "<p>All active members will be emailed.</p>" + field("Expected balance (KES)", "Expected_Balance") +
      field("Actual bank balance (KES)", "Actual_Bank_Balance") + note, "Update balance and email members") +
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

const messages = { recordContribution: "Contribution recorded", recordLoanPayment: "Repayment recorded", updateBankBalance: "Balance updated and members notified", postForumComment: "Comment posted", treasurerLoanVerdict: "Verdict saved", updateConfig: "Settings saved", requestLoan: "Loan request sent" };

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, button = e.submitter || f.querySelector("button");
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
