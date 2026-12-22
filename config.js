window.APP_CONFIG = {
  API_URL: "https://script.google.com/macros/s/AKfycbzhfE8xlI6ncdsUhnpSdfhdNHYC3K2zUnZMIn2dOOepykLGtnMHJcYzQ50ctxAi1kkO/exec", // Apps Script Web App URL. Empty = use mock-data.json.
  // Must match the action name in Code.gs
  ACTIONS: { createPost: "postForumItem" },
  // Setting_Key names expected in the Config tab
  KEYS: { rate: "MONTHLY_CONTRIBUTION", interest: "INTEREST_RATE_PCT", pollDays: "POLL_DAYS" }
};
