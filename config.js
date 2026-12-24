window.APP_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbzhfE8xlI6ncdsUhnpSdfhdNHYC3K2zUnZMIn2dOOepykLGtnMHJcYzQ50ctxAi1kkO/exec", // Apps Script Web App URL. Empty = use mock-data.json.
  // Setting_Key names in the Config tab (same as Code.gs). Loan_Term_Days is optional.
  KEYS: { rate: "Contribution_Rate_Current", rateInitial: "Contribution_Rate_Initial", interest: "Loan_Interest_Rate_Pct", pollDays: "Loan_Poll_Duration_Days", term: "Loan_Term_Days" },
  FIRST_PERIOD: "2021-07"
};
