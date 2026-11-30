const jwt = require("jsonwebtoken");
const { AppError } = require("../util/errors");

const unauthorized = (message, code) =>
  new AppError(message, { status: 401, code });

/**
 * 401 = "we don't know who you are", 403 = "we know, you may not". The original
 * returned 403 for everything and accepted the raw header as the token.
 */
function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) {
    return next(unauthorized("Missing bearer token", "AUTH_MISSING"));
  }
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });
    return next();
  } catch (err) {
    if (err.name === "TokenExpiredError")
      return next(unauthorized("Token expired", "AUTH_EXPIRED"));
    return next(unauthorized("Invalid token", "AUTH_INVALID"));
  }
}

/** Added optional RBAC helper - this can be improved later */
function authorize(...roles) {
  return (req, res, next) => {
    const userRoles = [].concat(req.user?.roles || req.user?.role || []);
    if (!roles.some((r) => userRoles.includes(r))) {
      return next(
        new AppError("Forbidden", { status: 403, code: "FORBIDDEN" }),
      );
    }
    return next();
  };
}

module.exports = { authenticate, authorize };
