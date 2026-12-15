const { google } = require("googleapis");

function createOAuthClient(redirectUri = process.env.GOOGLE_CALLBACK_URL) {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );
}

module.exports = { createOAuthClient };
