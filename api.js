"use strict";
const Api = (() => {
  const { API_URL, KEYS, ACTIONS } = window.APP_CONFIG;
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

  // Demo-only writes, kept in memory until reload
  function mockWrite(action, d, email) {
    const t = mock.tabs, today = new Date().toLocaleDateString("en-CA"), id = "DEMO-" + Date.now();
    const loan = t.Loans.find((l) => l.Loan_ID === d.Loan_ID);
    if (action === "requestLoan") {
      t.Loans.push({ ...d, Loan_ID: id, Request_Date: today, Status: "Polling" });
      const end = new Date(); end.setDate(end.getDate() + 7);
      t.Polls_Votes.push({ Poll_ID: "P" + id, Type: "Loan", Related_Loan_ID: id, Title_or_Question: d.Reason, Deadline: end.toLocaleDateString("en-CA"), Votes_Yes: 0, Votes_No: 0, Status: "Open" });
    } else if (action === "castVote") {
      t.Polls_Votes.find((p) => p.Poll_ID === d.Poll_ID)[d.Vote === "Yes" ? "Votes_Yes" : "Votes_No"]++;
    } else if (action === "recordContribution") {
      const due = Number(t.Config.filter((c) => c.Setting_Key === KEYS.rate).at(-1).Setting_Value);
      const Status = d.Period > today.slice(0, 7) ? "Advance" : Number(d.Amount_Paid) < due ? "Partial" : "Paid";
      t.Contributions.push({ ...d, Tx_ID: id, Expected_Amount: due, Status });
    }
    else if (action === "recordLoanPayment") t.Loan_Payments.push({ ...d, Payment_ID: id });
    else if (action === "updateBankBalance") t.Bank_Log.push({ ...d, Log_ID: id, Date: today });
    else if (action === "treasurerLoanVerdict") Object.assign(loan, { Status: d.Verdict === "Approve" ? "Active" : "Declined", Treasurer_Verdict_Note: d.Note });
    else if (action === "postForumComment") {
      const item = t.Forum_Events.find((f) => f.Item_ID === d.Item_ID);
      const author = t.Members.find((m) => m.Email.toLowerCase() === email.toLowerCase()).Alias;
      item.Comments_Summary = [item.Comments_Summary, `${author}: ${d.Comment}`].filter(Boolean).join("\n");
    } else if (action === ACTIONS.createPost) {
      t.Forum_Events.push({ ...d, Item_ID: id });
    } else if (action === "updateConfig") for (const [name, key] of Object.entries(KEYS)) if (d[name] !== undefined)
      t.Config.push({ Setting_Key: key, Setting_Value: d[name], Effective_Date: d.Effective_Date });
  }

  return {
    isMock: !API_URL,
    async getData({ email, token }) {
      if (API_URL) return post({ action: "getData", email, token });
      const { demo_token, tabs } = await loadMock();
      const known = tabs.Members.some((m) => m.Email.toLowerCase() === email.toLowerCase() && m.Status === "Active");
      if (!known || token !== demo_token) throw new Error("Email or token is incorrect");
      return tabs;
    },
    async send(action, data, { email, token }) {
      if (API_URL) return post({ action, email, token, data });
      await loadMock();
      mockWrite(action, data, email);
    }
  };
})();
