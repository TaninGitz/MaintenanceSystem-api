// Minimal circuit breaker for a flaky external dependency (e.g. an outbound API that
// may be permanently unreachable on an air-gapped machine). After a failure it stops
// retrying until `cooldownMs` has passed, so every request doesn't wait on the same
// known-failing network timeout.
//
// KEY PATTERN: `now` is always a parameter — never call Date.now()/new Date() inside,
// so the logic is deterministic and unit-testable (see __tests__/circuitBreaker.test.js).
function createCircuitBreaker(cooldownMs) {
    let lastFailureAt = null;

    return {
        canTry(now = Date.now()) {
            return lastFailureAt === null || now - lastFailureAt >= cooldownMs;
        },
        recordFailure(now = Date.now()) {
            lastFailureAt = now;
        },
        recordSuccess() {
            lastFailureAt = null;
        },
    };
}

module.exports = { createCircuitBreaker };
