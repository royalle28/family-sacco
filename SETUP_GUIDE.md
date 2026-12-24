# Family SACCO Setup Guide (for the Treasurer)

Use a computer, not a phone. You need: a Google account, a free GitHub account, the file `Family_SACCO_Record_Sheets.xlsx`, `Code.gs`, and the `family sacco` folder.

## Part 1: Create the Google Sheet
1. Go to drive.google.com. Click **New → File upload** and choose the `.xlsx` file.
2. Double-click the uploaded file to open it.
3. Click **File → Save as Google Sheets**. Use this new copy from now on.
4. In the `Members` tab, enter each person's real email. Make sure `M01` has the role `Treasurer` and everyone's status is `Active`.
5. In the `Config` tab, check the contribution amounts and set the interest rate the family agreed.

Do not rename, move or delete any column or tab.

## Part 2: Add the code
1. In the Google Sheet, click **Extensions → Apps Script**.
2. Delete whatever is in the editor, paste all of `Code.gs`, and click **Save**.

## Part 3: Create the 7 secret codes
1. Click the gear icon (**Project Settings**) on the left.
2. Under **Script Properties**, click **Add script property**.
3. Add `TOKEN_M01` through `TOKEN_M07`. Give each a **different** value of at least 12 random letters and numbers. Do not use birthdays or phone numbers.
4. Click **Save script properties**.
5. Send each person only their own code, privately (never in the family group).

## Part 4: Deploy the Web App
1. Click **Deploy → New deployment**.
2. Click the gear next to "Select type" and choose **Web app**.
3. Set **Execute as: Me** and **Who has access: Anyone**. (The secret codes control who gets in.)
4. Click **Deploy**, then **Authorize access** and choose your account.
5. If Google says the app is not verified, and this is your own project with the team's code, click **Advanced → Go to (project name)**, then **Allow**.
6. Copy the **Web app URL**. It ends in `/exec`.

### When the code changes later
Saving the code is **not** enough. The website keeps using the old version until you redeploy.

1. Ask the team for the newest complete `Code.gs`. Check that it contains `function doPost`. **If it does not, stop:** the website cannot sign in or save with it.
2. Open the Google Sheet, then **Extensions → Apps Script**.
3. Replace all the old code, then click **Save**.
4. Click **Deploy → Manage deployments**.
5. Click the **pencil** icon on the existing Web app.
6. Under **Version**, choose **New version**. Click **Deploy**.
7. Do **not** use "New deployment": it makes a different URL, and `config.js` would still point to the old one.
8. Reload the website, sign in, and check that one screen loads and one save works.

## Part 5: Connect the website
1. Open the `family sacco` folder and open `config.js` with Notepad (Windows) or TextEdit (Mac).
2. Find the web address line (such as `API_URL`). Paste your URL between the quotation marks. Save.

## Part 6: Put the website online
The website files will be **public**. Never upload the spreadsheet, the secret codes, or anything with real names or emails.

1. On github.com, click **+ → New repository**. Name it `family-sacco`, choose **Public**, and click **Create repository**.
2. Click **uploading an existing file**.
3. Open the `family sacco` folder, select everything **inside** it, and drag it onto the page. `index.html` must not be inside another folder.
4. Click **Commit changes**.
5. Go to **Settings → Pages**. Under **Source** choose **Deploy from a branch**, then branch **main** and folder **/ (root)**. Click **Save**.
6. Wait a few minutes, refresh, and copy the website link. Send it to the family.

## Recording a payment that covers several months
1. On **Dashboard**, under **Record contribution**, choose the member's name.
2. Check the labels: last month paid, loan status, and the month filled in for you.
3. Type the amount received, for example `1000`.
4. The preview shows how it splits. With KES 300 a month, that is three full months and KES 100 carried to the fourth.
5. Tap the first line, then press **Record contribution**. Repeat until no amount is left.

## Check it works
Open the link and sign in with your email and your code. You should see the Treasurer controls. Ask one member to sign in; they should not see them.

| Problem | What to try |
|---|---|
| "UNAUTHORIZED" | Check the code for extra spaces and that the member is `Active`. |
| Data does not load | Check the URL in `config.js` ends in `/exec` and access is **Anyone**. |
| Page not found | Wait 10 minutes and check `index.html` is at the top level. |
| Lost or shared code | Change that `TOKEN_` value in Script Properties and send the new one. |
