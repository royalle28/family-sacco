"use strict";
// Shell, charts and Treasurer views, layered on app.js
(() => {
  let openId = "";
  const paymentsOf = (l) => db.Loan_Payments.filter((p) => p.Loan_ID === l.Loan_ID);
  const paidOf = (l) => num(l.paidTotal ?? sum(paymentsOf(l), "Amount_Paid"));
  const left = (l) => Math.max(0, num(l.Total_Repayable) - paidOf(l));
  const empty = (t) => `<p class="card empty">${t}</p>`;
  const bars = (items) => {
    const max = Math.max(1, ...items.map(([, v]) => v));
    return items.map(([n, v]) => `<div class="hbar"><span>${n}</span><b>${money(v)}</b><i style="width:${(Math.max(0, v) / max) * 100}%"></i></div>`).join("");
  };
  function loanCard(l, extra) {
    const pct = l.Status === "Repaid" ? 100 : Math.min(100, Math.round((paidOf(l) / (num(l.Total_Repayable) || 1)) * 100));
    return `<article class="card"><h3>${esc(member(l.Member_ID).Alias)}: ${esc(l.Reason)} <span class="badge">${esc(String(l.Status).replace("_", " "))}</span></h3>
      <progress max="100" value="${pct}"></progress><p>${pct}% paid · ${money(l.Status === "Repaid" ? 0 : left(l))} remaining of ${money(l.Total_Repayable)}</p>${extra}</article>`;
  }
  const history = (l) => paymentsOf(l).map((p) => `<li>${day(p.Payment_Date)}: ${money(p.Amount_Paid)}</li>`).join("") || "<li>No payments yet</li>";

  function figures() {
    const given = db.pool || {};
    const lent = db.Loans.filter((l) => ["Active", "Repaid"].includes(l.Status));
    const bank = [...db.Bank_Log].sort((a, b) => day(a.Date).localeCompare(day(b.Date))).at(-1);
    const fees = num(given.bankFees ?? sum(db.Bank_Charges || [], "amount"));
    const cash = num(given.availableCash ?? (bank ? bank.Actual_Bank_Balance
      : sum(db.Contributions, "Amount_Paid") + sum(db.Loan_Payments, "Amount_Paid") - sum(lent, "Requested_Amount") - fees));
    const out = num(given.moneyOut ?? lent.filter((l) => l.Status === "Active")
      .reduce((t, l) => t + left(l) * num(l.Requested_Amount) / (num(l.Total_Repayable) || 1), 0));
    const interest = num(given.expectedInterest ?? lent.reduce((t, l) => t + num(l.Total_Repayable) - num(l.Requested_Amount), 0));
    const variance = num(given.unexplainedVariance ?? (bank ? Math.max(0, num(bank.Expected_Balance) - num(bank.Actual_Bank_Balance) - fees) : 0));
    return { cash, out: Math.round(out), interest, fees, variance };
  }

  function trend() {
    let rows = db.analytics?.monthly;
    if (!rows) {
      const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 5);
      rows = Array.from({ length: 6 }, () => {
        const month = d.toLocaleDateString("en-CA").slice(0, 7); d.setMonth(d.getMonth() + 1);
        const inMonth = (t) => sum(db[t].filter((r) => String(r.Payment_Date).startsWith(month)), "Amount_Paid");
        return { month, contributions: inMonth("Contributions"), repayments: inMonth("Loan_Payments") };
      });
    }
    const max = Math.max(1, ...rows.flatMap((r) => [num(r.contributions), num(r.repayments)]));
    const col = (v, c, n) => `<i class="${c}" style="height:${(num(v) / max) * 100}%" title="${n}: ${money(v)}"></i>`;
    return `<div class="trend">${rows.map((r) => `<div><div>${col(r.contributions, "a", "Contributions")}${col(r.repayments, "b", "Repayments")}</div><small>${esc(String(r.month).slice(2))}</small></div>`).join("")}</div><p><span class="key a"></span>Contributions <span class="key b"></span>Repayments</p>`;
  }

  function list() {
    const q = $("#q").value.trim().toLowerCase(), st = $("#st").value;
    const found = db.Loans.filter((l) => (!st || l.Status === st) && `${l.Loan_ID} ${l.Member_ID} ${member(l.Member_ID).Alias} ${member(l.Member_ID).Full_Name || ""}`.toLowerCase().includes(q));
    $("#rows").innerHTML = found.map((l) => loanCard(l, `<button type="button" data-open="${esc(l.Loan_ID)}">View details</button>`)).join("") || empty("No matching loans.");
  }

  function drawer() {
    const l = isTreasurer() && loanById(openId), box = $("#drawer");
    box.hidden = !l;
    if (!l) return void (box.innerHTML = "");
    box.innerHTML = `<button type="button" data-close>Close</button>` + loanCard(l, `<ul>${history(l)}</ul>`) +
      (l.Status === "Active" && left(l) > 0 ? form("recordLoanPayment", "Record payment",
        `<input type="hidden" name="Loan_ID" value="${esc(l.Loan_ID)}">` +
        field("Amount (KES)", "Amount_Paid", "number", `min="1" max="${left(l)}" step="1" required`) +
        field("Date", "Payment_Date", "date", `value="${today()}" max="${today()}" required`) +
        field("Note", "Notes", "text", ""), "Record payment") : "");
  }

  function draw() {
    const t = isTreasurer(), f = figures();
    const review = db.Loans.filter((l) => ["Polling", "Awaiting_Treasurer"].includes(l.Status)).length;
    const name = String(db.viewer?.Full_Name || me.Full_Name || db.viewer?.Alias || me.Alias).split(" ")[0];
    $("#hello").textContent = `Hi, ${name}`;
    $("#status").textContent = t && review ? `${review} loan${review > 1 ? "s" : ""} need review`
      : num(me.Arrears_Balance) > 0 ? `You have ${money(me.Arrears_Balance)} in arrears` : "Your SACCO is up to date";
    $("#role").textContent = me.Role;
    $("#date").textContent = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    document.querySelectorAll("[data-treasurer]").forEach((a) => (a.hidden = !t));

    $("#viz").innerHTML = `<div class="kpis"><div class="card">Available cash<b>${money(f.cash)}</b></div><div class="card">Out on loans<b>${money(f.out)}</b></div></div>
      <p class="quick"><a href="#loans">My loans</a><a href="#contributions">Contributions</a><a href="#polls">Vote</a></p>
      <div class="card"><h3>Where the money is</h3>${bars([["Available cash", f.cash], ["Out on loans", f.out], ["Expected interest", f.interest], ["Bank fees", f.fees]])}</div>
      <div class="card"><h3>Interest vs. bank costs</h3>${bars([["Expected interest", f.interest], ["Fees + unexplained", f.fees + f.variance]])}
      <p><strong>${f.interest >= f.fees + f.variance ? "Interest covers bank costs." : "Bank costs exceed expected interest."}</strong></p></div>
      <div class="card"><h3>Monthly trend</h3>${trend()}</div>`;

    const mine = db.Loans.filter((l) => l.Member_ID === me.Member_ID);
    $("#my-loans").innerHTML = mine.map((l) => loanCard(l, `<details><summary>Payment history</summary><ul>${history(l)}</ul></details><p>${esc(l.Treasurer_Verdict_Note)}</p>`)).join("") || empty("No loans yet.");

    if (t) {
      list();
      const update = $('#treasurer form[data-action="updateBankBalance"]');
      $("#bank-body").innerHTML = `<div class="card">${bars([["Fees logged", f.fees], ["Unexplained variance", f.variance]])}</div>` +
        form("recordBankCharge", "Log bank fee / charge",
          field("Amount (KES)", "amount", "number", 'min="1" step="any" required') +
          field("Date", "date", "date", `value="${today()}" max="${today()}" required`) +
          field("Description", "description", "text", "required"), "Log charge");
      if (update) $("#bank-body").append(update);
    } else $("#bank-body").innerHTML = $("#rows").innerHTML = "";
    drawer();
  }

  const baseRender = render, baseRefresh = refresh, baseSignOut = signOut;
  render = () => { baseRender(); draw(); };
  refresh = async () => {
    document.body.classList.add("busy");
    try { await baseRefresh(); } finally { document.body.classList.remove("busy"); }
  };
  signOut = () => {
    baseSignOut();
    openId = "";
    document.body.classList.remove("menu");
    ["#viz", "#rows", "#bank-body", "#drawer"].forEach((s) => ($(s).innerHTML = ""));
    $("#drawer").hidden = true;
  };
  $("#q").addEventListener("input", () => db && list());
  $("#st").addEventListener("change", () => db && list());
  document.addEventListener("click", (e) => {
    const open = e.target.closest("[data-open]");
    if (open) { openId = open.dataset.open; drawer(); }
    if (e.target.closest("[data-close]")) { openId = ""; drawer(); }
    if (e.target.closest("#menu")) document.body.classList.toggle("menu");
    else if (e.target.closest("#side a") || !e.target.closest("#side")) document.body.classList.remove("menu");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    openId = ""; document.body.classList.remove("menu"); if (db) drawer();
  });
})();
