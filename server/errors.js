// Errors whose message is written for the person using the app.
export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// A platform refused one request.
export class PlatformError extends Error {
  constructor(message, status, reason) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

// The work has to stop now and can continue later.
export class PauseError extends Error {
  constructor(message, resumeAt) {
    super(message);
    this.resumeAt = resumeAt;
  }
}

// The saved sign-in no longer works.
export class SignInError extends PauseError {
  constructor(platformName) {
    super(`Sign in to ${platformName} again to continue.`, new Date(Date.now() + 60 * 60 * 1000));
  }
}
