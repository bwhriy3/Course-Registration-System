const LEVELS = { error: 0, warn: 1, info: 2 };
const LOG_LEVEL = (process.env.LOG_LEVEL || "info").toLowerCase();
const threshold = LEVELS[LOG_LEVEL] ?? LEVELS.info;

function timestamp() {
  return new Date().toISOString();
}

function log(level, ...args) {
  if (LEVELS[level] > threshold) return;
  const method = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  method(`${timestamp()} [course-service] ${level.toUpperCase()}`, ...args);
}

const logger = {
  info: (...args) => log("info", ...args),
  warn: (...args) => log("warn", ...args),
  error: (...args) => log("error", ...args),
};

module.exports = { logger, LOG_LEVEL };
