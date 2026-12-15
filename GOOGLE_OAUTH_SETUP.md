# Google sign-in setup

The Google error `403: access_denied` / `has not completed the Google
verification process` is returned by Google before this application receives
the login request. It means the OAuth consent screen for the Google Cloud
project is still in **Testing** mode.

## Allow everybody to sign in

1. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview)
   in the same Google Cloud project that owns the `GOOGLE_CLIENT_ID` in
   `backend/.env`.
2. Complete **Branding**: app name, user-support email, developer contact,
   authorised domain, privacy-policy URL, and terms-of-service URL.
3. In **Audience**, choose **External** and click **Publish app** (move it to
   **In production**). While it remains in Testing, only users added under
   **Test users** can sign in.
4. In **Clients**, open the Web application OAuth client and add the exact
   redirect URI used by the backend. For local development this is:

   `http://localhost:5000/api/auth/google/callback`

   For deployment, add the HTTPS production callback URL and set
   `GOOGLE_CALLBACK_URL` to exactly the same URL.

## Gmail access requires verification

This app asks for `https://www.googleapis.com/auth/gmail.readonly` when a
signed-in user chooses **Connect Gmail**. That is a sensitive Gmail scope, so
Google requires OAuth verification before a public app can request it without
being limited to testers. In **Data Access**, keep only the scopes actually
needed, then use **Prepare for verification** and submit the requested
privacy-policy, domain-verification, and app-demo information.

Until verification is approved, add the intended accounts under **Audience >
Test users** for development testing. Do not tell users to bypass Google's
warning screen.

## Credentials

`backend/.env` contains secrets and is intentionally ignored by Git. If its
OAuth client secret was ever committed, copied into a public repository, or
shown outside your team, revoke it in Google Cloud and create a replacement
under **Clients > your OAuth client > Reset secret**. Update the local/deployed
`GOOGLE_CLIENT_SECRET` afterwards.
