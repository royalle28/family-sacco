"use strict";
const Api = (() => {
  const { API_URL, KEYS } = window.APP_CONFIG;
  let mock;

  async function request(url, options) {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(`Server error ${res.status}`);
    return res.json();
  }
  const unwrap = (r) => { if (!r.ok) throw new Error(r.error || "Request failed"); return r.data; };
  // text/plain avoids a CORS preflight, which Apps Script cannot answer
  const post = async (body) => unwrap(await request(API_URL, {
    method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body)
  }));
  const loadMock = async () => (mock ||= await request("mock-data.json"));

  // Demo-only writes, mirroring the Code.gs field names; lost on reload
  function mockWrite(action, d, email) {
    const t = mock.tabs, today = new Date().toLocaleDateString("en-CA"), id = "DEMO-" + Date.now();
    const who = t.Members.find((m) => m.Email.toLowerCase() === email.toLowerCase());
    const loan = t.Loans.find((l) => l.Loan_ID === d.loanId);
    const config = (key) => t.Config.filter((c) => c.Setting_Key === key).at(-1);
    if (action === "requestLoan") {
      const pct = Number(config(KEYS.interest).Setting_Value), end = new Date(Date.now() + config(KEYS.pollDays).Setting_Value * 864e5).toISOString();
      t.Loans.push({ Loan_ID: id, Member_ID: who.Member_ID, Reason: d.reason, Requested_Amount: d.amount, Total_Repayable: d.amount * (1 + pct / 100), Payment_Plan: d.paymentPlan, Request_Date: today, Poll_Deadline: end, Status: "Pending" });
      t.Polls_Votes.push({ Poll_ID: "P" + id, Type: "Loan", Related_Loan_ID: id, Title_or_Question: d.reason, Deadline: end, Votes_Yes: 0, Votes_No: 0, Status: "Open" });
    } else if (action === "castVote") {
      t.Polls_Votes.find((p) => p.Related_Loan_ID === d.loanId)[d.vote === "Yes" ? "Votes_Yes" : "Votes_No"]++;
    } else if (action === "recordContribution") {
      d.payments.forEach((p) => t.Contributions.push({ Member_ID: d.memberId, Period: p.period, Amount_Paid: p.amount, Payment_Date: p.paymentDate }));
    } else if (action === "recordLoanPayment") {
      t.Loan_Payments.push({ Loan_ID: d.loanId, Amount_Paid: d.amount, Payment_Date: d.paymentDate });
      const paid = t.Loan_Payments.filter((p) => p.Loan_ID === d.loanId).reduce((s, p) => s + Number(p.Amount_Paid), 0);
      if (paid >= loan.Total_Repayable) loan.Status = "Cleared";
    } else if (action === "updateBankBalance") {
      t.Bank_Log.push({ Date: today, Expected_Balance: d.expectedBalance, Actual_Bank_Balance: d.actualBalance });
    } else if (action === "treasurerLoanVerdict") {
      Object.assign(loan, { Status: d.verdict, Treasurer_Verdict_Note: d.note });
    } else if (action === "updateConfig") {
      config(d.key).Setting_Value = d.value;
    } else if (action === "postForumComment" && d.itemId) {
      const item = t.Forum_Events.find((f) => f.Item_ID === d.itemId);
      item.Comments_Summary = [item.Comments_Summary, `${who.Alias} (${today}): ${d.message}`].filter(Boolean).join("\n");
    } else if (action === "postForumComment") {
      t.Forum_Events.push({ Item_ID: id, Type: d.type, Title: d.title, Message_or_Details: d.message, Event_Date: d.eventDate, Author_ID: who.Member_ID });
    }
  }

  return {
    isMock: !API_URL,
    async getData({ email, token }) {
      if (API_URL) return post({ action: "getData", email, token });
      const { demo_token, tabs } = await loadMock();
      const known = tabs.Members.some((m) => m.Email.toLowerCase() === email.toLowerCase() && m.Status === "Active");
      if (!known || token !== demo_token) throw new Error("Email or token is incorrect");
      return structuredClone(tabs);
    },
    async bankSummary({ email, token }) {
      if (API_URL) return post({ action: "getBankSummary", email, token });
      const t = (await loadMock()).tabs, total = (rows, k) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
      return { expectedBalance: total(t.Contributions, "Amount_Paid") + total(t.Loan_Payments, "Amount_Paid") - total(t.Loans.filter((l) => ["Approved", "Cleared"].includes(l.Status)), "Requested_Amount") };
    },
    async send(action, data, { email, token }) {
      if (API_URL) return post({ action, email, token, data });
      await loadMock();
      mockWrite(action, data, email);
    }
  };
})();
