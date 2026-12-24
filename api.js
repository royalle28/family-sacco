"use strict";
const Api = (() => {
  const { API_URL, KEYS } = window.APP_CONFIG;
  const TREASURER_ACTIONS = ["recordContribution", "recordLoanPayment", "updateBankBalance", "treasurerLoanVerdict", "updateConfig", "recordLoan", "recordBankCharge"];
  let mock;

  async function request(url, options) {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(`Server error ${res.status}`);
    try { return await res.json(); }
    catch { throw new Error("The server did not return JSON. It may not support this action yet."); }
  }
  // Contract: { ok, action, data, error }
  const unwrap = (r) => {
    if (r?.ok !== true) throw new Error(r?.error || "Request failed");
    return r.data;
  };
  const loadMock = async () => (mock ||= await request("mock-data.json"));
  const sameEmail = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

  // Demo-only writes, kept in memory until reload
  function mockWrite(action, d, email) {
    const t = mock.tabs, today = new Date().toLocaleDateString("en-CA"), id = "DEMO-" + Date.now();
    const actor = t.Members.find((m) => sameEmail(m.Email, email));
    if (TREASURER_ACTIONS.includes(action) && actor?.Role !== "Treasurer") throw new Error("Treasurer only");
    const loan = t.Loans.find((l) => l.Loan_ID === d.Loan_ID);

    if (action === "requestLoan") {
      const days = t.Config.filter((c) => c.Setting_Key === KEYS.pollDays && c.Effective_Date <= today).at(-1)?.Setting_Value;
      const end = new Date();
      end.setDate(end.getDate() + Number(days));
      const deadline = end.toLocaleDateString("en-CA");
      t.Loans.push({ ...d, Loan_ID: id, Request_Date: today, Poll_Deadline: deadline, Status: "Polling" });
      t.Polls_Votes.push({ Poll_ID: "P" + id, Type: "Loan", Related_Loan_ID: id, Title_or_Question: d.Reason, Created_By: actor.Member_ID, Deadline: deadline, Votes_Yes: 0, Votes_No: 0, Status: "Open" });
    } else if (action === "recordLoan") {
      const m = t.Members.find((x) => x.Member_ID === d.memberId && x.Status === "Active");
      const amount = Number(d.requestedAmount), rate = Number(d.interestRatePct), total = Number(d.totalRepayable);
      const open = ["Active", "Polling", "Awaiting_Treasurer"];
      const hasOpen = () => t.Loans.some((l) => l.Member_ID === m.Member_ID && open.includes(l.Status));
      if (!m) throw new Error("Choose an active member");
      if (!(amount > 0) || !(rate >= 0) || !(total > 0)) throw new Error("Check the amount, interest and total");
      if (!d.startDate) throw new Error("Start date is required");
      if (d.endDate && d.endDate < d.startDate) throw new Error("End date is before the start date");
      if (!["Active", "Paid", "Cleared", "Awaiting_Treasurer", "Declined"].includes(d.status)) throw new Error("Unknown status");
      if (open.includes(d.status) && hasOpen()) throw new Error(`${m.Alias} already has an open loan`);
      t.Loans.push({
        Loan_ID: id, Member_ID: m.Member_ID, Reason: d.reason, Requested_Amount: amount,
        Interest_Rate_Pct: rate, Total_Repayable: total, Payment_Plan: "", Request_Date: d.startDate,
        Poll_Deadline: "", Status: d.status,
        // Loans has no Notes or End_Date column, so both go here
        Treasurer_Verdict_Note: [d.notes, d.endDate && `End date: ${d.endDate}`].filter(Boolean).join(" | ")
      });
      m.Loan_Eligible = Number(m.Arrears_Balance) <= 0 && !hasOpen() ? "YES" : "NO";
    } else if (action === "recordBankCharge") {
      if (!(Number(d.amount) > 0) || !d.date) throw new Error("Enter an amount and date");
      (t.Bank_Charges ||= []).push({ ...d, amount: Number(d.amount), id });
    } else if (action === "castVote") {
      t.Polls_Votes.find((p) => p.Poll_ID === d.Poll_ID)[d.Vote === "Yes" ? "Votes_Yes" : "Votes_No"]++;
    } else if (action === "recordContribution") {
      const m = t.Members.find((x) => x.Member_ID === d.Member_ID);
      if (!m) throw new Error(`Unknown Member_ID: ${d.Member_ID || "(blank)"}`);
      if (!d.Allocations?.length) throw new Error("Missing field: Allocations");
      d.Allocations.forEach((a, i) => t.Contributions.push({
        Tx_ID: `${id}-${i + 1}`, Member_ID: m.Member_ID, Alias: m.Alias, ...a,
        Payment_Date: d.Payment_Date, Confirmed_By: actor.Member_ID, Notes: d.Notes
      }));
      // Mirrors the sheet formulas for Arrears_Balance and Loan_Eligible
      const rows = t.Contributions.filter((c) => c.Member_ID === m.Member_ID);
      m.Arrears_Balance = rows.reduce((s, c) => s + Number(c.Expected_Amount) - Number(c.Amount_Paid), 0);
      const hasLoan = t.Loans.some((l) => l.Member_ID === m.Member_ID && l.Status === "Active");
      m.Loan_Eligible = m.Status === "Active" && m.Arrears_Balance <= 0 && !hasLoan ? "YES" : "NO";
    }
    else if (action === "recordLoanPayment") t.Loan_Payments.push({ ...d, Payment_ID: id, Member_ID: loan.Member_ID, Confirmed_By: actor.Member_ID });
    else if (action === "updateBankBalance") t.Bank_Log.push({ ...d, Log_ID: id, Date: today });
    else if (action === "treasurerLoanVerdict") Object.assign(loan, { Status: d.Verdict === "Approve" ? "Active" : "Declined", Treasurer_Verdict_Note: d.Note });
    else if (action === "postForumComment") {
      const item = t.Forum_Events.find((f) => f.Item_ID === d.Item_ID);
      item.Comments_Summary = [item.Comments_Summary, `${actor.Alias}: ${d.Comment}`].filter(Boolean).join("\n");
    } else if (action === "updateConfig") {
      for (const name of ["rate", "interest", "pollDays"])
        t.Config.push({ Setting_Key: KEYS[name], Setting_Value: d[name], Effective_Date: d.Effective_Date });
    } else throw new Error(`Unknown action: ${action}`);
  }

  return {
    isMock: !API_URL,
    async getData({ email, token }) {
      if (API_URL) {
        const url = new URL(API_URL);
        url.searchParams.set("token", token);
        if (email) url.searchParams.set("email", email);
        return unwrap(await request(url.toString()));
      }
      const { demo_token, tabs } = await loadMock();
      const known = tabs.Members.some((m) => sameEmail(m.Email, email) && m.Status === "Active");
      if (!known || token !== demo_token) throw new Error("Email or token is incorrect");
      return structuredClone(tabs);
    },
    async send(action, data, { email, token }) {
      // text/plain avoids a CORS preflight.
      if (API_URL) return unwrap(await request(API_URL, {
        method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action, email, token, data })
      }));
      await loadMock();
      mockWrite(action, data, email);
    }
  };
})();
