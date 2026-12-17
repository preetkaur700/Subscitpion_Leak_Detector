const jwt = require("jsonwebtoken");
const { pool: db } = require("../config/db");

async function authMiddleware(req, res, next) {
  try {
    // 1. Get Authorization header
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        error: "Authorization token is required",
      });
    }

    // Expected: Bearer YOUR_JWT_TOKEN
    const token = authHeader.split(" ")[1];

    if (!token) {
      return res.status(401).json({
        error: "Invalid authorization format",
      });
    }

    // 2. Verify JWT signature & validity
    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET
    );

    // Extension credentials are intentionally restricted to usage APIs and are
    // not interchangeable with full SubSense account sessions.
    if (decoded.usage_extension === true && (decoded.iss !== "subsense-usage-extension" || req.baseUrl !== "/api/usage")) {
      return res.status(403).json({ error: "This scoped token cannot access that resource." });
    }

    // 3. Verify user still exists in database
    const [users] = await db.query(
      "SELECT id, password_changed_at FROM users WHERE id = ?",
      [decoded.id]
    );

    if (!users.length) {
      return res.status(401).json({
        error: "User account no longer exists",
      });
    }

    const user = users[0];

    // 4. Verify password hasn't been changed since token was issued
    if (user.password_changed_at && decoded.iat) {
      const pwdChangedSec = Math.floor(new Date(user.password_changed_at).getTime() / 1000);
      if (decoded.iat < pwdChangedSec) {
        return res.status(401).json({
          error: "Password was recently changed. Please log in again.",
        });
      }
    }

    // 5. If token includes a session ID (sid), verify session is active & not revoked
    if (decoded.sid) {
      const [sessions] = await db.query(
        "SELECT id, revoked_at, expires_at FROM sessions WHERE id = ? AND user_id = ?",
        [decoded.sid, decoded.id]
      );

      if (!sessions.length || sessions[0].revoked_at || new Date(sessions[0].expires_at) <= new Date()) {
        return res.status(401).json({
          error: "Session has been revoked or expired. Please log in again.",
        });
      }
    }

    // 6. Store user data in request
    req.user = decoded;

    // 7. Continue to controller/route
    next();

  } catch (error) {
    return res.status(401).json({
      error: "Invalid or expired token",
    });
  }
}

module.exports = authMiddleware;
