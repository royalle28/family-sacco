window.APP_CONFIG = {
  API_URL: "", // Apps Script Web App URL. Empty = use mock-data.json.
  // Must match the action name in Code.gs
  ACTIONS: { createPost: "postForumItem" },
  // Setting_Key names expected in the Config tab
  KEYS: { rate: "Contribution_Rate_Current", rateInitial: "Contribution_Rate_Initial", interest: "INTEREST_RATE_PCT", pollDays: "POLL_DAYS", term: "Loan_Term_Days" },
  FIRST_PERIOD: "2021-07"
};
